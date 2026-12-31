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
  const [resolvedMap, setResolvedMap] = useState<Record<string, ResolvedStation>>({});
  const [preloadedIds, setPreloadedIds] = useState<Record<string, boolean>>({});
  const [diskReadMetric, setDiskReadMetric] = useState<DiskReadMetric | null>(null);
  const [diskReadVisible, setDiskReadVisible] = useState(false);
  const diskReadTimerRef = useRef<number | null>(null);

  const recordDiskRead = useCallback((metric: DiskReadMetric) => {
    setDiskReadMetric(metric);
    setDiskReadVisible(true);
    if (diskReadTimerRef.current !== null) {
      window.clearTimeout(diskReadTimerRef.current);
    }
    diskReadTimerRef.current = window.setTimeout(() => {
      setDiskReadVisible(false);
      diskReadTimerRef.current = null;
    }, 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (diskReadTimerRef.current !== null) {
        window.clearTimeout(diskReadTimerRef.current);
      }
    };
  }, []);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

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
        <div className="relative aspect-video w-full bg-black overflow-hidden select-none">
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
              {videoReady && diskReadMetric && diskReadVisible && (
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
