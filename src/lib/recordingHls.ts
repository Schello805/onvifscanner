import { createHash } from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import { promises as fs } from "fs";
import os from "os";
import path from "path";

const run = promisify(execFile);
export const SEGMENT_SECONDS = 6;

type SegmentJob = {
  promise: Promise<string>;
  controller: AbortController;
  users: number;
  settled: boolean;
};

type Profile = {
  offsets?: number[];
  duration: number;
  copyVideo: boolean;
  boundaries: number[];
};

const jobs = new Map<string, SegmentJob>();
const metadata = new Map<string, Promise<Profile>>();

const cpuCount = Math.max(1, os.cpus()?.length || 2);
const MAX_PROBES = Math.max(2, Math.min(6, cpuCount));
const MAX_COPY_JOBS = Math.max(2, Math.min(4, cpuCount));
const MAX_TRANSCODE_JOBS = Math.max(1, Math.min(2, Math.floor(cpuCount / 2) || 1));
const TRANSCODE_THREADS = String(Math.max(1, Math.min(4, Math.ceil(cpuCount / MAX_TRANSCODE_JOBS))));

const lastCleanup = new Map<string, number>();

function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async function runLimited<T>(job: () => Promise<T>): Promise<T> {
    if (active >= limit) {
      await new Promise<void>((resolve) => queue.push(resolve));
    } else {
      active += 1;
    }
    try {
      return await job();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

const probeLimited = createLimiter(MAX_PROBES);
const copyLimited = createLimiter(MAX_COPY_JOBS);
const transcodeLimited = createLimiter(MAX_TRANSCODE_JOBS);

function watchJob(job: SegmentJob, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) {
    if (!job.users && !job.settled) job.controller.abort();
    void job.promise.catch(() => undefined);
    return Promise.reject(new DOMException("Wiedergabe abgebrochen", "AbortError"));
  }
  job.users += 1;
  return new Promise((resolve, reject) => {
    let finished = false;
    const done = () => {
      if (finished) return false;
      finished = true;
      signal?.removeEventListener("abort", aborted);
      job.users -= 1;
      if (!job.users && !job.settled) job.controller.abort();
      return true;
    };
    const aborted = () => {
      if (done()) reject(new DOMException("Wiedergabe abgebrochen", "AbortError"));
    };
    signal?.addEventListener("abort", aborted, { once: true });
    job.promise.then(
      (file) => {
        if (done()) resolve(file);
      },
      (error) => {
        if (done()) reject(error);
      }
    );
  });
}

async function cleanSegments(directory: string) {
  const profiles = path.basename(directory) === "profiles";
  if (Date.now() - (lastCleanup.get(directory) || 0) < (profiles ? 3600000 : 60000)) return;
  lastCleanup.set(directory, Date.now());
  const entries = await fs.readdir(directory).catch(() => []);
  const files = [];
  for (const entry of entries) {
    if (!/^[a-f0-9]{64}(?:-\d+\.ts|\.json)$/.test(entry)) continue;
    const filename = path.join(directory, entry);
    const stat = await fs.stat(filename).catch(() => null);
    if (stat) files.push({ filename, size: stat.size, modified: stat.mtimeMs });
  }
  const sorted = files
    .filter((file): file is NonNullable<typeof file> => file !== null)
    .sort((first, second) => first.modified - second.modified);
  let bytes = sorted.reduce((sum, file) => sum + file.size, 0);
  for (const file of sorted) {
    const age = Date.now() - file.modified;
    if (age > (profiles ? 7 : 1) * 86_400_000 || (bytes > (profiles ? 128 : 2048) * 1024 ** 2 && age > 300_000)) {
      await fs.rm(file.filename, { force: true });
      bytes -= file.size;
    }
  }
}

async function sourceKey(source: string, compatibility = false) {
  const stat = await fs.stat(source);
  return createHash("sha256")
    .update(`hls-v3:${source}:${stat.size}:${stat.mtimeMs}${compatibility ? ":compatible" : ""}`)
    .digest("hex");
}

export function getCacheBaseDir(): string {
  return path.resolve(process.env.PLAYBACK_CACHE_DIR || "data/playback-cache");
}

async function readCachedProfile(key: string): Promise<Profile | null> {
  const profilePath = path.join(getCacheBaseDir(), "profiles", `${key}.json`);
  try {
    const raw = await fs.readFile(profilePath, "utf8");
    const parsed = JSON.parse(raw) as Profile;
    if (
      parsed &&
      typeof parsed.duration === "number" &&
      parsed.duration > 0 &&
      typeof parsed.copyVideo === "boolean" &&
      Array.isArray(parsed.boundaries) &&
      parsed.boundaries.length >= 2
    ) {
      return parsed;
    }
  } catch {
    // cache miss
  }
  return null;
}

async function writeCachedProfile(key: string, profile: Profile): Promise<void> {
  const dir = path.join(getCacheBaseDir(), "profiles");
  const target = path.join(dir, `${key}.json`);
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(profile));
    await fs.rename(tmp, target);
    void cleanSegments(dir).catch(() => undefined);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

type BoxHeader = {
  type: string;
  headerSize: number;
  boxSize: number;
};

function parseBoxHeader(buf: Buffer, offset: number, limit: number): BoxHeader | null {
  if (offset + 8 > limit || offset + 8 > buf.length) return null;
  const size32 = buf.readUInt32BE(offset);
  const type = buf.toString("latin1", offset + 4, offset + 8);
  let boxSize = size32;
  let headerSize = 8;
  if (size32 === 1) {
    if (offset + 16 > limit || offset + 16 > buf.length) return null;
    boxSize = Number(buf.readBigUInt64BE(offset + 8));
    headerSize = 16;
  } else if (size32 === 0) {
    boxSize = limit - offset;
  }
  if (!Number.isSafeInteger(boxSize) || boxSize < headerSize || offset + boxSize > limit) {
    return null;
  }
  return { type, headerSize, boxSize };
}

/**
 * Fast zero-mdat binary MP4 / fMP4 keyframe scanner.
 * Reads only MP4 container headers (`moov` + `moof` metadata boxes) and skips all `mdat` payloads,
 * reducing 15-minute NAS/SMB clip inspection from 10–35s (`ffprobe -show_packets`) to ~5–150ms.
 */
async function readMp4VideoKeyframes(source: string, fragment: { duration?: number; offsets?: Map<number, number> }): Promise<number[] | null> {
  if (!/\.(?:mp4|m4s|mov)$/i.test(source)) return null;
  const fh = await fs.open(source, "r").catch(() => null);
  if (!fh) return null;

  try {
    const stat = await fh.stat();
    const fileSize = stat.size;
    if (fileSize < 32) return null;

    const headerBuf = Buffer.allocUnsafe(16);
    let moovBuf: Buffer | null = null;
    let firstMoofOffset: number | null = null;
    let fileOffset = 0;

    while (fileOffset + 8 <= fileSize) {
      const readLen = Math.min(16, fileSize - fileOffset);
      const { bytesRead } = await fh.read(headerBuf, 0, readLen, fileOffset);
      if (bytesRead < 8) break;

      const size32 = headerBuf.readUInt32BE(0);
      const type = headerBuf.toString("latin1", 4, 8);
      let boxSize = size32;
      let headerSize = 8;
      if (size32 === 1) {
        if (bytesRead < 16) break;
        boxSize = Number(headerBuf.readBigUInt64BE(8));
        headerSize = 16;
      } else if (size32 === 0) {
        boxSize = fileSize - fileOffset;
      }
      if (!Number.isSafeInteger(boxSize) || boxSize < headerSize || fileOffset + boxSize > fileSize) {
        break;
      }

      if (type === "moov") {
        if (boxSize > 64 * 1024 * 1024) return null;
        moovBuf = Buffer.allocUnsafe(boxSize);
        const res = await fh.read(moovBuf, 0, boxSize, fileOffset);
        if (res.bytesRead !== boxSize) return null;
        if (firstMoofOffset !== null) break;
      } else if (type === "moof") {
        if (firstMoofOffset === null) firstMoofOffset = fileOffset;
        if (moovBuf !== null) break;
      }

      fileOffset += boxSize;
    }

    if (!moovBuf) return null;

    const moovHdr = parseBoxHeader(moovBuf, 0, moovBuf.length);
    if (!moovHdr) return null;

    let standardAvc = false;
    const trexDefaults = new Map<number, { duration: number; flags: number }>();
    let videoTrack: {
      trackId: number;
      timescale: number;
      stts: Array<{ count: number; delta: number }>;
      totalSttsSamples: number;
      ctts: Array<{ count: number; offset: number }>;
      stss: Set<number> | null;
    } | null = null;

    // Walk moov children
    for (let pos = moovHdr.headerSize; pos + 8 <= moovBuf.length; ) {
      const child = parseBoxHeader(moovBuf, pos, moovBuf.length);
      if (!child) break;
      const bodyStart = pos + child.headerSize;
      const boxEnd = pos + child.boxSize;

      if (child.type === "mvex") {
        for (let mPos = bodyStart; mPos + 8 <= boxEnd; ) {
          const mBox = parseBoxHeader(moovBuf, mPos, boxEnd);
          if (!mBox) break;
          const mBody = mPos + mBox.headerSize;
          if (mBox.type === "trex" && mBody + 24 <= mPos + mBox.boxSize) {
            const tid = moovBuf.readUInt32BE(mBody + 4);
            const defDur = moovBuf.readUInt32BE(mBody + 12);
            const defFlags = moovBuf.readUInt32BE(mBody + 20);
            trexDefaults.set(tid, { duration: defDur, flags: defFlags });
          }
          mPos += mBox.boxSize;
        }
      } else if (child.type === "trak" && !videoTrack) {
        let trackId = 0;
        let timescale = 0;
        let isVideo = false;
        const stts: Array<{ count: number; delta: number }> = [];
        let totalSttsSamples = 0;
        const ctts: Array<{ count: number; offset: number }> = [];
        let stss: Set<number> | null = null;

        for (let tPos = bodyStart; tPos + 8 <= boxEnd; ) {
          const tBox = parseBoxHeader(moovBuf, tPos, boxEnd);
          if (!tBox) break;
          const tBody = tPos + tBox.headerSize;
          const tEnd = tPos + tBox.boxSize;

          if (tBox.type === "tkhd") {
            const ver = moovBuf[tBody];
            if (ver === 1 && tBody + 24 <= tEnd) trackId = moovBuf.readUInt32BE(tBody + 20);
            else if (ver === 0 && tBody + 16 <= tEnd) trackId = moovBuf.readUInt32BE(tBody + 12);
          } else if (tBox.type === "mdia") {
            for (let dPos = tBody; dPos + 8 <= tEnd; ) {
              const dBox = parseBoxHeader(moovBuf, dPos, tEnd);
              if (!dBox) break;
              const dBody = dPos + dBox.headerSize;
              const dEnd = dPos + dBox.boxSize;

              if (dBox.type === "mdhd") {
                const ver = moovBuf[dBody];
                if (ver === 1 && dBody + 24 <= dEnd) timescale = moovBuf.readUInt32BE(dBody + 20);
                else if (ver === 0 && dBody + 16 <= dEnd) timescale = moovBuf.readUInt32BE(dBody + 12);
              } else if (dBox.type === "hdlr" && dBody + 12 <= dEnd) {
                const handler = moovBuf.toString("latin1", dBody + 8, dBody + 12);
                if (handler === "vide") isVideo = true;
              } else if (dBox.type === "minf") {
                for (let iPos = dBody; iPos + 8 <= dEnd; ) {
                  const iBox = parseBoxHeader(moovBuf, iPos, dEnd);
                  if (!iBox) break;
                  const iBody = iPos + iBox.headerSize;
                  const iEnd = iPos + iBox.boxSize;

                  if (iBox.type === "stbl") {
                    for (let sPos = iBody; sPos + 8 <= iEnd; ) {
                      const sBox = parseBoxHeader(moovBuf, sPos, iEnd);
                      if (!sBox) break;
                      const sBody = sPos + sBox.headerSize;
                      const sEnd = sPos + sBox.boxSize;

                      if (isVideo && sBox.type === "stsd" && sBody + 16 <= sEnd) {
                        const entry = parseBoxHeader(moovBuf, sBody + 8, sEnd);
                        if (entry?.type === "avc1" && moovBuf.readUInt32BE(sBody + 4) === 1) {
                          const end = sBody + 8 + entry.boxSize;
                          for (let offset = sBody + 8 + entry.headerSize + 78; offset + 8 <= end;) {
                            const box = parseBoxHeader(moovBuf, offset, end);
                            if (!box) break;
                            if (box.type === "avcC" && box.boxSize >= box.headerSize + 2) {
                              standardAvc = [66, 77, 100].includes(moovBuf[offset + box.headerSize + 1]);
                            }
                            offset += box.boxSize;
                          }
                        }
                      } else if (sBox.type === "stts" && sBody + 8 <= sEnd) {
                        const count = moovBuf.readUInt32BE(sBody + 4);
                        let p = sBody + 8;
                        for (let k = 0; k < count && p + 8 <= sEnd; k += 1) {
                          const sc = moovBuf.readUInt32BE(p);
                          const sd = moovBuf.readUInt32BE(p + 4);
                          stts.push({ count: sc, delta: sd });
                          totalSttsSamples += sc;
                          p += 8;
                        }
                      } else if (sBox.type === "ctts" && sBody + 8 <= sEnd) {
                        const count = moovBuf.readUInt32BE(sBody + 4);
                        let p = sBody + 8;
                        for (let k = 0; k < count && p + 8 <= sEnd; k += 1) {
                          const sc = moovBuf.readUInt32BE(p);
                          const so = moovBuf.readInt32BE(p + 4);
                          ctts.push({ count: sc, offset: so });
                          p += 8;
                        }
                      } else if (sBox.type === "stss" && sBody + 8 <= sEnd) {
                        const count = moovBuf.readUInt32BE(sBody + 4);
                        stss = new Set<number>();
                        let p = sBody + 8;
                        for (let k = 0; k < count && p + 4 <= sEnd; k += 1) {
                          stss.add(moovBuf.readUInt32BE(p));
                          p += 4;
                        }
                      }
                      sPos += sBox.boxSize;
                    }
                  }
                  iPos += iBox.boxSize;
                }
              }
              dPos += dBox.boxSize;
            }
          }
          tPos += tBox.boxSize;
        }

        if (isVideo && timescale > 0) {
          videoTrack = { trackId, timescale, stts, totalSttsSamples, ctts, stss };
        }
      }

      pos += child.boxSize;
    }

    if (!videoTrack || videoTrack.timescale <= 0) return null;
    const { trackId, timescale, stts, totalSttsSamples, ctts, stss } = videoTrack;

    // Case 1: Standard non-fragmented MP4 (`stbl` sample tables populated)
    if (totalSttsSamples > 0 && firstMoofOffset === null) {
      const keyframePts: number[] = [];
      let minPts = Infinity;
      let dts = 0;
      let sampleNumber = 1;
      let cttsIdx = 0;
      let cttsRemaining = ctts.length > 0 ? ctts[0].count : 0;

      for (const entry of stts) {
        for (let i = 0; i < entry.count; i += 1) {
          let cto = 0;
          while (cttsIdx < ctts.length && cttsRemaining === 0) {
            cttsIdx += 1;
            cttsRemaining = cttsIdx < ctts.length ? ctts[cttsIdx].count : 0;
          }
          if (cttsIdx < ctts.length && cttsRemaining > 0) {
            cto = ctts[cttsIdx].offset;
            cttsRemaining -= 1;
          }

          const pts = dts + cto;
          if (pts < minPts) minPts = pts;
          if (!stss || stss.has(sampleNumber)) {
            keyframePts.push(pts);
          }

          dts += entry.delta;
          sampleNumber += 1;
        }
      }

      if (keyframePts.length === 0 || !Number.isFinite(minPts)) return null;
      return keyframePts
        .map((pts) => (pts - minPts) / timescale)
        .filter((t) => Number.isFinite(t) && t >= 0)
        .sort((a, b) => a - b);
    }

    // Case 2: Fragmented MP4 (`fmp4` - MediaMTX recordings & frag_keyframe MP4s)
    if (firstMoofOffset === null || !standardAvc) return null;

    const trex = trexDefaults.get(trackId) ?? { duration: 0, flags: 0 };
    const keyframePts: number[] = [];
    let minPts = Infinity;
    let endPts = -Infinity;
    let currentDts = 0;

    const CHUNK_SIZE = 4096;
    const chunkBuf = Buffer.allocUnsafe(CHUNK_SIZE);
    let fragPos = firstMoofOffset;
    const starts = new Map<number, number>();
    let relocatable = firstMoofOffset <= 1024 * 1024;

    while (fragPos + 8 <= fileSize) {
      const toRead = Math.min(CHUNK_SIZE, fileSize - fragPos);
      const { bytesRead } = await fh.read(chunkBuf, 0, toRead, fragPos);
      if (bytesRead < 8) break;

      const size32 = chunkBuf.readUInt32BE(0);
      const type = chunkBuf.toString("latin1", 4, 8);
      let boxSize = size32;
      let headerSize = 8;
      if (size32 === 1) {
        if (bytesRead < 16) break;
        boxSize = Number(chunkBuf.readBigUInt64BE(8));
        headerSize = 16;
      } else if (size32 === 0) {
        boxSize = fileSize - fragPos;
      }
      if (!Number.isSafeInteger(boxSize) || boxSize < headerSize || fragPos + boxSize > fileSize) {
        break;
      }

      if (type === "moof") {
        let firstVideoSample = true;
        let moofBuf: Buffer;
        if (boxSize <= bytesRead) {
          moofBuf = chunkBuf.subarray(0, boxSize);
        } else {
          if (boxSize > 16 * 1024 * 1024) return null;
          moofBuf = Buffer.allocUnsafe(boxSize);
          chunkBuf.copy(moofBuf, 0, 0, bytesRead);
          const rest = await fh.read(moofBuf, bytesRead, boxSize - bytesRead, fragPos + bytesRead);
          if (rest.bytesRead !== boxSize - bytesRead) break;
        }

        // Parse traf children inside moof
        for (let fPos = headerSize; fPos + 8 <= moofBuf.length; ) {
          const fBox = parseBoxHeader(moofBuf, fPos, moofBuf.length);
          if (!fBox) break;
          const fBody = fPos + fBox.headerSize;
          const fEnd = fPos + fBox.boxSize;

          if (fBox.type === "traf") {
            let trafTrackId = -1;
            let defaultDur = trex.duration;
            let defaultFlags = trex.flags;
            let tfdtValue: number | null = null;
            const truns: Array<{ start: number; end: number }> = [];

            for (let rPos = fBody; rPos + 8 <= fEnd; ) {
              const rBox = parseBoxHeader(moofBuf, rPos, fEnd);
              if (!rBox) break;
              const rBody = rPos + rBox.headerSize;
              const rEnd = rPos + rBox.boxSize;

              if (rBox.type === "tfhd" && rBody + 8 <= rEnd) {
                const tfFlags = moofBuf.readUInt32BE(rBody) & 0xffffff;
                if (tfFlags & 1) relocatable = false;
                trafTrackId = moofBuf.readUInt32BE(rBody + 4);
                let p = rBody + 8;
                if (tfFlags & 0x000001) p += 8;
                if (tfFlags & 0x000002) p += 4;
                if ((tfFlags & 0x000008) && p + 4 <= rEnd) {
                  defaultDur = moofBuf.readUInt32BE(p);
                  p += 4;
                }
                if (tfFlags & 0x000010) p += 4;
                if ((tfFlags & 0x000020) && p + 4 <= rEnd) {
                  defaultFlags = moofBuf.readUInt32BE(p);
                }
              } else if (rBox.type === "tfdt" && rBody + 8 <= rEnd) {
                const ver = moofBuf[rBody];
                if (ver === 1 && rBody + 12 <= rEnd) {
                  tfdtValue = Number(moofBuf.readBigUInt64BE(rBody + 4));
                } else if (ver === 0) {
                  tfdtValue = moofBuf.readUInt32BE(rBody + 4);
                }
              } else if (rBox.type === "trun" && rBody + 8 <= rEnd) {
                truns.push({ start: rBody, end: rEnd });
              }

              rPos += rBox.boxSize;
            }

            if (trafTrackId === trackId) {
              if (tfdtValue !== null) currentDts = tfdtValue;

              for (const trun of truns) {
                const trFlags = moofBuf.readUInt32BE(trun.start) & 0xffffff;
                const sampleCount = moofBuf.readUInt32BE(trun.start + 4);
                let p = trun.start + 8;
                if (trFlags & 0x000001) p += 4;
                let firstSampleFlags: number | undefined;
                if ((trFlags & 0x000004) && p + 4 <= trun.end) {
                  firstSampleFlags = moofBuf.readUInt32BE(p);
                  p += 4;
                }
                const hasDur = (trFlags & 0x000100) !== 0;
                const hasSize = (trFlags & 0x000200) !== 0;
                const hasFlags = (trFlags & 0x000400) !== 0;
                const hasCto = (trFlags & 0x000800) !== 0;

                for (let i = 0; i < sampleCount; i += 1) {
                  let dur = defaultDur;
                  if (hasDur) {
                    if (p + 4 > trun.end) break;
                    dur = moofBuf.readUInt32BE(p);
                    p += 4;
                  }
                  if (hasSize) {
                    if (p + 4 > trun.end) break;
                    p += 4;
                  }
                  let sFlags = defaultFlags;
                  if (hasFlags) {
                    if (p + 4 > trun.end) break;
                    sFlags = moofBuf.readUInt32BE(p);
                    p += 4;
                  } else if (i === 0 && firstSampleFlags !== undefined) {
                    sFlags = firstSampleFlags;
                  }
                  let cto = 0;
                  if (hasCto) {
                    if (p + 4 > trun.end) break;
                    cto = moofBuf[trun.start] === 1 ? moofBuf.readInt32BE(p) : moofBuf.readUInt32BE(p);
                    p += 4;
                  }

                  const pts = currentDts + cto;
                  endPts = Math.max(endPts, pts + dur);
                  if (pts < minPts) minPts = pts;
                  const isNonSync = (sFlags & 0x00010000) !== 0 || ((sFlags >>> 24) & 0x3) === 1;
                  if (!isNonSync) {
                    keyframePts.push(pts);
                    if (firstVideoSample) starts.set(pts, fragPos);
                  }
                  firstVideoSample = false;
                  currentDts += dur;
                }
              }
            }
          }

          fPos += fBox.boxSize;
        }

        // Fast-skip immediately adjacent `mdat` header already captured in our 4KB read buffer!
        let jump = boxSize;
        if (boxSize + 8 <= bytesRead) {
          const nextSize32 = chunkBuf.readUInt32BE(boxSize);
          const nextType = chunkBuf.toString("latin1", boxSize + 4, boxSize + 8);
          if (nextType === "mdat") {
            let mdatSize = nextSize32;
            if (nextSize32 === 1 && boxSize + 16 <= bytesRead) {
              mdatSize = Number(chunkBuf.readBigUInt64BE(boxSize + 8));
            } else if (nextSize32 === 0) {
              mdatSize = fileSize - (fragPos + boxSize);
            }
            if (Number.isSafeInteger(mdatSize) && mdatSize >= 8 && fragPos + boxSize + mdatSize <= fileSize) {
              jump += mdatSize;
            }
          }
        }
        fragPos += jump;
        continue;
      }

      fragPos += boxSize;
    }

    if (keyframePts.length === 0 || !Number.isFinite(minPts)) return null;
    const duration = (endPts - minPts) / timescale;
    if (standardAvc && fragPos === fileSize && duration > 0 && duration < 86400 && keyframePts[0] === minPts) {
      fragment.duration = duration;
      if (relocatable && starts.get(minPts) === firstMoofOffset) {
        fragment.offsets = new Map();
        for (const [pts, offset] of starts) fragment.offsets.set((pts - minPts) / timescale, offset);
        fragment.offsets.set(duration, fileSize);
      }
    }
    return keyframePts
      .map((pts) => (pts - minPts) / timescale)
      .filter((t) => Number.isFinite(t) && t >= 0)
      .sort((a, b) => a - b);
  } catch {
    return null;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

export async function playbackBusy() {
  const stat = await fs.stat(path.join(getCacheBaseDir(), "active")).catch(() => null);
  return Boolean(stat && Date.now() - stat.mtimeMs < 35000);
}

async function indexedProfile(source: string) {
  const fragment: { duration?: number; offsets?: Map<number, number> } = {};
  const keyframes = await readMp4VideoKeyframes(source, fragment);
  if (!fragment.duration || !keyframes) return { profile: null, keyframes };
  const profile = copyProfile(fragment.duration, keyframes);
  const offsets = profile.boundaries.map(time => fragment.offsets?.get(time) ?? -1);
  if (offsets.every((offset, index) => offset > (index ? offsets[index - 1] : 0))) profile.offsets = offsets;
  return { profile, keyframes };
}

export async function prepareRecordingIndex(source: string) {
  const key = await sourceKey(source);
  if (await readCachedProfile(key)) return;
  const { profile } = await indexedProfile(source);
  if (profile && key === await sourceKey(source)) await writeCachedProfile(key, profile);
}

export async function recordingProfile(source: string, compatibility = false): Promise<Profile> {
  if (compatibility) {
    const profile = await recordingProfile(source);
    return {
      duration: profile.duration,
      copyVideo: false,
      boundaries: Array.from(
        { length: Math.ceil(profile.duration / SEGMENT_SECONDS) + 1 },
        (_, index) => Math.min(profile.duration, index * SEGMENT_SECONDS)
      ),
    };
  }
  const key = await sourceKey(source);
  let pending = metadata.get(key);
  if (!pending) {
    pending = (async () => {
      const cached = await readCachedProfile(key);
      if (cached) return cached;

      const computed = await probeLimited(async () => {
        const indexed = await indexedProfile(source);
        if (indexed.profile) return indexed.profile;
        let keyframes = indexed.keyframes;
        const { stdout: headerStdout } = await run(
          "ffprobe",
          [
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "format=duration:stream=codec_name,pix_fmt,start_time,duration",
            "-of",
            "json",
            source,
          ],
          { timeout: 30_000, maxBuffer: 2 * 1024 * 1024 }
        );
        const headerResult = JSON.parse(headerStdout) as {
          format?: { duration?: string };
          streams?: Array<{ codec_name?: string; pix_fmt?: string; start_time?: string; duration?: string }>;
        };
        const stream = headerResult.streams?.[0];
        const duration =
          [Number(stream?.duration), Number(headerResult.format?.duration)].find(
            (value) => Number.isFinite(value) && value > 0
          ) || 0;
        if (!Number.isFinite(duration) || duration <= 0) {
          throw new Error("Ungültige Videodauer");
        }

        const copyVideo =
          stream?.codec_name === "h264" &&
          (stream.pix_fmt === "yuv420p" || stream.pix_fmt === "yuvj420p");

        const boundaries = [0];
        if (!copyVideo) {
          // Non-H.264 (e.g. 4K H.265 / MPEG4) transcodes to fixed 6s boundaries -> instant return!
          for (let time = SEGMENT_SECONDS; time < duration; time += SEGMENT_SECONDS) {
            boundaries.push(time);
          }
          boundaries.push(duration);
          return { duration, copyVideo, boundaries };
        }

        // 3. Fallback for non-MP4 containers (e.g. .ts) or unusual MP4 layouts
        if (!keyframes || keyframes.length === 0) {
          const { stdout: pktStdout } = await run(
            "ffprobe",
            [
              "-v",
              "error",
              "-select_streams",
              "v:0",
              "-skip_frame",
              "nokey",
              "-show_packets",
              "-show_entries",
              "packet=pts_time,flags",
              "-of",
              "json",
              source,
            ],
            { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }
          );
          const pktResult = JSON.parse(pktStdout) as {
            packets?: Array<{ pts_time?: string; flags?: string }>;
          };
          const startTime = Number(stream?.start_time) || 0;
          keyframes = (pktResult.packets || [])
            .filter((packet) => packet.flags?.includes("K"))
            .map((packet) => Number(packet.pts_time) - startTime)
            .filter(Number.isFinite)
            .sort((first, second) => first - second);
        }

        return copyProfile(duration, keyframes);
      });

      void writeCachedProfile(key, computed);
      return computed;
    })();
    if (metadata.size > 1000) metadata.clear();
    metadata.set(key, pending);
    pending.catch(() => metadata.delete(key));
  }
  return pending;
}

function copyProfile(duration: number, keyframes: number[]): Profile {
  const boundaries = [0];
  for (const time of keyframes) {
    if (time >= boundaries[boundaries.length - 1] + SEGMENT_SECONDS - 0.001 && time < duration - 0.05) {
      boundaries.push(time);
    }
  }
  boundaries.push(duration);
  return { duration, copyVideo: true, boundaries };
}

export async function recordingDuration(source: string): Promise<number> {
  return (await recordingProfile(source)).duration;
}

export function recordingManifest(
  clipId: string,
  duration: number,
  boundaries = Array.from(
    { length: Math.ceil(duration / SEGMENT_SECONDS) + 1 },
    (_, index) => Math.min(duration, index * SEGMENT_SECONDS)
  ),
  compatibility = false
): string {
  const target = Math.ceil(
    Math.max(...boundaries.slice(1).map((end, index) => end - boundaries[index]))
  );
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    `#EXT-X-TARGETDURATION:${target}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    "#EXT-X-INDEPENDENT-SEGMENTS",
  ];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    lines.push(
      `#EXTINF:${(boundaries[index + 1] - boundaries[index]).toFixed(6)},`,
      `/api/nvr/recordings/hls?clipId=${encodeURIComponent(clipId)}&segment=${index}${
        compatibility ? "&compatibility=1" : ""
      }`
    );
  }
  return [...lines, "#EXT-X-ENDLIST", ""].join("\n");
}

export async function recordingSegment(
  source: string,
  index: number,
  signal?: AbortSignal,
  compatibility = false
): Promise<string> {
  signal?.throwIfAborted();
  const profile = await recordingProfile(source, compatibility);
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(index) || index < 0 || index >= profile.boundaries.length - 1) {
    throw new Error("Ungültiges Videosegment");
  }
  const start = profile.boundaries[index];
  const length = profile.boundaries[index + 1] - start;
  const directory = path.join(getCacheBaseDir(), "segments");
  const key = `${await sourceKey(source, compatibility)}-${index}`;
  const destination = path.join(directory, `${key}.ts`);
  try {
    await fs.access(destination);
    return destination;
  } catch {}
  const existing = jobs.get(key);
  if (existing && !existing.controller.signal.aborted) return watchJob(existing, signal);

  const job: SegmentJob = {
    promise: Promise.resolve(""),
    controller: new AbortController(),
    users: 0,
    settled: false,
  };
  const schedule = profile.copyVideo ? copyLimited : transcodeLimited;
  const threads = profile.copyVideo ? "1" : TRANSCODE_THREADS;

  const pending = schedule(async () => {
    job.controller.signal.throwIfAborted();
    await fs.mkdir(directory, { recursive: true });
    void cleanSegments(directory).catch(() => undefined);
    const temporary = `${destination}.${process.pid}.tmp`;
    const windowFile = temporary + ".mp4";
    try {
      const render = (input: string, seek: number) => run(
        "ffmpeg",
        [
          "-y",
          "-nostdin",
          "-hide_banner",
          "-loglevel",
          "error",
          "-threads",
          threads,
          "-ss",
          String(seek),
          "-i",
          input,
          "-t",
          String(length),
          "-map",
          "0:v:0",
          "-map",
          "0:a:0?",
          ...(profile.copyVideo
            ? ["-c:v", "copy"]
            : [
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-tune",
                "zerolatency",
                "-crf",
                "23",
                "-pix_fmt",
                "yuv420p",
                "-vf",
                "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
                "-maxrate",
                "4M",
                "-bufsize",
                "8M",
                "-threads",
                threads,
              ]),
          "-c:a",
          "aac",
          "-b:a",
          "96k",
          "-output_ts_offset",
          String(start),
          "-muxdelay",
          "0",
          "-muxpreload",
          "0",
          "-f",
          "mpegts",
          temporary,
        ],
        { timeout: 60_000, maxBuffer: 64 * 1024, signal: job.controller.signal }
      );
      const offsets = profile.offsets;
      if (offsets && offsets[index + 1] - offsets[index] <= 32 * 1024 ** 2) {
        try {
          const handle = await fs.open(source, "r");
          try {
            const header = Buffer.alloc(offsets[0]);
            const payload = Buffer.alloc(offsets[index + 1] - offsets[index]);
            if ((await handle.read(header, 0, header.length, 0)).bytesRead !== header.length ||
                (await handle.read(payload, 0, payload.length, offsets[index])).bytesRead !== payload.length) {
              throw new Error("Unvollständiges MP4-Fragment");
            }
            await fs.writeFile(windowFile, [header, payload], { signal: job.controller.signal });
          } finally {
            await handle.close();
          }
          await render(windowFile, 0);
        } catch {
          job.controller.signal.throwIfAborted();
          await render(source, start);
        }
      } else {
        await render(source, start);
      }
      await fs.rename(temporary, destination);
      return destination;
    } finally {
      await fs.rm(temporary, { force: true });
      if (profile.offsets) await fs.rm(windowFile, { force: true });
    }
  });
  job.promise = pending.finally(() => {
    job.settled = true;
    if (jobs.get(key) === job) jobs.delete(key);
  });
  jobs.set(key, job);
  return watchJob(job, signal);
}
