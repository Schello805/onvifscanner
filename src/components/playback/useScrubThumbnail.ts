"use client";

import { useEffect, useRef, useState } from "react";

const MAX_CACHE_ENTRIES = 160;
const thumbUrlCache = new Map<string, string>();

function rememberThumb(key: string, blobUrl: string) {
  if (thumbUrlCache.has(key)) {
    const existing = thumbUrlCache.get(key)!;
    if (existing !== blobUrl) URL.revokeObjectURL(blobUrl);
    return existing;
  }
  if (thumbUrlCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = thumbUrlCache.keys().next().value;
    if (oldestKey) {
      const oldestUrl = thumbUrlCache.get(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
      thumbUrlCache.delete(oldestKey);
    }
  }
  thumbUrlCache.set(key, blobUrl);
  return blobUrl;
}

export function useScrubThumbnail(
  clipId: string | undefined,
  offsetSec: number | undefined
): { url: string | null; loading: boolean } {
  const requested =
    clipId && typeof offsetSec === "number" && Number.isFinite(offsetSec)
      ? Math.max(0, Math.floor(offsetSec / 5) * 5)
      : null;
  const latest = useRef(requested);
  latest.current = requested;
  const [sample, setSample] = useState<{id: string; seconds: number | null} | null>(null);
  const visible = requested !== null;
  useEffect(() => {
    if (!clipId || !visible) { setSample(null); return; }
    const update = () => setSample(previous => previous?.id === clipId && previous.seconds === latest.current
      ? previous : { id: clipId, seconds: latest.current });
    update();
    const timer = window.setInterval(update, 450);
    return () => window.clearInterval(timer);
  }, [clipId, visible]);
  const quantized = visible && sample && sample.id === clipId ? sample.seconds : null;
  const cacheKey = clipId && quantized !== null ? `${clipId}:${quantized}` : null;

  const [state, setState] = useState<{ key: string | null; url: string | null; loading: boolean }>({
    key: null,
    url: null,
    loading: false,
  });

  useEffect(() => {
    if (!cacheKey || !clipId || quantized === null) {
      setState({ key: null, url: null, loading: false });
      return;
    }

    const cached = thumbUrlCache.get(cacheKey);
    if (cached) {
      setState({ key: cacheKey, url: cached, loading: false });
      return;
    }

    setState((prev) => ({
      key: cacheKey,
      // Keep showing last frame from the same clip while adjacent frame loads so hover feels fluid
      url: prev.key?.startsWith(`${clipId}:`) ? prev.url : null,
      loading: true,
    }));

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/nvr/recordings/preview?clipId=${encodeURIComponent(clipId)}&t=${quantized}`,
          { signal: controller.signal }
        );
        const contentType = (res.headers.get("content-type") || "").toLowerCase();
        if (!res.ok || !contentType.startsWith("image/")) {
          if (!controller.signal.aborted) {
            setState((prev) =>
              prev.key === cacheKey ? { key: cacheKey, url: prev.url, loading: false } : prev
            );
          }
          return;
        }
        const blob = await res.blob();
        if (controller.signal.aborted || blob.size < 64) return;
        const objectUrl = rememberThumb(cacheKey, URL.createObjectURL(blob));
        setState({ key: cacheKey, url: objectUrl, loading: false });
      } catch {
        if (!controller.signal.aborted) {
          setState((prev) =>
            prev.key === cacheKey ? { key: cacheKey, url: prev.url, loading: false } : prev
          );
        }
      }
    }, 90);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [cacheKey, clipId, quantized]);

  if (!cacheKey) return { url: null, loading: false };
  const immediateCached = thumbUrlCache.get(cacheKey);
  if (immediateCached) return { url: immediateCached, loading: false };
  return state.key === cacheKey ? { url: state.url, loading: state.loading } : { url: null, loading: true };
}
