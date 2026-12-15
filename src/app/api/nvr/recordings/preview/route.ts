import { createHash } from "crypto";
import { execFile, type ChildProcess, type ExecFileOptionsWithBufferEncoding } from "child_process";
import { promises as fs } from "fs";
import path from "path";
import { promisify } from "util";
import { recordingFile } from "@/lib/recordingFile";
import { getLoadState } from "@/lib/operations";
import { runStorageIO } from "@/lib/nvr/storageIO";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const run = promisify(execFile);
const previewChildren = new Set<ChildProcess>();
function runPreview(command: string, args: string[], options: ExecFileOptionsWithBufferEncoding) {
  if (previewChildren.size >= 1) throw new Error("Preview busy");
  const pending = run(command, args, options);
  previewChildren.add(pending.child);
  pending.child.once("close", () => previewChildren.delete(pending.child));
  return pending;
}

type ThumbJob = {
  promise: Promise<Buffer>;
  controller: AbortController;
  users: number;
  settled: boolean;
};

const activeThumbJobs = new Map<string, ThumbJob>();
let runningThumbs = 0;
const thumbQueue: Array<() => void> = [];
let lastThumbCleanup = 0;

async function runLimitedThumb<T>(fn: () => Promise<T>): Promise<T> {
  if (runningThumbs >= 1) {
    if (thumbQueue.length >= 2) throw new Error("Preview busy");
    await new Promise<void>((resolve) => thumbQueue.push(resolve));
  } else {
    runningThumbs += 1;
  }
  try {
    return await fn();
  } finally {
    const next = thumbQueue.shift();
    if (next) next();
    else runningThumbs -= 1;
  }
}

function watchThumbJob(job: ThumbJob, signal: AbortSignal): Promise<Buffer> {
  if (signal.aborted) {
    if (!job.users && !job.settled) job.controller.abort();
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  job.users += 1;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = () => {
      if (done) return false;
      done = true;
      signal.removeEventListener("abort", onAbort);
      job.users -= 1;
      if (!job.users && !job.settled) job.controller.abort();
      return true;
    };
    const onAbort = () => {
      if (finish()) reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    job.promise.then(
      (buf) => {
        if (finish()) resolve(buf);
      },
      (err) => {
        if (finish()) reject(err);
      }
    );
  });
}

async function cleanupThumbDir(dir: string) {
  if (Date.now() - lastThumbCleanup < 120_000) return;
  lastThumbCleanup = Date.now();
  try {
    const entries = await fs.readdir(dir);
    if (entries.length < 400) return;
    const stats = await Promise.all(
      entries
        .filter((e) => e.endsWith(".jpg"))
        .map(async (e) => {
          const full = path.join(dir, e);
          const st = await fs.stat(full).catch(() => null);
          return st ? { full, mtimeMs: st.mtimeMs, size: st.size } : null;
        })
    );
    const valid = stats
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    let totalBytes = valid.reduce((acc, item) => acc + item.size, 0);
    const maxBytes = 180 * 1024 * 1024;
    for (const item of valid) {
      if (Date.now() - item.mtimeMs > 86_400_000 || totalBytes > maxBytes) {
        await fs.rm(item.full, { force: true }).catch(() => undefined);
        totalBytes -= item.size;
      }
    }
  } catch {}
}

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const clipId = params.get("clipId");
    if (!clipId) {
      return new Response("Clip ID missing", { status: 400 });
    }
    const rawTime = Number(params.get("t") || "0");
    const quantizedSec = Math.max(0, Math.floor((Number.isFinite(rawTime) ? rawTime : 0) / 5) * 5);

    const source = await recordingFile(clipId);
    const stat = await runStorageIO("stat", { path: source });
    const baseDir = path.resolve(
      process.env.PLAYBACK_CACHE_DIR || path.join(process.cwd(), "data", "playback-cache"),
      "thumbs"
    );
    const hash = createHash("sha256")
      .update(`thumb-v1:${source}:${stat.size}:${stat.mtimeMs}`)
      .digest("hex")
      .slice(0, 32);
    const jobKey = `${hash}-${quantizedSec}`;
    const cachedFile = path.join(baseDir, `${jobKey}.jpg`);

    try {
      const bytes = await fs.readFile(cachedFile);
      return new Response(new Uint8Array(bytes), {
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": "private, max-age=3600",
        },
      });
    } catch {}

    if (!getLoadState().optionalWork) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", "Retry-After": "5" } });
    let job = activeThumbJobs.get(jobKey);
    if (!job || job.controller.signal.aborted) {
      const controller = new AbortController();
      const created: ThumbJob = {
        promise: Promise.resolve(Buffer.alloc(0)),
        controller,
        users: 0,
        settled: false,
      };
      created.promise = runLimitedThumb(async () => {
        controller.signal.throwIfAborted();
        if (!getLoadState().optionalWork) throw new Error("Preview busy");
        await fs.mkdir(baseDir, { recursive: true });
        void cleanupThumbDir(baseDir);

        // Extract single keyframe closest to quantizedSec (0 non-keyframes decoded!)
        const { stdout } = await runPreview(
          "ffmpeg",
          [
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "1",
            "-skip_frame",
            "nokey",
            "-ss",
            String(quantizedSec),
            "-i",
            source,
            "-frames:v",
            "1",
            "-vf",
            "scale=280:-2",
            "-q:v",
            "6",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
          ],
          {
            encoding: "buffer",
            timeout: 12_000,
            maxBuffer: 2 * 1024 * 1024,
            signal: controller.signal,
          }
        );

        let frameBuf = stdout as unknown as Buffer;
        // Fallback without -skip_frame nokey if quantizedSec landed slightly after final keyframe
        if (!frameBuf || frameBuf.length < 64) {
          const retry = await runPreview(
            "ffmpeg",
            [
              "-nostdin",
              "-hide_banner",
              "-loglevel",
              "error",
              "-threads",
              "1",
              "-ss",
              String(Math.max(0, quantizedSec - 3)),
              "-i",
              source,
              "-frames:v",
              "1",
              "-vf",
              "scale=280:-2",
              "-q:v",
              "6",
              "-f",
              "image2pipe",
              "-vcodec",
              "mjpeg",
              "pipe:1",
            ],
            {
              encoding: "buffer",
              timeout: 12_000,
              maxBuffer: 2 * 1024 * 1024,
              signal: controller.signal,
            }
          );
          frameBuf = retry.stdout as unknown as Buffer;
        }

        if (!frameBuf || frameBuf.length < 64) {
          throw new Error("Kein Vorschaubild verfügbar");
        }

        const tmp = `${cachedFile}.${process.pid}.tmp`;
        await fs
          .writeFile(tmp, frameBuf)
          .then(() => fs.rename(tmp, cachedFile))
          .catch(() => fs.rm(tmp, { force: true }).catch(() => undefined));

        return frameBuf;
      }).finally(() => {
        created.settled = true;
        if (activeThumbJobs.get(jobKey) === created) {
          activeThumbJobs.delete(jobKey);
        }
      });

      activeThumbJobs.set(jobKey, created);
      job = created;
    }

    const jpeg = await watchThumbJob(job, request.signal);
    return new Response(new Uint8Array(jpeg), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }
    const msg = error instanceof Error ? error.message : "Vorschau fehlgeschlagen";
    if (msg === "Preview busy") return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", "Retry-After": "5" } });
    return new Response(msg, { status: msg === "Access denied" ? 403 : 404 });
  }
}
