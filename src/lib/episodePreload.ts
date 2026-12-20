import type { EpisodeEventInput, MotionEpisode } from "@/lib/episodes";

export type RecordingClipSummary = {
  id: string;
  cameraId: string;
  timestamp: string;
  durationSeconds?: number;
  durationEstimateSec?: number;
};

export type ResolvedStation = {
  status: "loading" | "video" | "snapshot";
  clipId?: string;
  seekOffsetSec: number;
  clipDurationSec: number;
  segmentDurationSec: number;
};

export const STORY_SEGMENT_SEC = 14;
export const SNAPSHOT_FALLBACK_SEC = 4.5;

const RECORDINGS_CACHE_TTL_MS = 45_000;
const recordingsCache = new Map<string, { fetchedAt: number; clips: RecordingClipSummary[] }>();
const recordingsInflight = new Map<string, Promise<RecordingClipSummary[]>>();
const prewarmedKeys = new Set<string>();

export function toLocalDateStr(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function fetchCameraDayClips(cameraId: string, date: string): Promise<RecordingClipSummary[]> {
  const key = `${cameraId}::${date}`;
  const cached = recordingsCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < RECORDINGS_CACHE_TTL_MS) {
    return cached.clips;
  }
  const existingPromise = recordingsInflight.get(key);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    try {
      const res = await fetch(
        `/api/nvr/recordings?cameraId=${encodeURIComponent(cameraId)}&date=${encodeURIComponent(date)}`,
        { cache: "no-store" }
      );
      if (!res.ok) return [];
      const data = await res.json().catch(() => ({}));
      const clips: RecordingClipSummary[] = Array.isArray(data?.clips) ? data.clips : [];
      recordingsCache.set(key, { fetchedAt: Date.now(), clips });
      return clips;
    } catch {
      return [];
    } finally {
      recordingsInflight.delete(key);
    }
  })();

  recordingsInflight.set(key, promise);
  return promise;
}

function findMatchingClip(
  clips: RecordingClipSummary[],
  eventMs: number
): { clip: RecordingClipSummary; seekOffsetSec: number; durationSec: number } | null {
  let best: { clip: RecordingClipSummary; seekOffsetSec: number; durationSec: number; diff: number } | null = null;
  for (const clip of clips) {
    const startMs = Date.parse(clip.timestamp);
    if (!Number.isFinite(startMs)) continue;
    const dur = Math.max(5, Number(clip.durationSeconds ?? clip.durationEstimateSec ?? 60));
    const endMs = startMs + dur * 1000;
    if (eventMs >= startMs - 8_000 && eventMs <= endMs + 8_000) {
      const rawOffset = (eventMs - startMs) / 1000;
      const seekOffsetSec = Math.max(0, Math.min(Math.max(0, dur - 3), rawOffset - 3));
      const diff = Math.abs(eventMs - Math.max(startMs, Math.min(endMs, eventMs)));
      if (!best || diff < best.diff) {
        best = { clip, seekOffsetSec, durationSec: dur, diff };
      }
    }
  }
  return best ? { clip: best.clip, seekOffsetSec: best.seekOffsetSec, durationSec: best.durationSec } : null;
}

/**
 * Resolves all stations of an episode to their matching recording clips and seek offsets.
 * Uses an in-memory cache so hover-prewarm and modal open share the same result instantaneously.
 */
export async function resolveEpisodeStations(
  stations: EpisodeEventInput[]
): Promise<Record<string, ResolvedStation>> {
  const uniqueKeys = new Map<string, { cameraId: string; date: string }>();
  for (const ev of stations) {
    const date = toLocalDateStr(ev.timestamp);
    if (!ev.cameraId || !date) continue;
    const key = `${ev.cameraId}::${date}`;
    if (!uniqueKeys.has(key)) {
      uniqueKeys.set(key, { cameraId: ev.cameraId, date });
    }
  }

  const dayClipMap = new Map<string, RecordingClipSummary[]>();
  await Promise.all(
    Array.from(uniqueKeys.entries()).map(async ([key, { cameraId, date }]) => {
      const clips = await fetchCameraDayClips(cameraId, date);
      dayClipMap.set(key, clips);
    })
  );

  const resolved: Record<string, ResolvedStation> = {};
  stations.forEach((ev, idx) => {
    const date = toLocalDateStr(ev.timestamp);
    const key = `${ev.cameraId}::${date}`;
    const clips = dayClipMap.get(key) ?? [];
    const eventMs = Date.parse(ev.timestamp);
    const matched = Number.isFinite(eventMs) ? findMatchingClip(clips, eventMs) : null;

    if (matched) {
      const nextEv = stations[idx + 1];
      let segDur = STORY_SEGMENT_SEC;
      if (nextEv && nextEv.cameraId !== ev.cameraId) {
        const gapSec = (Date.parse(nextEv.timestamp) - eventMs) / 1000;
        if (gapSec >= 6 && gapSec <= STORY_SEGMENT_SEC) {
          segDur = Math.max(8, Math.round(gapSec + 2));
        }
      }
      const remainingInClip = Math.max(4, matched.durationSec - matched.seekOffsetSec);
      resolved[ev.id] = {
        status: "video",
        clipId: matched.clip.id,
        seekOffsetSec: matched.seekOffsetSec,
        clipDurationSec: matched.durationSec,
        segmentDurationSec: Math.min(segDur, remainingInClip),
      };
    } else {
      resolved[ev.id] = {
        status: "snapshot",
        seekOffsetSec: 0,
        clipDurationSec: SNAPSHOT_FALLBACK_SEC,
        segmentDurationSec: SNAPSHOT_FALLBACK_SEC,
      };
    }
  });

  return resolved;
}

/**
 * Parses an HLS M3U8 playlist and returns the URLs of the segments covering [seekOffsetSec, seekOffsetSec + windowSec].
 */
function pickTargetSegmentUrls(manifestText: string, seekOffsetSec: number, maxSegments = 2): string[] {
  const lines = manifestText.split(/\r?\n/);
  const segments: Array<{ duration: number; url: string }> = [];
  let pendingDuration: number | null = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const dur = parseFloat(line.slice(8).split(",")[0] ?? "0");
      pendingDuration = Number.isFinite(dur) && dur > 0 ? dur : 4;
    } else if (!line.startsWith("#") && pendingDuration !== null) {
      segments.push({ duration: pendingDuration, url: line });
      pendingDuration = null;
    }
  }

  if (segments.length === 0) return [];

  let cursor = 0;
  let startIdx = 0;
  for (let i = 0; i < segments.length; i++) {
    const segEnd = cursor + segments[i].duration;
    if (segEnd > seekOffsetSec) {
      startIdx = i;
      break;
    }
    cursor = segEnd;
    startIdx = i;
  }

  return segments.slice(startIdx, startIdx + maxSegments).map((s) => s.url);
}

/**
 * Pre-warms the HLS manifest + target segments for a resolved station into both
 * the server disk cache and the browser HTTP cache (max-age=3600).
 */
export async function prewarmStation(
  station: ResolvedStation | undefined,
  maxSegments = 2,
  signal?: AbortSignal
): Promise<boolean> {
  if (!station || station.status !== "video" || !station.clipId) return false;
  const cacheKey = `${station.clipId}@${Math.floor(station.seekOffsetSec / 2)}#${maxSegments}`;
  if (prewarmedKeys.has(cacheKey)) return true;
  prewarmedKeys.add(cacheKey);

  try {
    const manifestUrl = `/api/nvr/recordings/hls?clipId=${encodeURIComponent(station.clipId)}`;
    const manifestRes = await fetch(manifestUrl, { signal });
    if (!manifestRes.ok) {
      prewarmedKeys.delete(cacheKey);
      return false;
    }
    const manifestText = await manifestRes.text();
    const segmentUrls = pickTargetSegmentUrls(manifestText, station.seekOffsetSec, maxSegments);
    if (segmentUrls.length === 0) return true;

    // Fetch segments sequentially so we don't flood the server's FFmpeg queue
    for (const segUrl of segmentUrls) {
      if (signal?.aborted) return false;
      const segRes = await fetch(segUrl, { signal });
      if (segRes.ok) {
        // Consume body so the browser stores the full TS segment in HTTP cache
        await segRes.arrayBuffer();
      }
    }
    return true;
  } catch {
    prewarmedKeys.delete(cacheKey);
    return false;
  }
}

/**
 * Lightweight hover/touch prewarm for an episode card:
 * resolves clip IDs and pre-warms station 1 (2 segments) + station 2 (1 segment).
 */
export async function prewarmEpisode(episode: MotionEpisode): Promise<void> {
  const stations = [...episode.events].sort(
    (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)
  );
  if (stations.length === 0) return;

  const resolved = await resolveEpisodeStations(stations);
  // Pre-warm station 1 immediately, then station 2
  const first = resolved[stations[0].id];
  if (first?.status === "video") {
    await prewarmStation(first, 2);
  }
  if (stations[1]) {
    const second = resolved[stations[1].id];
    if (second?.status === "video") {
      void prewarmStation(second, 1);
    }
  }
}
