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
  HardDrive,
  Layers,
  Loader2,
  Pause,
  Play,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  diskReadSpeedTone,
  extractDiskReadMetric,
  formatDiskReadSpeed,
  type DiskReadMetric,
} from "@/lib/diskReadMetric";
import { containedVideoRect } from "@/components/playback/motionOverlay";
import {
  buildPlaybackDeepLink,
  type EpisodeEventInput,
  type MotionEpisode,
} from "@/lib/episodes";
import {
  prewarmStation,
  resolveEpisodeStations,
  SNAPSHOT_FALLBACK_SEC,
  STORY_SEGMENT_SEC,
  type ResolvedStation,
} from "@/lib/episodePreload";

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
  const [motionState, setMotionState] = useState<"preroll" | "moving" | "still">("preroll");
  const [stillSeconds, setStillSeconds] = useState(0);
  const [liveMotionBox, setLiveMotionBox] = useState<[number, number, number, number] | null>(null);
  const [stageRect, setStageRect] = useState<{ width: number; height: number; videoWidth: number; videoHeight: number }>({
    width: 0,
    height: 0,
    videoWidth: 0,
    videoHeight: 0,
  });
  const [resolvedMap, setResolvedMap] = useState<Record<string, ResolvedStation>>({});
  const [preloadedIds, setPreloadedIds] = useState<Record<string, boolean>>({});
  const [diskReadMetric, setDiskReadMetric] = useState<DiskReadMetric | null>(null);

  const recordDiskRead = useCallback((metric: DiskReadMetric) => {
    setDiskReadMetric(metric);
  }, []);

  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const autoAdvanceRef = useRef(autoAdvance);
  autoAdvanceRef.current = autoAdvance;
  const lastMotionTimeRef = useRef<number | null>(null);
  const prevFrameLumaRef = useRef<Uint8Array | null>(null);
  const motionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stationAdvancedRef = useRef(false);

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

  // Resolve matching recording clips for all stations (uses shared cache if hover-prewarmed)
  useEffect(() => {
    let cancelled = false;

    void resolveEpisodeStations(stations).then((nextResolved) => {
      if (!cancelled) {
        setResolvedMap(nextResolved);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [stations]);

  useEffect(() => {
    if (!videoReady || activeIndex + 1 >= stations.length) return;
    const controller = new AbortController();

    async function prewarmUpcoming() {
      const st = stations[activeIndex + 1];
      const resolved = resolvedMap[st.id];
      if (resolved?.status !== "video") return;
      const ok = await prewarmStation(resolved, 1, controller.signal);
      if (ok && !controller.signal.aborted) {
        setPreloadedIds((prev) => (prev[st.id] ? prev : { ...prev, [st.id]: true }));
      }
    }

    // Small delay so the active station gets first priority on the network/FFmpeg queue
    const timer = window.setTimeout(() => void prewarmUpcoming(), 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [activeIndex, resolvedMap, stations, videoReady]);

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
    setMotionState("preroll");
    setStillSeconds(0);
    setLiveMotionBox(null);
    lastMotionTimeRef.current = null;
    prevFrameLumaRef.current = null;
    stationAdvancedRef.current = false;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const video = videoRef.current;
    if (!video || currentResolved.status !== "video" || !currentResolved.clipId) {
      return;
    }

    const clipId = currentResolved.clipId;
    const hlsUrl = `/api/nvr/recordings/hls?clipId=${encodeURIComponent(clipId)}`;
    const startAt = currentResolved.seekOffsetSec;
    video.muted = mutedRef.current;

    let cancelled = false;
    let usedCompat = false;
    let usedDirectFallback = false;
    let watchdogTimer: number | null = null;

    const clearWatchdog = () => {
      if (watchdogTimer !== null) {
        window.clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    };

    const alignToBufferedRange = () => {
      if (video.buffered.length === 0) return;
      const bufStart = video.buffered.start(0);
      const bufEnd = video.buffered.end(video.buffered.length - 1);
      // If currentTime is stuck outside the buffered range (e.g. at 0 while buffer is at 132s..156s), snap inside
      if (video.currentTime < bufStart - 0.5 || video.currentTime > bufEnd - 0.25) {
        const target = Math.max(bufStart + 0.1, Math.min(bufEnd - 0.5, startAt));
        try {
          video.currentTime = target;
        } catch {}
      }
    };

    const tryPlay = () => {
      if (cancelled || !playingRef.current) return;
      alignToBufferedRange();
      video.muted = mutedRef.current;
      video.play().catch(() => {
        if (cancelled) return;
        // Autoplay fallback: ensure muted and retry once
        video.muted = true;
        mutedRef.current = true;
        setMuted(true);
        video.play().catch(() => undefined);
      });
    };

    const fallbackToDirectStream = () => {
      if (cancelled || usedDirectFallback) return;
      usedDirectFallback = true;
      clearWatchdog();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      video.src = `/api/nvr/recordings/stream?clipId=${encodeURIComponent(clipId)}#t=${Math.floor(startAt)}`;
      video.load();
      tryPlay();
    };

    const attachHls = (url: string) => {
      if (cancelled) return;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      const hls = new Hls({
        enableWorker: true,
        startPosition: startAt,
        fragLoadingTimeOut: 60_000,
        manifestLoadPolicy: {
          default: {
            ...Hls.DefaultConfig.manifestLoadPolicy.default,
            maxTimeToFirstByteMs: 60_000,
            maxLoadTimeMs: 90_000,
            timeoutRetry: null,
            errorRetry: null,
          },
        },
        startFragPrefetch: true,
        maxBufferLength: 20,
        backBufferLength: 10,
      });
      hlsRef.current = hls;
      hls.loadSource(url);
      hls.attachMedia(video);

      hls.on(Hls.Events.FRAG_LOADED, (_ev, data) => {
        const metric = extractDiskReadMetric(data);
        if (metric) recordDiskRead(metric);
        if (cancelled) return;
        // Only arm the decoder-stall watchdog AFTER a segment actually finished downloading
        // (never abort a slow 4K H.265 server transcode while it is still rendering!)
        if (video.readyState < 2 && watchdogTimer === null) {
          watchdogTimer = window.setTimeout(() => {
            watchdogTimer = null;
            if (cancelled || video.readyState >= 2) return;
            alignToBufferedRange();
            if (video.readyState >= 2) {
              setVideoReady(true);
              tryPlay();
              return;
            }
            if (!usedCompat) {
              usedCompat = true;
              attachHls(`${hlsUrl}&compatibility=1`);
            } else {
              fallbackToDirectStream();
            }
          }, 4500);
        }
      });

      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        if (cancelled) return;
        alignToBufferedRange();
        if (video.readyState >= 2) {
          setVideoReady(true);
          clearWatchdog();
          tryPlay();
        }
      });

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (cancelled) return;
        tryPlay();
      });

      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (!data.fatal || cancelled) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !usedCompat) {
          usedCompat = true;
          attachHls(`${hlsUrl}&compatibility=1`);
          return;
        }
        fallbackToDirectStream();
      });
    };

    const onReady = () => {
      if (cancelled) return;
      clearWatchdog();
      setVideoReady(true);
      tryPlay();
    };

    video.addEventListener("loadeddata", onReady);
    video.addEventListener("canplay", onReady);

    if (Hls.isSupported()) {
      attachHls(hlsUrl);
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
      fallbackToDirectStream();
    }

    return () => {
      cancelled = true;
      clearWatchdog();
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("canplay", onReady);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      video.pause();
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

  // Real-time motion detection on the playing video (96x54 luminance diff, ignoring top/bottom OSD timestamps).
  // Keeps playing while motion is detected and advances once 2.0s pass without motion (after 3.5s pre-roll).
  useEffect(() => {
    if (currentResolved.status !== "video" || !videoReady || !playing) return;

    const SAMPLE_W = 96;
    const SAMPLE_H = 54;
    const ROW_START = Math.floor(SAMPLE_H * 0.14); // Skip top 14% (camera OSD clock/label)
    const ROW_END = Math.floor(SAMPLE_H * 0.92);   // Skip bottom 8% (watermarks/logos)
    const PIXEL_DIFF_THRESHOLD = 22;               // Ignore compression/IR noise
    const MOTION_RATIO_THRESHOLD = 0.006;          // >= 0.6% changed pixels = motion
    const MIN_PREROLL_SEC = 3.5;                   // Always play the 3s pre-roll + event start
    const STILL_STOP_SEC = 2.0;                    // Advance after 2.0s without motion

    if (!motionCanvasRef.current) {
      const c = document.createElement("canvas");
      c.width = SAMPLE_W;
      c.height = SAMPLE_H;
      motionCanvasRef.current = c;
    }
    const ctx = motionCanvasRef.current.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const timer = window.setInterval(() => {
      const video = videoRef.current;
      if (!video || video.paused || video.ended || video.readyState < 2) return;
      if (stationAdvancedRef.current) return;

      const curTime = video.currentTime;
      const elapsed = Math.max(0, curTime - currentResolved.seekOffsetSec);
      if (lastMotionTimeRef.current === null) {
        lastMotionTimeRef.current = curTime;
      }

      try {
        ctx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
        const activeRows = ROW_END - ROW_START;
        const rgba = ctx.getImageData(0, ROW_START, SAMPLE_W, activeRows).data;
        const pixelCount = SAMPLE_W * activeRows;
        const luma = new Uint8Array(pixelCount);
        const colCounts = new Int32Array(SAMPLE_W);
        const rowCounts = new Int32Array(activeRows);
        let changed = 0;
        const prev = prevFrameLumaRef.current;

        for (let r = 0; r < activeRows; r++) {
          const rowOff = r * SAMPLE_W;
          for (let c = 0; c < SAMPLE_W; c++) {
            const idx = rowOff + c;
            const base = idx * 4;
            const y = (rgba[base] * 77 + rgba[base + 1] * 150 + rgba[base + 2] * 29) >> 8;
            luma[idx] = y;
            if (prev && Math.abs(y - prev[idx]) > PIXEL_DIFF_THRESHOLD) {
              changed += 1;
              colCounts[c] += 1;
              rowCounts[r] += 1;
            }
          }
        }

        prevFrameLumaRef.current = luma;

        if (!prev) return;

        // Keep contained video rect up to date for accurate red box placement
        const bounds = stageHostRef.current?.getBoundingClientRect();
        if (bounds && video.videoWidth > 0 && video.videoHeight > 0) {
          setStageRect((prevRect) =>
            prevRect.width === bounds.width &&
            prevRect.height === bounds.height &&
            prevRect.videoWidth === video.videoWidth &&
            prevRect.videoHeight === video.videoHeight
              ? prevRect
              : {
                  width: bounds.width,
                  height: bounds.height,
                  videoWidth: video.videoWidth,
                  videoHeight: video.videoHeight,
                }
          );
        }

        const hasMotion = changed / pixelCount >= MOTION_RATIO_THRESHOLD;
        let nextBox: [number, number, number, number] | null = null;
        if (hasMotion) {
          const noiseCutoff = Math.max(1, Math.floor(changed * 0.02));
          let minX = 0;
          while (minX < SAMPLE_W && colCounts[minX] < noiseCutoff) minX++;
          let maxX = SAMPLE_W - 1;
          while (maxX >= 0 && colCounts[maxX] < noiseCutoff) maxX--;
          let minY = 0;
          while (minY < activeRows && rowCounts[minY] < noiseCutoff) minY++;
          let maxY = activeRows - 1;
          while (maxY >= 0 && rowCounts[maxY] < noiseCutoff) maxY--;

          if (maxX >= minX && maxY >= minY) {
            const spanW = maxX - minX + 1;
            const spanH = maxY - minY + 1;
            // Skip scene-wide diffuse changes (>=75% width or height)
            if (spanW < SAMPLE_W * 0.75 && spanH < SAMPLE_H * 0.75) {
              const padX = Math.max(2, Math.round(spanW * 0.08));
              const padY = Math.max(2, Math.round(spanH * 0.08));
              let left = Math.max(0, (minX - padX) / SAMPLE_W);
              let right = Math.min(1, (maxX + 1 + padX) / SAMPLE_W);
              let top = Math.max(0, (ROW_START + minY - padY) / SAMPLE_H);
              let bottom = Math.min(1, (ROW_START + maxY + 1 + padY) / SAMPLE_H);

              // Enforce minimum box size (10% width & 10% height)
              const MIN_SIZE = 0.1;
              if (right - left < MIN_SIZE) {
                const cx = (left + right) / 2;
                left = Math.max(0, Math.min(1 - MIN_SIZE, cx - MIN_SIZE / 2));
                right = left + MIN_SIZE;
              }
              if (bottom - top < MIN_SIZE) {
                const cy = (top + bottom) / 2;
                top = Math.max(0, Math.min(1 - MIN_SIZE, cy - MIN_SIZE / 2));
                bottom = top + MIN_SIZE;
              }
              nextBox = [left, top, right - left, bottom - top];
            }
          }
        }
        setLiveMotionBox(nextBox);

        if (elapsed < MIN_PREROLL_SEC) {
          if (hasMotion) lastMotionTimeRef.current = curTime;
          setMotionState("preroll");
          setStillSeconds(0);
          return;
        }

        if (hasMotion) {
          lastMotionTimeRef.current = curTime;
          setMotionState("moving");
          setStillSeconds(0);
        } else {
          const stillFor = Math.max(0, curTime - lastMotionTimeRef.current);
          setMotionState("still");
          setStillSeconds(stillFor);

          if (stillFor >= STILL_STOP_SEC && autoAdvanceRef.current && playingRef.current) {
            stationAdvancedRef.current = true;
            setStationProgress(1);
            if (activeIndex + 1 < stations.length) {
              goNext();
            } else {
              video.pause();
              setPlaying(false);
            }
          }
        }
      } catch {
        // Ignore transient drawImage errors if frame is not yet decoded
      }
    }, 250);

    return () => window.clearInterval(timer);
  }, [activeIndex, currentResolved.seekOffsetSec, currentResolved.status, goNext, playing, stations.length, videoReady]);

  const handleVideoTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || currentResolved.status !== "video") return;
    const elapsed = Math.max(0, video.currentTime - currentResolved.seekOffsetSec);
    const maxCap = Math.max(6, currentResolved.segmentDurationSec);
    const stillFor =
      lastMotionTimeRef.current !== null && elapsed >= 3.5
        ? Math.max(0, video.currentTime - lastMotionTimeRef.current)
        : 0;
    // Smooth progress bar: grows steadily during motion, completes during the 2s stillness countdown
    const motionFrac = Math.min(0.85, elapsed / Math.max(12, elapsed + 3));
    const stillFrac = stillFor > 0 ? Math.min(1, 0.75 + (stillFor / 2.0) * 0.25) : motionFrac;
    setStationProgress(Math.max(motionFrac, stillFrac));

    if (elapsed >= maxCap && !stationAdvancedRef.current && autoAdvance && playing) {
      stationAdvancedRef.current = true;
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
      data-episode-player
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
        <div ref={stageHostRef} className="relative aspect-video w-full bg-black overflow-hidden select-none">
          {currentResolved.status === "video" ? (
            <>
              <video
                key={`${currentEvent.id}:${currentResolved.clipId ?? ""}`}
                ref={videoRef}
                className="h-full w-full object-contain bg-black"
                playsInline
                muted={muted}
                poster={currentEvent.imageUrl || undefined}
                onCanPlay={() => setVideoReady(true)}
                onPlaying={() => setVideoReady(true)}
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
              {videoReady && liveMotionBox && (() => {
                const rect = containedVideoRect(
                  stageRect.width,
                  stageRect.height,
                  stageRect.videoWidth,
                  stageRect.videoHeight
                );
                if (!rect) return null;
                return (
                  <div
                    className="pointer-events-none absolute z-10 overflow-hidden"
                    style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
                    aria-label="Live-Bewegungsmarkierung"
                  >
                    <div
                      className="absolute rounded-sm border-2 border-red-500 bg-red-500/10 shadow-[0_0_12px_rgba(239,68,68,0.45)] transition-all duration-200 ease-out"
                      style={{
                        left: `${liveMotionBox[0] * 100}%`,
                        top: `${liveMotionBox[1] * 100}%`,
                        width: `${liveMotionBox[2] * 100}%`,
                        height: `${liveMotionBox[3] * 100}%`,
                      }}
                    />
                  </div>
                );
              })()}
              {!videoReady && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35">
                  <div className="inline-flex items-center gap-2 rounded-full bg-black/75 border border-white/15 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-sm">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                    <span>Clip wird geladen…</span>
                    {diskReadMetric && (
                      <span
                        className={`inline-flex items-center gap-1 border-l border-white/15 pl-2 font-mono text-[10px] tabular-nums ${diskReadSpeedTone(diskReadMetric.mbPerSec)}`}
                      >
                        <HardDrive className="h-3 w-3 opacity-80" />
                        {formatDiskReadSpeed(diskReadMetric.mbPerSec)}
                      </span>
                    )}
                  </div>
                </div>
              )}
              {videoReady && diskReadMetric && (
                <div
                  className={`pointer-events-none absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-md bg-black/65 border border-white/10 px-2 py-0.5 font-mono text-[10px] tabular-nums backdrop-blur-sm opacity-85 ${diskReadSpeedTone(diskReadMetric.mbPerSec)}`}
                  title={`Festplatten-Lesegeschwindigkeit: ${formatDiskReadSpeed(diskReadMetric.mbPerSec)}`}
                >
                  <HardDrive className="h-3 w-3 opacity-80" />
                  {formatDiskReadSpeed(diskReadMetric.mbPerSec)}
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

            <div className="flex items-center gap-2">
              {currentResolved.status === "video" && videoReady && playing && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[10px] font-semibold backdrop-blur-sm ${
                    motionState === "moving"
                      ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
                      : motionState === "still"
                      ? "border-amber-400/40 bg-amber-500/15 text-amber-200"
                      : "border-white/15 bg-black/55 text-slate-300"
                  }`}
                  title="Wechselt automatisch zur nächsten Station, sobald 2 Sekunden lang keine Bewegung mehr erkannt wird"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      motionState === "moving"
                        ? "bg-emerald-400 animate-pulse"
                        : motionState === "still"
                        ? "bg-amber-400"
                        : "bg-slate-400"
                    }`}
                  />
                  {motionState === "moving"
                    ? "Bewegung"
                    : motionState === "still"
                    ? `Ruhig ${Math.min(2, stillSeconds).toFixed(1).replace(".", ",")}s / 2s`
                    : "Vorlauf"}
                </span>
              )}

              <button
                type="button"
                onClick={() => setAutoAdvance((a) => !a)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                  autoAdvance
                    ? "border-amber-400/50 bg-amber-500/20 text-amber-200"
                    : "border-white/15 bg-black/60 text-slate-400 hover:text-white"
                }`}
                title="Automatisch zur nächsten Kamera der Episode wechseln, sobald 2s keine Bewegung mehr erkannt wird"
              >
                Auto-Weiter: {autoAdvance ? "An" : "Aus"}
              </button>
            </div>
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
                <div className="flex items-center justify-between gap-1 px-2 py-1">
                  <div className="truncate text-[11px] font-semibold text-white">
                    {st.cameraName}
                  </div>
                  {preloadedIds[st.id] && !isActive && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
                      title="Vorgeladen – startet sofort"
                    />
                  )}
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
