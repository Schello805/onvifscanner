"use client";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { MotionEvent, RecordingClip } from "./playbackTypes";
import { activeOverlayEvents, containedVideoRect, overlayEvents, type OverlayEvent } from "./motionOverlay";
import { useClipEventMarkers } from "./useClipEventMarkers";

export function MotionEventOverlay({ videoRef, clip, events, duration, playbackOffset = 0, enabled, ready = true }: { videoRef: RefObject<HTMLVideoElement>; clip: RecordingClip; events: MotionEvent[]; duration: number; playbackOffset?: number; enabled: boolean; ready?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0, videoWidth: 0, videoHeight: 0 });
  const [active, setActive] = useState<OverlayEvent[]>([]);
  const markers = useClipEventMarkers(clip, duration, events, enabled);
  const timeline = useMemo(() => overlayEvents(clip, markers, duration), [clip, markers, duration]);
  useEffect(() => {
    setActive([]);
    if (!enabled || !ready || !timeline.length) return;
    let frame = 0;
    let disposed = false;
    let currentVideo: HTMLVideoElement | null = null;
    let signature = '';
    const measure = () => {
      const bounds = host.current?.getBoundingClientRect();
      if (!bounds) return;
      const next = { width: bounds.width, height: bounds.height, videoWidth: currentVideo?.videoWidth || 0, videoHeight: currentVideo?.videoHeight || 0 };
      setDimensions(previous => Object.keys(next).every(key => previous[key as keyof typeof next] === next[key as keyof typeof next]) ? previous : next);
    };
    const detach = () => {
      currentVideo?.removeEventListener('loadedmetadata', measure);
      currentVideo?.removeEventListener('resize', measure);
    };
    const tick = () => {
      if (disposed) return;
      if (currentVideo !== videoRef.current) {
        detach(); currentVideo = videoRef.current;
        currentVideo?.addEventListener('loadedmetadata', measure);
        currentVideo?.addEventListener('resize', measure);
        measure();
      }
      const matches = currentVideo && !currentVideo.seeking && currentVideo.readyState >= 2 ? activeOverlayEvents(timeline, playbackOffset + currentVideo.currentTime) : [];
      const nextSignature = matches.map(event => event.id).join('|');
      if (signature !== nextSignature) { signature = nextSignature; setActive(matches); }
      frame = requestAnimationFrame(tick);
    };
    const observer = new ResizeObserver(measure);
    if (host.current) observer.observe(host.current);
    tick();
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); detach(); };
  }, [enabled, ready, timeline, playbackOffset, videoRef]);
  const rect = containedVideoRect(dimensions.width, dimensions.height, dimensions.videoWidth, dimensions.videoHeight);
  const expandMinBox = (box: [number, number, number, number]): [number, number, number, number] => {
    const MIN = 0.1;
    let [x, y, w, h] = box;
    if (w < MIN) {
      x = Math.max(0, Math.min(1 - MIN, x + w / 2 - MIN / 2));
      w = MIN;
    }
    if (h < MIN) {
      y = Math.max(0, Math.min(1 - MIN, y + h / 2 - MIN / 2));
      h = MIN;
    }
    return [x, y, w, h];
  };
  return <div ref={host} aria-label="Bewegungsmarkierungen" className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
    {enabled && ready && rect && active.length > 0 && <>
      <div className="absolute" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
        {active.flatMap(event => event.boxes.map((rawBox, index) => {
          const box = expandMinBox(rawBox);
          return <div key={`${event.id}-${index}`} data-motion-box={event.id} aria-label={`Bewegungsbereich um ${event.time}`} className="absolute rounded-sm border-2 border-red-500 bg-red-500/10 shadow-[0_0_10px_rgba(239,68,68,0.4)]" style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${box[2] * 100}%`, height: `${box[3] * 100}%` }} />;
        }))}
      </div>
      <div className="absolute bottom-3 left-3 right-3 flex flex-wrap gap-1 text-[10px] sm:text-xs">
        {active.map(event => <span key={event.id} data-motion-event={event.id} className="max-w-full rounded-lg border border-red-500/50 bg-black/80 px-2 py-1 text-red-200">Bewegung · {event.time} Uhr · {event.boxes.length ? 'Ereignisposition' : 'keine Positionsdaten gespeichert'}</span>)}
      </div>
    </>}
  </div>;
}
