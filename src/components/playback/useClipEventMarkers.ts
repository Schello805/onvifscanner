"use client";

import { useEffect, useMemo, useState } from "react";
import type { MotionEvent, RecordingClip } from "./playbackTypes";
import { recordingStart } from "./playbackTiming";

export function useClipEventMarkers(clip: RecordingClip, duration: number, fallback: MotionEvent[], enabled: boolean) {
  const start = recordingStart(clip);
  const end = start + Math.ceil(duration);
  const key = `${clip.cameraId}:${start}:${end}`;
  const [loaded, setLoaded] = useState<{ key: string; events: MotionEvent[] } | null>(null);
  useEffect(() => {
    if (!enabled || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 86400) return;
    let disposed = false;
    let pending = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (document.hidden || pending) return;
      pending = true;
      controller = new AbortController();
      const deadline = window.setTimeout(() => controller?.abort(), 5000);
      try {
        const params = new URLSearchParams({ cameraId: clip.cameraId, from: new Date(start * 1000).toISOString(), to: new Date(end * 1000).toISOString() });
        const response = await fetch(`/api/nvr/event-markers?${params}`, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) return;
        const data = await response.json();
        if (!disposed && Array.isArray(data.events)) setLoaded({ key, events: data.events });
      } catch {} finally { window.clearTimeout(deadline); pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => { disposed = true; controller?.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [enabled, clip.cameraId, start, end, key]);
  return useMemo(() => {
    const merged = new Map(fallback.map(event => [event.id, event]));
    if (loaded?.key === key) for (const event of loaded.events) merged.set(event.id, event);
    return [...merged.values()];
  }, [fallback, loaded, key]);
}
