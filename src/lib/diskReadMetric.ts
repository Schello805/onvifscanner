export type DiskReadMetric = {
  mbPerSec: number;
  bytes: number;
  ms: number;
  updatedAt: number;
};

/**
 * Extracts disk/storage read throughput from an hls.js FRAG_LOADED event.
 * Prefers the server-measured `X-Disk-Read-MBps` header (real storage/NAS read speed)
 * and falls back to client-side fragment transfer speed if the header is unavailable.
 */
export function extractDiskReadMetric(data: {
  networkDetails?: unknown;
  frag?: {
    stats?: {
      loaded?: number;
      loading?: { start?: number; end?: number };
    };
  };
}): DiskReadMetric | null {
  const xhr = data.networkDetails as
    | { getResponseHeader?: (name: string) => string | null }
    | undefined;

  if (xhr && typeof xhr.getResponseHeader === "function") {
    const rawMbps = xhr.getResponseHeader("X-Disk-Read-MBps");
    const rawBytes = xhr.getResponseHeader("X-Segment-Bytes");
    const rawMs = xhr.getResponseHeader("X-Read-Ms");
    const mbPerSec = rawMbps ? Number.parseFloat(rawMbps) : Number.NaN;
    if (Number.isFinite(mbPerSec) && mbPerSec > 0) {
      return {
        mbPerSec,
        bytes: rawBytes ? Number.parseInt(rawBytes, 10) || 0 : 0,
        ms: rawMs ? Number.parseInt(rawMs, 10) || 0 : 0,
        updatedAt: Date.now(),
      };
    }
  }

  const loaded = data.frag?.stats?.loaded ?? 0;
  const start = data.frag?.stats?.loading?.start ?? 0;
  const end = data.frag?.stats?.loading?.end ?? 0;
  const elapsedMs = end - start;
  if (loaded > 16_384 && elapsedMs > 5) {
    const mbPerSec = loaded / (1024 * 1024) / (elapsedMs / 1000);
    if (Number.isFinite(mbPerSec) && mbPerSec > 0) {
      return {
        mbPerSec,
        bytes: loaded,
        ms: Math.round(elapsedMs),
        updatedAt: Date.now(),
      };
    }
  }

  return null;
}

export function formatDiskReadSpeed(mbPerSec: number): string {
  if (!Number.isFinite(mbPerSec) || mbPerSec <= 0) return "";
  if (mbPerSec < 1) {
    const kbPerSec = Math.round(mbPerSec * 1024);
    return `${kbPerSec} KB/s`;
  }
  if (mbPerSec >= 100) {
    return `${Math.round(mbPerSec)} MB/s`;
  }
  return `${mbPerSec.toFixed(1).replace(".", ",")} MB/s`;
}

export function diskReadSpeedTone(mbPerSec: number): string {
  if (mbPerSec < 2) return "text-rose-300";
  if (mbPerSec < 8) return "text-amber-300";
  return "text-emerald-300";
}
