"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import Hls from "hls.js";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  Layers,
  Loader2,
  Pause,
  Play,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  buildPlaybackDeepLink,
  type EpisodeEventInput,
  type MotionEpisode,
} from "@/lib/episodes";

type RecordingClipSummary = {
  id: string;
  cameraId: string;
  timestamp: string;
  durationSeconds?: number;
  durationEstimateSec?: number;
};

type ResolvedStation = {
  status: "loading" | "video" | "snapshot";
  clipId?: string;
  seekOffsetSec: number;
  clipDurationSec: number;
  segmentDurationSec: number;
};

const STORY_SEGMENT_SEC = 14; // Play ~14s per station before advancing to the next camera
const SNAPSHOT_FALLBACK_SEC = 4.5; // Show snapshot fallback for 4.5s before advancing

function toLocalDateStr(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

function formatClockFull(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatDayShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return "Heute";
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return "Gestern";
  }
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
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
    // Allow 8s tolerance around clip boundaries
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

type EpisodeStoryModalProps = {
  episode: MotionEpisode;
  onClose: () => void;
};

export function EpisodeStoryModal({ episode, onClose }: EpisodeStoryModalProps) {
  const [mounted, setMounted] = useState(false);

  // Chronological order (oldest -> newest) so the story plays from start to end
  const stations: EpisodeEventInput[] = useMemo(
    () =>
      [...episode.events].sort(
        (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)
      ),
    [episode.events]
  );

  const [activeIndex, setActiveIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(true);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [stationProgress, setStationProgress] = useState(0); // 0..1 for current station
  const [videoReady, setVideoReady] = useState(false);
  const [resolvedMap, setResolvedMap] = useState<Record<string, ResolvedStation>>({});

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  const clipCacheRef = useRef<Map<string, RecordingClipSummary[]>>(new Map());

  const currentEvent = stations[activeIndex] ?? stations[0];
  const currentResolved: ResolvedStation = currentEvent
    ? resolvedMap[currentEvent.id] ?? {
        status: "loading",
        seekOffsetSec: 0,
        clipDurationSec: STORY_SEGMENT_SEC,
        segmentDurationSec: STORY_SEGMENT_SEC,
      }
    : {
        status: "snapshot",
        seekOffsetSec: 0,
        clipDurationSec: SNAPSHOT_FALLBACK_SEC,
        segmentDurationSec: SNAPSHOT_FALLBACK_SEC,
      };

  useEffect(() => {
    setMounted(true);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  const goNext = useCallback(() => {
    setActiveIndex((prev) => {
      if (prev + 1 < stations.length) {
        return prev + 1;
      }
      setPlaying(false);
      return prev;
    });
  }, [stations.length]);

  const goPrev = useCallback(() => {
    setActiveIndex((prev) => Math.max(0, prev - 1));
    setPlaying(true);
  }, []);

  // Keyboard shortcuts: Escape, Left/Right, Space
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setActiveIndex((prev) => Math.min(stations.length - 1, prev + 1));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [goPrev, onClose, stations.length]);

  // Resolve matching recording clips for all unique (cameraId, date) pairs in the episode
  useEffect(() => {
    let cancelled = false;

    async function resolveAll() {
      const uniqueKeys = new Map<string, { cameraId: string; date: string }>();
      for (const ev of stations) {
        const date = toLocalDateStr(ev.timestamp);
        if (!ev.cameraId || !date) continue;
        const key = `${ev.cameraId}::${date}`;
        if (!uniqueKeys.has(key)) {
          uniqueKeys.set(key, { cameraId: ev.cameraId, date });
        }
      }

      await Promise.all(
        Array.from(uniqueKeys.entries()).map(async ([key, { cameraId, date }]) => {
          if (clipCacheRef.current.has(key)) return;
          try {
            const res = await fetch(
              `/api/nvr/recordings?cameraId=${encodeURIComponent(cameraId)}&date=${encodeURIComponent(date)}`,
              { cache: "no-store" }
            );
            if (!res.ok) {
              clipCacheRef.current.set(key, []);
              return;
            }
            const data = await res.json().catch(() => ({}));
            const clips: RecordingClipSummary[] = Array.isArray(data?.clips) ? data.clips : [];
            clipCacheRef.current.set(key, clips);
          } catch {
            clipCacheRef.current.set(key, []);
          }
        })
      );

      if (cancelled) return;

      const nextResolved: Record<string, ResolvedStation> = {};
      stations.forEach((ev, idx) => {
        const date = toLocalDateStr(ev.timestamp);
        const key = `${ev.cameraId}::${date}`;
        const clips = clipCacheRef.current.get(key) ?? [];
        const eventMs = Date.parse(ev.timestamp);
        const matched = Number.isFinite(eventMs) ? findMatchingClip(clips, eventMs) : null;

        if (matched) {
          // If the next event is soon after on another camera, trim segment slightly if helpful, min 8s, max 16s
          const nextEv = stations[idx + 1];
          let segDur = STORY_SEGMENT_SEC;
          if (nextEv && nextEv.cameraId !== ev.cameraId) {
            const gapSec = (Date.parse(nextEv.timestamp) - eventMs) / 1000;
            if (gapSec >= 6 && gapSec <= STORY_SEGMENT_SEC) {
              segDur = Math.max(8, Math.round(gapSec + 2));
            }
          }
          const remainingInClip = Math.max(4, matched.durationSec - matched.seekOffsetSec);
          nextResolved[ev.id] = {
            status: "video",
            clipId: matched.clip.id,
            seekOffsetSec: matched.seekOffsetSec,
            clipDurationSec: matched.durationSec,
            segmentDurationSec: Math.min(segDur, remainingInClip),
          };
        } else {
          nextResolved[ev.id] = {
            status: "snapshot",
            seekOffsetSec: 0,
            clipDurationSec: SNAPSHOT_FALLBACK_SEC,
            segmentDurationSec: SNAPSHOT_FALLBACK_SEC,
          };
        }
      });

      setResolvedMap(nextResolved);
    }

    void resolveAll();
    return () => {
      cancelled = true;
    };
  }, [stations]);

  // Keep active filmstrip thumbnail scrolled into view
  useEffect(() => {
    const container = filmstripRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(`[data-station-idx="${activeIndex}"]`);
    if (activeEl) {
      activeEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  }, [activeIndex]);

  // Attach HLS or native video whenever active station or resolved clip changes
  useEffect(() => {
    setStationProgress(0);
    setVideoReady(false);

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const video = videoRef.current;
    if (!video || currentResolved.status !== "video" || !currentResolved.clipId) {
      return;
    }

    const hlsUrl = `/api/nvr/recordings/hls?clipId=${encodeURIComponent(currentResolved.clipId)}`;
    const startAt = currentResolved.seekOffsetSec;
    video.muted = muted;

    const tryPlay = () => {
      if (!playing) return;
      video.play().catch(() => {
        // Autoplay fallback: ensure muted and retry once
        video.muted = true;
        setMuted(true);
        video.play().catch(() => undefined);
      });
    };

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        startPosition: startAt,
        startFragPrefetch: true,
        maxBufferLength: 20,
        backBufferLength: 10,
      });
      hlsRef.current = hls;
      hls.loadSource(hlsUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (Math.abs(video.currentTime - startAt) > 2) {
          try {
            video.currentTime = startAt;
          } catch {}
        }
        tryPlay();
      });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (data.fatal) {
          hls.destroy();
          hlsRef.current = null;
          // Fallback to direct MP4 stream if HLS fails
          video.src = `/api/nvr/recordings/stream?clipId=${encodeURIComponent(currentResolved.clipId!)}#t=${Math.floor(startAt)}`;
          tryPlay();
        }
      });
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = hlsUrl;
      const onMeta = () => {
        try {
          video.currentTime = startAt;
        } catch {}
        tryPlay();
      };
      video.addEventListener("loadedmetadata", onMeta, { once: true });
    } else {
      video.src = `/api/nvr/recordings/stream?clipId=${encodeURIComponent(currentResolved.clipId)}#t=${Math.floor(startAt)}`;
      tryPlay();
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
    // Intentionally re-run only when station or resolved clip changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, currentResolved.status, currentResolved.clipId, currentResolved.seekOffsetSec]);

  // Sync play/pause & mute state to video element
  useEffect(() => {
    const video = videoRef.current;
    if (!video || currentResolved.status !== "video") return;
    video.muted = muted;
    if (playing) {
      video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [playing, muted, currentResolved.status]);

  // Snapshot fallback auto-advance timer
  useEffect(() => {
    if (currentResolved.status !== "snapshot" || !playing) return;
    const totalMs = SNAPSHOT_FALLBACK_SEC * 1000;
    const started = performance.now();
    const timer = window.setInterval(() => {
      const elapsed = performance.now() - started;
      const frac = Math.min(1, elapsed / totalMs);
      setStationProgress(frac);
      if (frac >= 1) {
        window.clearInterval(timer);
        if (autoAdvance && activeIndex + 1 < stations.length) {
          goNext();
        } else {
          setPlaying(false);
        }
      }
    }, 80);
    return () => window.clearInterval(timer);
  }, [activeIndex, autoAdvance, currentResolved.status, goNext, playing, stations.length]);

  const handleVideoTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || currentResolved.status !== "video") return;
    const elapsed = Math.max(0, video.currentTime - currentResolved.seekOffsetSec);
    const segDur = Math.max(4, currentResolved.segmentDurationSec);
    const frac = Math.min(1, elapsed / segDur);
    setStationProgress(frac);
    if (frac >= 1 && autoAdvance && playing) {
      if (activeIndex + 1 < stations.length) {
        goNext();
      } else {
        video.pause();
        setPlaying(false);
      }
    }
  };

  if (!mounted || !currentEvent) return null;

  const deepLink = buildPlaybackDeepLink(currentEvent.cameraId, currentEvent.timestamp);

  return createPortal(
    <div
      className="fixed inset-0 z-[200000] flex items-center justify-center bg-black/85 p-2 sm:p-4 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Episode ${episode.routeLabel}`}
    >
      <div
        className="flex max-h-[94dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Story Progress Bars (one bar per station) */}
        <div className="flex gap-1.5 bg-slate-950 px-3 pt-3 pb-1.5">
          {stations.map((st, idx) => {
            const fillPct =
              idx < activeIndex
                ? 100
                : idx === activeIndex
                ? Math.round(stationProgress * 100)
                : 0;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => {
                  setActiveIndex(idx);
                  setPlaying(true);
                }}
                className="group relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/15 transition hover:bg-white/25"
                title={`${idx + 1}. ${st.cameraName} (${formatClockFull(st.timestamp)})`}
              >
                <div
                  className="h-full rounded-full bg-amber-400 transition-[width] duration-150 ease-linear"
                  style={{ width: `${fillPct}%` }}
                />
              </button>
            );
          })}
        </div>

        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-slate-900/70 px-4 py-2.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                <Layers className="h-3 w-3" />
                Station {activeIndex + 1} / {stations.length}
              </span>
              <span className="font-mono text-xs text-slate-300">
                {formatDayShort(episode.startedAt)} · {formatClock(episode.startedAt)}–
                {formatClock(episode.endedAt)} Uhr
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2 truncate">
              <h3 className="truncate text-sm font-bold text-white">
                {currentEvent.cameraName}
              </h3>
              <span className="font-mono text-xs text-amber-300 shrink-0">
                {formatClockFull(currentEvent.timestamp)}
              </span>
              {currentEvent.message && (
                <span className="hidden sm:inline truncate text-xs text-slate-400">
                  · {currentEvent.message}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Link
              href={deepLink}
              onClick={onClose}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 transition"
              title="Diese Stelle in der Vollbild-Wiedergabe öffnen"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">In Wiedergabe</span>
            </Link>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white transition"
              aria-label="Episode schließen"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Main 16:9 Story Stage */}
        <div className="relative aspect-video w-full bg-black overflow-hidden select-none">
          {currentResolved.status === "video" ? (
            <>
              <video
                ref={videoRef}
                className="h-full w-full object-contain bg-black"
                playsInline
                muted={muted}
                poster={currentEvent.imageUrl || undefined}
                onCanPlay={() => setVideoReady(true)}
                onTimeUpdate={handleVideoTimeUpdate}
                onEnded={() => {
                  if (autoAdvance && activeIndex + 1 < stations.length) {
                    goNext();
                  } else {
                    setPlaying(false);
                  }
                }}
                onClick={() => setPlaying((p) => !p)}
              />
              {!videoReady && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35">
                  <div className="inline-flex items-center gap-2 rounded-full bg-black/75 border border-white/15 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-sm">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                    Clip wird geladen…
                  </div>
                </div>
              )}
            </>
          ) : currentResolved.status === "loading" ? (
            <div className="relative h-full w-full">
              {currentEvent.imageUrl && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={currentEvent.imageUrl}
                  alt={currentEvent.cameraName}
                  className="h-full w-full object-contain opacity-60"
                />
              )}
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="inline-flex items-center gap-2 rounded-full bg-black/75 border border-white/15 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-sm">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  Aufnahme wird gesucht…
                </div>
              </div>
            </div>
          ) : (
            <div className="relative h-full w-full flex items-center justify-center bg-black">
              {currentEvent.imageUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={currentEvent.imageUrl}
                  alt={currentEvent.cameraName}
                  className="h-full w-full object-contain"
                />
              ) : (
                <Film className="h-12 w-12 text-slate-600" />
              )}
              <span className="absolute top-3 left-3 rounded-md bg-black/75 border border-white/15 px-2.5 py-1 text-[11px] font-medium text-slate-200 backdrop-blur-sm">
                Kein Video vorhanden · Standbild
              </span>
            </div>
          )}

          {/* Left / Right Station Navigation Buttons */}
          {activeIndex > 0 && (
            <button
              type="button"
              onClick={goPrev}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 rounded-full bg-black/65 border border-white/15 p-2 text-white hover:bg-black/85 hover:border-amber-400/60 transition"
              aria-label="Vorherige Station"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          {activeIndex + 1 < stations.length && (
            <button
              type="button"
              onClick={() => {
                setActiveIndex((prev) => Math.min(stations.length - 1, prev + 1));
                setPlaying(true);
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full bg-black/65 border border-white/15 p-2 text-white hover:bg-black/85 hover:border-amber-400/60 transition"
              aria-label="Nächste Station"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          )}

          {/* Bottom-overlay controls */}
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-3.5 pb-2.5 pt-8">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (!playing && activeIndex === stations.length - 1 && stationProgress >= 0.99) {
                    setActiveIndex(0);
                    setPlaying(true);
                  } else {
                    setPlaying((p) => !p);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 transition"
              >
                {playing ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-slate-950" />
                    Pause
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-slate-950" />
                    {activeIndex === stations.length - 1 && stationProgress >= 0.99
                      ? "Nochmal"
                      : "Abspielen"}
                  </>
                )}
              </button>

              {currentResolved.status === "video" && (
                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  className="rounded-lg bg-black/65 border border-white/15 p-1.5 text-slate-200 hover:bg-black/85 hover:text-white transition"
                  title={muted ? "Ton einschalten" : "Ton ausschalten"}
                >
                  {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setAutoAdvance((a) => !a)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                autoAdvance
                  ? "border-amber-400/50 bg-amber-500/20 text-amber-200"
                  : "border-white/15 bg-black/60 text-slate-400 hover:text-white"
              }`}
              title="Automatisch zur nächsten Kamera der Episode wechseln"
            >
              Auto-Weiter: {autoAdvance ? "An" : "Aus"}
            </button>
          </div>
        </div>

        {/* Bottom Filmstrip Timeline (all stations in chronological order) */}
        <div
          ref={filmstripRef}
          className="flex gap-2 overflow-x-auto border-t border-white/10 bg-slate-900/90 p-2.5 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-transparent"
        >
          {stations.map((st, idx) => {
            const isActive = idx === activeIndex;
            return (
              <button
                key={st.id}
                type="button"
                data-station-idx={idx}
                onClick={() => {
                  setActiveIndex(idx);
                  setPlaying(true);
                }}
                className={`group relative flex w-[144px] sm:w-[164px] shrink-0 flex-col overflow-hidden rounded-lg border text-left transition ${
                  isActive
                    ? "border-amber-400 ring-2 ring-amber-400/40 bg-slate-900"
                    : "border-white/10 bg-slate-950/80 opacity-75 hover:opacity-100 hover:border-white/30"
                }`}
              >
                <div className="relative aspect-video w-full bg-black overflow-hidden">
                  {st.imageUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={st.imageUrl}
                      alt={st.cameraName}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-600">
                      <Film className="h-5 w-5" />
                    </div>
                  )}
                  <span
                    className={`absolute left-1.5 top-1.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                      isActive
                        ? "bg-amber-400 text-slate-950"
                        : "bg-black/75 text-white border border-white/10"
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <span className="absolute right-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-amber-200 border border-white/10">
                    {formatClockFull(st.timestamp)}
                  </span>
                </div>
                <div className="px-2 py-1">
                  <div className="truncate text-[11px] font-semibold text-white">
                    {st.cameraName}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body
  );
}
