"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BufferedRecordingVideo } from "./BufferedRecordingVideo";
import { MotionEventOverlay } from "./MotionEventOverlay";
import { PlaybackScrubber } from "./PlaybackScrubber";
import { useScrubThumbnail } from "./useScrubThumbnail";
import {
  Calendar,
  Film,
  Play,
  Pause,
  Download,
  Share2,
  Scissors,
  Zap,
  Trash2,
  RefreshCw,
  Maximize2,
  Minimize2,
  Gauge,
  Volume2,
  VolumeX,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  RotateCw,
  Radio,
  HardDrive,
  X,
} from "lucide-react";
import {
  diskReadSpeedTone,
  formatDiskReadSpeed,
  type DiskReadMetric,
} from "@/lib/diskReadMetric";
import { formatSeconds, formatGermanDateLong } from "@/components/playback/playbackUtils";
import type { CameraSimple, RecordingClip, MotionEvent } from "@/components/playback/playbackTypes";
import type { PlaybackState } from "./usePlaybackPage";
import { recordingPlaybackMoment, recordingStart } from "./playbackTiming";

const recordingClockFormatter = new Intl.DateTimeFormat("de-DE", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const recordingDateFormatter = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

/**
 * Synchronisierte Zusatz-Kachel für Kamera 2–4 im Multi-View (0% Server-CPU durch natives HTTP 206 Byte-Range Streaming).
 */
function SecondaryCameraTile({
  camera,
  slotNumber,
  clips,
  selectedDate,
  masterDaySec,
  isPlaying,
  playbackRate,
  isScrubbing,
  onFocusSingle,
  onRemove,
  onMakePrimary,
  motionEvents,
  showMotionMarkers,
}: {
  camera: CameraSimple;
  slotNumber: number;
  clips: RecordingClip[];
  selectedDate: string;
  masterDaySec: number;
  isPlaying: boolean;
  playbackRate: number;
  isScrubbing: boolean;
  onFocusSingle: () => void;
  onRemove: () => void;
  onMakePrimary: (clip: RecordingClip, offsetSec: number) => void;
  motionEvents: MotionEvent[];
  showMotionMarkers: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [failedUrl, setFailedUrl] = useState("");
  const [waiting, setWaiting] = useState(true);
  const segSec = (camera.recordSegmentMinutes || 15) * 60;

  // Find the clip of this camera covering masterDaySec
  const matched = useMemo(() => {
    const camClips = clips.filter(
      (c) => c.cameraId === camera.id && (!selectedDate || c.dateStr === selectedDate)
    );
    for (const clip of camClips) {
      const startSec = recordingStart(clip);
      const isBogus =
        typeof clip.durationSeconds === "number" &&
        clip.durationSeconds > 0 &&
        clip.durationSeconds < 10 &&
        (clip.sizeBytes || 0) > 2_000_000;
      const dur =
        typeof clip.durationSeconds === "number" && clip.durationSeconds > 0 && !isBogus
          ? clip.durationSeconds
          : segSec;
      if (masterDaySec >= startSec && masterDaySec < startSec + dur) {
        return {
          clip,
          duration: dur,
          offsetSec: Math.max(0, masterDaySec - startSec),
        };
      }
    }
    return null;
  }, [clips, camera.id, selectedDate, masterDaySec, segSec]);

  const streamUrl = matched
    ? matched.clip.streamUrl ||
      `/api/nvr/recordings/stream?clipId=${encodeURIComponent(matched.clip.id)}`
    : "";

  // Sync play/pause, playbackRate, and currentTime with masterDaySec
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !matched) return;
    if (video.playbackRate !== playbackRate) {
      video.playbackRate = playbackRate;
    }
    const targetOffset = matched.offsetSec;
    const drift = Math.abs((video.currentTime || 0) - targetOffset);
    const maxAllowedDrift = isPlaying && !isScrubbing ? 0.35 : 0.04;
    if (video.readyState >= 1 && !video.seeking && drift > maxAllowedDrift) {
      try {
        video.currentTime =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.min(targetOffset, Math.max(0, video.duration - 0.05))
            : targetOffset;
      } catch {}
    }
    if (isPlaying && !isScrubbing && !video.ended && !video.error) {
      if (video.paused) void video.play().catch(error => {
        if (error.name !== "AbortError" && videoRef.current === video) setFailedUrl(streamUrl);
      });
    } else {
      if (!video.paused) video.pause();
    }
  }, [matched, isPlaying, playbackRate, isScrubbing, streamUrl]);

  return (
    <div
      className="group/tile relative aspect-video w-full overflow-hidden rounded-xl border border-slate-800/90 bg-black flex items-center justify-center select-none"
      onDoubleClick={onFocusSingle}
    >
      {matched ? (
        <video
          ref={videoRef}
          src={streamUrl}
          key={streamUrl}
          onLoadStart={() => {setWaiting(true); setFailedUrl("");}}
          onWaiting={() => setWaiting(true)}
          onCanPlay={() => setWaiting(false)}
          onError={() => setFailedUrl(streamUrl)}
          muted
          playsInline
          preload="auto"
          className="w-full h-full object-contain cursor-pointer"
          onClick={() => onMakePrimary(matched.clip, matched.offsetSec)}
          onLoadedMetadata={(e) => {
            e.currentTarget.playbackRate = playbackRate;
            try {
              e.currentTarget.currentTime = matched.offsetSec;
            } catch {}
            if (isPlaying && !isScrubbing) {
              void e.currentTarget.play().catch(() => undefined);
            }
          }}
        />
      ) : (
        <div className="flex flex-col items-center justify-center text-center p-4 text-slate-500">
          <Film className="h-5 w-5 mb-1 opacity-50" />
          <span className="text-xs font-medium text-slate-400">{camera.name}</span>
          <span className="text-[11px] text-slate-500">Keine Aufnahme zu dieser Uhrzeit</span>
        </div>
      )}

      {matched && failedUrl === streamUrl ? (
        <button type="button" className="absolute z-20 rounded-lg bg-slate-900 p-3 text-xs text-amber-200" onClick={() => {setFailedUrl(""); videoRef.current?.load();}}>Stream nicht verfügbar · Erneut laden</button>
      ) : matched && waiting ? <span className="pointer-events-none absolute rounded-lg bg-black/75 px-3 py-2 text-xs text-sky-200">Synchronisiere …</span> : null}
      {/* Top-Left Camera Badge */}
      {matched && <MotionEventOverlay videoRef={videoRef} clip={matched.clip} events={motionEvents} duration={matched.duration} enabled={showMotionMarkers} />}
      <div className="pointer-events-none absolute top-2 left-2 z-10 flex items-center gap-1.5 rounded-lg bg-black/70 px-2 py-1 text-xs font-semibold text-white backdrop-blur-sm border border-white/10">
        <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-sky-500/30 text-[10px] font-mono font-bold text-sky-300">
          {slotNumber}
        </span>
        <span className="truncate max-w-[160px]">{camera.name}</span>
      </div>

      {/* Top-Right Tile Controls (Focus 1x1 / Remove) */}
      <div className="absolute top-2 right-2 z-20 flex items-center gap-1 opacity-0 group-hover/tile:opacity-100 transition-opacity">
        <button
          type="button"
          onClick={onFocusSingle}
          className="rounded-md bg-black/75 border border-white/15 px-2 py-1 text-[10px] font-semibold text-white hover:bg-amber-500 hover:text-slate-950 transition"
          title="Nur diese Kamera groß anzeigen (Doppelklick)"
        >
          1x1
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="rounded-md bg-black/75 border border-white/15 p-1 text-slate-300 hover:bg-rose-500 hover:text-white transition"
          title="Kamera aus Multi-Ansicht schließen"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export function ClipPlayer({ pb }: { pb: PlaybackState }) {
  const startupAttemptedRef = useRef(false);
  const startupClipRef = useRef<string | undefined>(undefined);
  const [bufferedRanges, setBufferedRanges] = useState<Array<{ start: number; end: number }>>([]);
  const [hasVideoFrame, setHasVideoFrame] = useState(false);
  const [clipHover, setClipHover] = useState<{ sec: number; ratio: number } | null>(null);
  const [trimOpen, setTrimOpen] = useState(false);
  const [showMotionMarkers, setShowMotionMarkers] = useState(true);
  const [trimRange, setTrimRange] = useState<{ start: number; end: number }>({ start: 0, end: 30 });

  const updateBufferedRanges = (video: HTMLVideoElement) => {
    setBufferedRanges(
      Array.from({ length: video.buffered.length }, (_, index) => ({
        start: video.buffered.start(index),
        end: video.buffered.end(index),
      }))
    );
  };

  if (startupClipRef.current !== pb.activeClip?.id) {
    startupClipRef.current = pb.activeClip?.id;
    startupAttemptedRef.current = false;
  }

  const {
    cameras,
    clips,
    sharingClip,
    handleShareClip,
    activeClip,
    isPlaying,
    setIsPlaying,
    isMuted,
    setIsMuted,
    playbackRate,
    smartSpeed,
    toggleSmartSpeed,
    activeClipMotionEvents,
    playerFullscreen,
    autoPlayNext,
    videoDuration,
    setVideoDuration,
    videoCurrentTime,
    setVideoCurrentTime,
    setLiveTranscode,
    playerPreparing,
    setPlayerPreparing,
    playerError,
    setPlayerError,
    playerNeedsStart,
    setPlayerNeedsStart,
    playbackAttempt,
    setPlaybackAttempt,
    seekFeedback,
    pendingSeekRef,
    videoRef,
    playerContainerRef,
    handleDeleteClip,
    seekToOffset,
    setSpeed,
    activePlaybackUrl,
    playbackOffset,
    playNextClip,
    jumpToLatest,
    toggleFullscreen,
    selectedCamera,
    selectedCameraId,
    selectedCameraIds,
    toggleCameraSelection,
    selectSingleCamera,
    openClipWithOffset,
    selectedDate,
    loadingClips,
    setMobileCalendarOpen,
    seekRelative,
    togglePlay,
  } = pb;

  const [diskReadMetric, setDiskReadMetric] = useState<DiskReadMetric | null>(null);
  const [diskReadVisible, setDiskReadVisible] = useState(false);
  const diskReadTimerRef = useRef<number | null>(null);

  const handleDiskReadMetric = (metric: DiskReadMetric) => {
    setDiskReadMetric(metric);
    setDiskReadVisible(true);
    if (diskReadTimerRef.current !== null) {
      window.clearTimeout(diskReadTimerRef.current);
    }
    diskReadTimerRef.current = window.setTimeout(() => {
      setDiskReadVisible(false);
      diskReadTimerRef.current = null;
    }, 3000);
  };

  useEffect(() => {
    return () => {
      if (diskReadTimerRef.current !== null) {
        window.clearTimeout(diskReadTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setBufferedRanges([]);
    setHasVideoFrame(false);
    setClipHover(null);
    setTrimOpen(false);
  }, [pb.activeClip?.id]);

  const clipHoverThumb = useScrubThumbnail(
    activeClip?.id,
    clipHover ? clipHover.sec : undefined
  );

  const activeIds = useMemo(
    () =>
      selectedCameraIds.length > 0
        ? selectedCameraIds
        : selectedCameraId
        ? [selectedCameraId]
        : [],
    [selectedCameraIds, selectedCameraId]
  );
  const isMultiView = activeIds.length > 1;
  const secondaryCameras = useMemo(
    () =>
      activeIds
        .slice(1, 4)
        .map((id) => cameras.find((c) => c.id === id))
        .filter((c): c is CameraSimple => Boolean(c)),
    [activeIds, cameras]
  );

  const camSegmentSec = (selectedCamera?.recordSegmentMinutes || 15) * 60;
  const currentPlaybackSec = (playbackOffset || 0) + (videoCurrentTime || 0);
  const measuredVideoDuration =
    videoDuration > 0 && Number.isFinite(videoDuration) ? (playbackOffset || 0) + videoDuration : 0;
  const rawMetaDur =
    typeof activeClip?.durationSeconds === "number" && activeClip.durationSeconds > 0
      ? activeClip.durationSeconds
      : 0;
  const isBogusMetaDur =
    rawMetaDur > 0 && rawMetaDur < 10 && (activeClip?.sizeBytes || 0) > 2_000_000;
  const reliableMetaDur = isBogusMetaDur ? 0 : rawMetaDur;
  const clipDur =
    reliableMetaDur > 0
      ? reliableMetaDur
      : measuredVideoDuration > 0
      ? measuredVideoDuration
      : camSegmentSec;

  const effectiveDuration = Math.max(1, clipDur, currentPlaybackSec);
  const effectiveCurrentTime = Math.min(effectiveDuration, currentPlaybackSec);

  const isInsideMotionWindow = useMemo(() => {
    if (!smartSpeed || !activeClipMotionEvents.length) return false;
    return activeClipMotionEvents.some(
      (ev) => effectiveCurrentTime >= ev.offsetSec - 5 && effectiveCurrentTime <= ev.offsetSec + 12
    );
  }, [smartSpeed, activeClipMotionEvents, effectiveCurrentTime]);

  const effectivePlaybackRate = smartSpeed
    ? isInsideMotionWindow
      ? 1
      : 4
    : playbackRate;

  // Auto-stop at trimEnd when user previews a trimmed selection
  const trimPreviewActiveRef = useRef(false);
  useEffect(() => {
    if (trimPreviewActiveRef.current && effectiveCurrentTime >= trimRange.end) {
      trimPreviewActiveRef.current = false;
      pb.playbackIntentRef.current = false;
      videoRef.current?.pause();
      setIsPlaying(false);
    }
  }, [effectiveCurrentTime, trimRange.end, pb.playbackIntentRef, videoRef, setIsPlaying]);
  const recordingMoment = activeClip
    ? recordingPlaybackMoment(activeClip, effectiveCurrentTime)
    : null;

  const masterDaySec = activeClip
    ? recordingStart(activeClip) + effectiveCurrentTime
    : pb.timelineStartMin * 60;

  return (
    <div
      className={
        playerFullscreen
          ? "fixed inset-0 z-50 flex items-center justify-center bg-black overflow-hidden p-0"
          : "w-full rounded-2xl border border-slate-800/90 bg-slate-950 shadow-2xl overflow-hidden"
      }
    >
      <div
        ref={playerContainerRef}
        className={`group relative flex flex-col overflow-hidden bg-slate-950 w-full ${
          playerFullscreen ? "h-full max-w-none rounded-none border-none" : ""
        }`}
      >
        {isMultiView && <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 py-2 text-xs">
          <span className="rounded-md bg-sky-400/15 px-2 py-1 font-semibold text-sky-200">Synchron · {activeIds.length} Kameras</span>
          <span className="text-amber-300">Zeitgeber: {activeClip?.cameraName || "–"}</span>
          <span className="hidden text-slate-400 md:inline">Bild anklicken, um den Zeitgeber zu wechseln</span>
          <button type="button" className="ml-auto rounded-lg border border-slate-700 px-3 py-2 text-white hover:bg-slate-800" onClick={() => selectSingleCamera(selectedCameraId)}>Einzelbild</button>
        </div>}
        {/* Video Viewport: Single Cinema View (1x1) or Synchronized Multi-Camera Grid (up to 2x2) */}
        <div
          className={
            isMultiView
              ? `grid min-h-0 overflow-y-auto sm:grid-cols-2 gap-1.5 bg-slate-950 p-1.5 ${activeIds.length > 2 ? "grid-cols-2" : "grid-cols-1"} ${
                  playerFullscreen ? "flex-1 items-center" : ""
                }`
              : `relative bg-black flex items-center justify-center overflow-hidden ${
                  playerFullscreen
                    ? "flex-1 h-full w-full"
                    : "aspect-video w-full max-h-[64vh] shrink-0"
                }`
          }
        >
          {/* Primary Camera Tile (Tile 1) */}
          <div
            className={
              isMultiView
                ? "group/tile relative aspect-video w-full overflow-hidden rounded-xl border border-amber-500/50 bg-black flex items-center justify-center"
                : "relative w-full h-full flex items-center justify-center"
            }
          >
            {activeClip ? (
              <>
                <BufferedRecordingVideo
                  mediaRef={videoRef}
                  source={activePlaybackUrl}
                  fallbackSource={activeClip.streamUrl}
                  nextSource={pb.nextPlaybackUrl}
                  attempt={playbackAttempt}
                  startPosition={pendingSeekRef.current ?? videoCurrentTime ?? 0}
                  rate={effectivePlaybackRate}
                  playRequested={pb.playbackIntentRef.current}
                  scrubbing={pb.isScrubbing}
                  onRecoveryStart={(position) => {
                    setPlayerError("");
                    setPlayerNeedsStart(false);
                    setPlayerPreparing(true);
                    setVideoCurrentTime(position);
                  }}
                  onStreamError={(message) => {
                    setPlayerPreparing(false);
                    setPlayerError(message);
                  }}
                  onDiskReadMetric={handleDiskReadMetric}
                  autoPlay={pb.playbackIntentRef.current}
                  playsInline
                  muted={isMuted}
                  className={`w-full h-full object-contain ${
                    playerFullscreen || isMultiView ? "" : "max-h-[64vh]"
                  }`}
                  onPlay={() => {
                    if (!pb.playbackIntentRef.current) {
                      videoRef.current?.pause();
                      return;
                    }
                    setIsPlaying(true);
                    setPlayerNeedsStart(false);
                  }}
                  onPause={() => setIsPlaying(false)}
                  onLoadStart={() => {
                    startupAttemptedRef.current = false;
                    setPlayerPreparing(true);
                  }}
                  onPlaying={() => {
                    setHasVideoFrame(true);
                    setPlayerPreparing(false);
                    setPlayerNeedsStart(false);
                    setPlayerError("");
                  }}
                  onWaiting={() => setPlayerPreparing(true)}
                  onLoadedData={() => {
                    setHasVideoFrame(true);
                    setPlayerPreparing(false);
                  }}
                  onSeeked={() => {
                    setPlayerPreparing(false);
                  }}
                  onProgress={(event) => updateBufferedRanges(event.currentTarget)}
                  onCanPlay={(event) => {
                    if (pendingSeekRef.current !== null) return;
                    setPlayerPreparing(false);
                    setPlayerError("");
                    updateBufferedRanges(event.currentTarget);
                    const dur = event.currentTarget.duration || 0;
                    if (Number.isFinite(dur) && dur > 0) {
                      setVideoDuration(dur);
                    }
                    if (
                      !pb.playbackIntentRef.current ||
                      startupAttemptedRef.current ||
                      !event.currentTarget.paused
                    )
                      return;
                    startupAttemptedRef.current = true;
                    const video = event.currentTarget;
                    void video
                      .play()
                      .then(() => setPlayerNeedsStart(false))
                      .catch((error: unknown) => {
                        if (error instanceof DOMException && error.name === "AbortError") return;
                        if (videoRef.current !== video || video.error || video.ended) return;
                        if (!isMuted) {
                          video.muted = true;
                          setIsMuted(true);
                          void video
                            .play()
                            .then(() => setPlayerNeedsStart(false))
                            .catch(() => setPlayerNeedsStart(true));
                        } else {
                          setPlayerNeedsStart(true);
                        }
                      });
                  }}
                  onLoadedMetadata={(e) => {
                    e.currentTarget.playbackRate = effectivePlaybackRate;
                    if (pendingSeekRef.current !== null) {
                      const target = pendingSeekRef.current;
                      pendingSeekRef.current = null;
                      if (
                        Number.isFinite(e.currentTarget.duration) &&
                        e.currentTarget.duration > 0
                      ) {
                        e.currentTarget.currentTime = Math.min(
                          target,
                          Math.max(0, e.currentTarget.duration - 0.05)
                        );
                      } else {
                        e.currentTarget.currentTime = target;
                      }
                    }
                    setPlayerError("");
                    updateBufferedRanges(e.currentTarget);
                    const dur = e.currentTarget.duration || 0;
                    if (Number.isFinite(dur) && dur > 0) {
                      setVideoDuration(dur);
                    }
                  }}
                  onDurationChange={(e) => {
                    const dur = e.currentTarget.duration || 0;
                    if (Number.isFinite(dur) && dur > 0) {
                      setVideoDuration(dur);
                    }
                  }}
                  onTimeUpdate={(e) => {
                    if (!pb.scrubbingRef.current && pendingSeekRef.current === null) {
                      setVideoCurrentTime(e.currentTarget.currentTime || 0);
                    }
                    updateBufferedRanges(e.currentTarget);
                    const dur = e.currentTarget.duration || 0;
                    if (Number.isFinite(dur) && dur > 0 && dur !== videoDuration) {
                      setVideoDuration(dur);
                    }
                  }}
                  onEnded={() => {
                    if (autoPlayNext && !pb.scrubbingRef.current) playNextClip();
                  }}
                />

                {/* Top-Left Camera & Status Badge */}
                <MotionEventOverlay videoRef={videoRef} clip={activeClip} events={pb.motionEvents} duration={effectiveDuration} playbackOffset={playbackOffset || 0} enabled={showMotionMarkers} ready={hasVideoFrame && !playerPreparing && !playerError} />
                <div className="pointer-events-none absolute top-2.5 left-2.5 z-[15] flex items-center gap-2 rounded-lg bg-black/65 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-sm border border-white/10">
                  {isMultiView ? (
                    <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-[10px] font-mono font-bold text-slate-950">
                      1
                    </span>
                  ) : (
                    <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]" />
                  )}
                  <span>{activeClip.cameraName}</span>
                  {smartSpeed ? (
                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        isInsideMotionWindow
                          ? "bg-emerald-500 text-slate-950"
                          : "bg-cyan-400 text-slate-950"
                      }`}
                    >
                      <Zap className="h-2.5 w-2.5 fill-current" />
                      {isInsideMotionWindow ? "Bewegung · 1×" : "Leerlauf · 4×"}
                    </span>
                  ) : (
                    playbackRate !== 1 && (
                      <span className="rounded bg-amber-500 px-1.5 py-0.2 font-mono text-[11px] font-bold text-slate-950">
                        {playbackRate}x
                      </span>
                    )
                  )}
                  {playerPreparing && !playerError && !playerNeedsStart && (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-400 ml-1" />
                  )}
                  {diskReadMetric && (playerPreparing || diskReadVisible) && !playerError && (
                    <span
                      className={`inline-flex items-center gap-1 border-l border-white/15 pl-2 font-mono text-[10px] font-medium tabular-nums opacity-85 ${diskReadSpeedTone(diskReadMetric.mbPerSec)}`}
                      title={`Festplatten-Lesegeschwindigkeit: ${formatDiskReadSpeed(diskReadMetric.mbPerSec)} (${(diskReadMetric.bytes / (1024 * 1024)).toFixed(1)} MB in ${diskReadMetric.ms} ms)`}
                    >
                      <HardDrive className="h-3 w-3 opacity-80" />
                      {formatDiskReadSpeed(diskReadMetric.mbPerSec)}
                    </span>
                  )}
                </div>

                {/* Top-Right Live Recording Clock Overlay */}
                {recordingMoment && (
                  <time
                    dateTime={recordingMoment.toISOString()}
                    aria-label="Aktuelle Aufnahmezeit"
                    className="pointer-events-none absolute top-2.5 right-2.5 z-[15] rounded-lg bg-black/65 px-2.5 py-1 text-right font-mono text-white tabular-nums backdrop-blur-sm border border-white/10"
                  >
                    <span className="block text-sm font-bold sm:text-base tracking-tight">
                      {recordingClockFormatter.format(recordingMoment)} Uhr
                    </span>
                    <span className="block text-[10px] text-slate-300">
                      {recordingDateFormatter.format(recordingMoment)}
                    </span>
                  </time>
                )}

                {isMultiView && (
                  <div className="absolute bottom-2 right-2 z-20 flex items-center gap-1 opacity-0 group-hover/tile:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={() => selectSingleCamera(activeClip.cameraId)}
                      className="rounded-md bg-black/75 border border-white/15 px-2 py-1 text-[10px] font-semibold text-white hover:bg-amber-500 hover:text-slate-950 transition"
                      title="Nur diese Kamera groß anzeigen"
                    >
                      1x1
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleCameraSelection(activeClip.cameraId)}
                      className="rounded-md bg-black/75 border border-white/15 p-1 text-slate-300 hover:bg-rose-500 hover:text-white transition"
                      title="Kamera aus Multi-Ansicht schließen"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {/* Click to Play/Pause & Double-Click for Fullscreen/1x1 */}
                <div
                  className="absolute inset-0 z-10 select-none cursor-pointer"
                  onClick={togglePlay}
                  onDoubleClick={() =>
                    isMultiView ? selectSingleCamera(activeClip.cameraId) : toggleFullscreen()
                  }
                  aria-label="Klick zum Abspielen oder Pausieren, Doppelklick für Fokus/Vollbild"
                />

                {/* Seek Feedback Pill */}
                {seekFeedback ? (
                  <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
                    <span className="rounded-full border border-white/15 bg-black/75 px-4 py-2 text-sm font-bold text-white shadow-2xl backdrop-blur-md">
                      {seekFeedback}
                    </span>
                  </div>
                ) : null}

                {/* Initial Loading / Needs Start / Error Overlay */}
                {((playerPreparing && !hasVideoFrame) || playerError || playerNeedsStart) && (
                  <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 p-5 text-center">
                    <div className="max-w-xs rounded-xl border border-slate-700 bg-slate-950/95 px-4 py-3 shadow-xl">
                      {playerPreparing && !playerError && !playerNeedsStart ? (
                        <div className="flex items-center gap-2.5 py-1">
                          <RefreshCw className="h-5 w-5 animate-spin text-amber-400 shrink-0" />
                          <span className="text-xs font-semibold text-white">
                            Stream wird geöffnet…
                          </span>
                        </div>
                      ) : playerNeedsStart ? (
                        <>
                          <Play className="mx-auto h-7 w-7 text-amber-400" />
                          <p className="mt-1.5 text-sm font-semibold text-white">Video bereit</p>
                          <button
                            type="button"
                            onClick={() => {
                              pb.playbackIntentRef.current = true;
                              setIsPlaying(true);
                              void videoRef.current?.play().then(() => setPlayerNeedsStart(false));
                            }}
                            className="mt-2.5 rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
                          >
                            Abspielen starten
                          </button>
                        </>
                      ) : (
                        <div className="flex flex-col items-center gap-2 p-1 text-center">
                          <p className="text-xs font-semibold text-rose-200">{playerError}</p>
                          <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
                            <button
                              type="button"
                              onClick={() => {
                                seekToOffset(0);
                                setPlayerError("");
                                setLiveTranscode(false);
                                setPlayerPreparing(true);
                                setPlaybackAttempt((attempt) => attempt + 1);
                              }}
                              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                            >
                              Erneut versuchen
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-col items-center justify-center text-center p-6">
                <div className="rounded-full bg-slate-900/90 border border-slate-800 p-3.5 mb-3 text-amber-400">
                  <Film className="h-6 w-6" />
                </div>
                <h3 className="text-sm sm:text-base font-semibold text-white">
                  {loadingClips
                    ? "Aufnahmen werden geladen…"
                    : selectedCamera
                    ? `Keine Aufnahmen für ${selectedCamera.name}`
                    : "Keine Kamera ausgewählt"}
                </h3>
                <p className="mt-1 max-w-md text-xs text-slate-400">
                  {loadingClips
                    ? "Einen Moment bitte…"
                    : `Am ${
                        selectedDate ? formatGermanDateLong(selectedDate) : "ausgewählten Tag"
                      } liegen für diese Kamera noch keine Aufnahmen vor.`}
                </p>
                {!loadingClips && (
                  <button
                    type="button"
                    onClick={() => setMobileCalendarOpen(true)}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/20 transition-colors"
                  >
                    <Calendar className="h-3.5 w-3.5" />
                    Anderen Tag im Kalender wählen
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Synchronized Secondary Camera Tiles (Slots 2..4) */}
          {isMultiView &&
            secondaryCameras.map((cam, idx) => (
              <SecondaryCameraTile
                key={cam.id}
                camera={cam}
                slotNumber={idx + 2}
                clips={clips}
                selectedDate={selectedDate}
                masterDaySec={masterDaySec}
                isPlaying={isPlaying && !playerPreparing && !playerError && hasVideoFrame}
                playbackRate={effectivePlaybackRate}
                isScrubbing={pb.isScrubbing}
                motionEvents={pb.motionEvents}
                showMotionMarkers={showMotionMarkers}
                onFocusSingle={() => selectSingleCamera(cam.id)}
                onRemove={() => toggleCameraSelection(cam.id)}
                onMakePrimary={(clip, offsetSec) => {
                  pb.setSelectedCameraId(cam.id);
                  pb.setSelectedCameraIds((prev) => [
                    cam.id,
                    ...prev.filter((id) => id !== cam.id),
                  ]);
                  openClipWithOffset(clip, offsetSec);
                }}
              />
            ))}
        </div>

        {/* Bottom Dock: YouTube-Style Progress Scrubber + Transport Bar */}
        {activeClip && (
          <div
            className={`flex flex-col shrink-0 transition-opacity duration-300 ${
              playerFullscreen
                ? "absolute bottom-0 inset-x-0 z-20 opacity-0 group-hover:opacity-100 bg-slate-950/90 backdrop-blur-md"
                : "relative"
            }`}
          >
            {/* In-Clip Interactive Scrubber Track + Live Hover Thumbnail + Trim Markers */}
            {effectiveDuration > 0 && (
              <div className="relative border-t border-slate-800/80 px-3 pt-2 pb-1.5 bg-slate-950">
                {clipHover && (
                  <div
                    className="pointer-events-none absolute bottom-full mb-2 z-50 -translate-x-1/2 flex flex-col items-center"
                    style={{
                      left: `clamp(78px, ${clipHover.ratio * 100}%, 100% - 78px)`,
                    }}
                  >
                    {clipHoverThumb.loading && !clipHoverThumb.url && <span className="rounded-lg bg-slate-900 px-3 py-2 text-xs text-sky-200">Vorschau lädt …</span>}
                    {clipHoverThumb.url && (
                      <div className="mb-1 overflow-hidden rounded-xl border border-white/20 bg-black shadow-2xl">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={clipHoverThumb.url}
                          alt=""
                          className="h-[84px] w-[148px] object-cover"
                        />
                      </div>
                    )}
                    <span className="rounded-md border border-slate-700 bg-slate-950/95 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-300 shadow-lg">
                      {(() => {
                        const m = recordingPlaybackMoment(activeClip, clipHover.sec);
                        return m
                          ? `${recordingClockFormatter.format(m)} Uhr`
                          : formatSeconds(clipHover.sec);
                      })()}
                    </span>
                  </div>
                )}

                <PlaybackScrubber
                  label="Position im Clip"
                  max={effectiveDuration}
                  value={effectiveCurrentTime}
                  formatValue={(position) => {
                    const moment = recordingPlaybackMoment(activeClip, position);
                    return moment
                      ? `${recordingClockFormatter.format(moment)} Uhr · ${formatSeconds(position)} im Clip`
                      : formatSeconds(position);
                  }}
                  onPreview={(pos, ratio) => {
                    if (pos === null) setClipHover(null);
                    else setClipHover({ sec: pos, ratio });
                  }}
                  onSeek={seekToOffset}
                  onScrubStart={pb.beginScrubbing}
                  onScrubEnd={pb.endScrubbing}
                  className="relative h-6 sm:h-5 w-full rounded-md bg-slate-900 border border-slate-800/80 cursor-pointer overflow-hidden group select-none shadow-inner"
                >
                  {(position) => (
                    <>
                      {bufferedRanges.map((range, index) => (
                        <div
                          key={index}
                          className="absolute inset-y-0 bg-slate-600/55 pointer-events-none"
                          style={{
                            left: `${(100 * range.start) / effectiveDuration}%`,
                            width: `${(100 * (range.end - range.start)) / effectiveDuration}%`,
                          }}
                        />
                      ))}
                      {trimOpen && trimRange.end > trimRange.start && (
                        <div
                          className="absolute inset-y-0 bg-cyan-400/30 border-x-2 border-cyan-300 pointer-events-none z-10"
                          style={{
                            left: `${Math.max(0, Math.min(100, (trimRange.start / effectiveDuration) * 100))}%`,
                            width: `${Math.max(
                              0.5,
                              Math.min(
                                100,
                                ((Math.min(effectiveDuration, trimRange.end) - trimRange.start) /
                                  effectiveDuration) *
                                  100
                              )
                            )}%`,
                          }}
                        />
                      )}
                      {activeClipMotionEvents.map((ev) => (
                        <div
                          key={ev.id}
                          className="absolute inset-y-0 w-1 bg-rose-500/85 pointer-events-none z-15"
                          style={{
                            left: `${Math.max(0, Math.min(99.5, (ev.offsetSec / effectiveDuration) * 100))}%`,
                          }}
                        />
                      ))}
                      <div
                        className="absolute top-0 bottom-0 left-0 bg-amber-500/45 border-r-2 border-amber-400 pointer-events-none"
                        style={{ width: `${Math.min(100, (position / effectiveDuration) * 100)}%` }}
                      />
                      <div
                        className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-300 pointer-events-none z-20"
                        style={{
                          left: `${Math.max(0.6, Math.min(99.4, (position / effectiveDuration) * 100))}%`,
                        }}
                      />
                    </>
                  )}
                </PlaybackScrubber>
              </div>
            )}

            {/* Von–Bis Clip-Zuschnitt (Lossless MP4 Trim & Share) */}
            {trimOpen && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-cyan-500/25 bg-cyan-950/25 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 font-semibold text-cyan-300 mr-1">
                    <Scissors className="h-3.5 w-3.5" />
                    <span>Zuschnitt:</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const start = Math.max(0, Math.floor(effectiveCurrentTime * 10) / 10);
                      setTrimRange((prev) => ({
                        start,
                        end: prev.end > start + 1 ? prev.end : Math.min(effectiveDuration, start + 25),
                      }));
                    }}
                    className="rounded-md border border-cyan-400/40 bg-slate-900 px-2 py-1 font-mono text-[11px] font-semibold text-cyan-200 hover:bg-slate-800 transition"
                    title="Aktuelle Videoposition als Startpunkt übernehmen"
                  >
                    [ Start: {formatSeconds(trimRange.start)}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const end = Math.min(
                        effectiveDuration,
                        Math.max(trimRange.start + 1, Math.ceil(effectiveCurrentTime * 10) / 10)
                      );
                      setTrimRange((prev) => ({ ...prev, end }));
                    }}
                    className="rounded-md border border-cyan-400/40 bg-slate-900 px-2 py-1 font-mono text-[11px] font-semibold text-cyan-200 hover:bg-slate-800 transition"
                    title="Aktuelle Videoposition als Endpunkt übernehmen"
                  >
                    Ende: {formatSeconds(trimRange.end)} ]
                  </button>
                  <span className="font-mono text-[11px] text-slate-400">
                    ({formatSeconds(Math.max(0, trimRange.end - trimRange.start))})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      trimPreviewActiveRef.current = true;
                      seekToOffset(trimRange.start);
                      pb.playbackIntentRef.current = true;
                      setIsPlaying(true);
                      void videoRef.current?.play().catch(() => undefined);
                    }}
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-800 transition"
                    title="Gewählten Ausschnitt Probe abspielen"
                  >
                    ▶ Vorschau
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <a
                    href={`/api/nvr/recordings/export?clipId=${encodeURIComponent(
                      activeClip.id
                    )}&startSec=${trimRange.start.toFixed(1)}&endSec=${trimRange.end.toFixed(1)}`}
                    className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-cyan-400 transition shadow-sm"
                    title="Gewählten Ausschnitt verlustfrei als MP4 herunterladen"
                  >
                    <Download className="h-3 w-3" />
                    <span>MP4 speichern</span>
                  </a>
                  <button
                    type="button"
                    disabled={sharingClip}
                    onClick={() =>
                      void handleShareClip(activeClip.id, {
                        startSec: trimRange.start,
                        endSec: trimRange.end,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 transition disabled:opacity-50"
                    title="48h-Teilen-Link nur für diesen Ausschnitt erstellen"
                  >
                    <Share2 className="h-3 w-3" />
                    <span>Teilen</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      trimPreviewActiveRef.current = false;
                      setTrimOpen(false);
                    }}
                    className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                    title="Zuschnitt schließen"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* YouTube-Style Transport & Speed Toolbar */}
            <div className="px-3 py-2 border-t border-slate-800/80 bg-slate-900/80 flex flex-wrap items-center justify-between gap-2 text-xs">
              {/* Left: Play/Pause, Mute, Live Clock & Quick Skips */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="inline-flex h-8 w-9 items-center justify-center rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 transition shadow-sm"
                  title={isPlaying ? "Pause (Leertaste)" : "Abspielen (Leertaste)"}
                  aria-label={isPlaying ? "Pause" : "Abspielen"}
                >
                  {isPlaying ? (
                    <Pause className="h-4 w-4 fill-slate-950" />
                  ) : (
                    <Play className="h-4 w-4 fill-slate-950 ml-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const next = !isMuted;
                    setIsMuted(next);
                    if (videoRef.current) videoRef.current.muted = next;
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-950 text-slate-300 hover:bg-slate-800 hover:text-white transition"
                  title={isMuted ? "Ton einschalten" : "Ton stummschalten"}
                  aria-label={isMuted ? "Ton einschalten" : "Ton stummschalten"}
                >
                  {isMuted ? (
                    <VolumeX className="h-4 w-4 text-slate-400" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-emerald-400" />
                  )}
                </button>

                {recordingMoment && (
                  <div className="hidden sm:flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950 px-2.5 h-8 font-mono text-xs text-white tabular-nums">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                    <span className="font-bold">
                      {recordingClockFormatter.format(recordingMoment)} Uhr
                    </span>
                    <span className="text-slate-600">·</span>
                    <span className="text-[11px] text-slate-400">
                      {formatSeconds(effectiveCurrentTime)} / {formatSeconds(effectiveDuration)}
                    </span>
                  </div>
                )}

                <div className="flex items-center gap-0.5 rounded-lg border border-slate-800 bg-slate-950 p-0.5">
                  <button
                    type="button"
                    onClick={() => seekRelative(-10)}
                    className="inline-flex items-center rounded px-2 min-h-11 py-1 text-slate-300 hover:bg-slate-800 hover:text-white transition font-mono text-[11px] font-semibold"
                    title="10 Sekunden zurück (Pfeil links)"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>-10s</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => seekRelative(10)}
                    className="inline-flex items-center rounded px-2 min-h-11 py-1 text-slate-300 hover:bg-slate-800 hover:text-white transition font-mono text-[11px] font-semibold"
                    title="10 Sekunden vor (Pfeil rechts)"
                  >
                    <span>+10s</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                <details className="rounded-lg border border-slate-800 bg-slate-950 px-2 text-xs text-slate-300">
                  <summary className="flex min-h-11 cursor-pointer items-center">Weitere Zeitsprünge</summary>
                  <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => seekRelative(-300)}
                    className="inline-flex items-center rounded px-2 min-h-11 py-1 text-slate-400 hover:bg-slate-800 hover:text-white transition font-mono text-[11px]"
                    title="5 Minuten zurück"
                  >
                    -5m
                  </button>
                  <button
                    type="button"
                    onClick={() => seekRelative(-60)}
                    className="inline-flex items-center gap-0.5 rounded px-2 min-h-11 py-1 text-slate-300 hover:bg-slate-800 hover:text-white transition font-mono text-[11px] font-semibold"
                    title="1 Minute zurück (Taste J)"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>-1m</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => seekRelative(60)}
                    className="inline-flex items-center gap-0.5 rounded px-2 min-h-11 py-1 text-slate-300 hover:bg-slate-800 hover:text-white transition font-mono text-[11px] font-semibold"
                    title="1 Minute vor (Taste L)"
                  >
                    <span>+1m</span>
                    <RotateCw className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => seekRelative(300)}
                    className="inline-flex items-center rounded px-2 min-h-11 py-1 text-slate-400 hover:bg-slate-800 hover:text-white transition font-mono text-[11px]"
                    title="5 Minuten vor"
                  >
                    +5m
                  </button>
                  </div>
                </details>

                <button
                  type="button"
                  onClick={jumpToLatest}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition"
                  title="Zur aktuellsten Aufnahme springen"
                >
                  <Radio className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Aktuell</span>
                </button>
              </div>

              {/* Right: Speed Selector & Utility Actions */}
              <div className="flex items-center gap-1.5">
                {/* Speed Selector (0.5x to 2x) + Smart Speed Idle Skipper */}
                <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5">
                  <Gauge className="h-3.5 w-3.5 text-slate-400 ml-1.5 mr-1 hidden sm:inline" />
                  {[0.5, 1, 1.5, 2].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => setSpeed(rate)}
                      className={`rounded px-2 py-1 font-mono text-[11px] transition-all ${
                        !smartSpeed && playbackRate === rate
                          ? "bg-amber-500 text-slate-950 font-bold shadow-sm"
                          : "text-slate-400 hover:text-white"
                      }`}
                      title={`Geschwindigkeit ${rate}x`}
                    >
                      {rate}x
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={toggleSmartSpeed}
                    className={`ml-0.5 inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold transition-all ${
                      smartSpeed
                        ? "bg-cyan-400 text-slate-950 font-bold shadow-sm"
                        : "text-cyan-300 hover:bg-slate-800 hover:text-white"
                    }`}
                    title="Smart Speed: Ruhige Phasen ohne Bewegung automatisch schnell vorspulen und vor Ereignissen auf 1× abbremsen"
                  >
                    <Zap className="h-3 w-3 fill-current" />
                    <span>Smart</span>
                  </button>
                </div>

                <a
                  href={activeClip.downloadUrl}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-800 bg-slate-950 text-slate-300 hover:bg-slate-800 hover:text-white transition"
                  title="Aktuellen Abschnitt als MP4 herunterladen"
                >
                  <Download className="h-3.5 w-3.5" />
                </a>
                <details className="rounded-lg border border-slate-800 bg-slate-950 px-2 text-xs text-slate-300">
                  <summary className="flex min-h-11 cursor-pointer items-center">Mehr</summary>
                  <div className="flex flex-wrap gap-2">
                <button type="button" aria-pressed={showMotionMarkers} onClick={() => setShowMotionMarkers(value => !value)} className="min-h-11 rounded-lg border border-amber-500/30 px-3 text-xs text-amber-200" title="Gespeicherte Bewegungsbereiche drei Sekunden ab Ereigniszeit anzeigen; keine laufende Objektverfolgung">Bewegungsmarkierungen {showMotionMarkers ? 'an' : 'aus'}</button>
                <button
                  type="button"
                  onClick={() => {
                    setTrimOpen((prev) => {
                      const next = !prev;
                      if (next) {
                        const start = Math.max(0, Math.floor(Math.max(0, effectiveCurrentTime - 5)));
                        const end = Math.min(
                          effectiveDuration,
                          Math.max(start + 5, Math.ceil(effectiveCurrentTime + 20))
                        );
                        setTrimRange({ start, end });
                      } else {
                        trimPreviewActiveRef.current = false;
                      }
                      return next;
                    });
                  }}
                  className={`inline-flex h-11 w-11 items-center justify-center rounded-lg border transition ${
                    trimOpen
                      ? "border-cyan-400 bg-cyan-500/25 text-cyan-200"
                      : "border-slate-800 bg-slate-950 text-cyan-300 hover:bg-slate-800 hover:text-white"
                  }`}
                  title="Clip zuschneiden (Von–Bis als MP4 speichern oder teilen)"
                >
                  <Scissors className="h-3.5 w-3.5" />
                </button>



                <button
                  type="button"
                  onClick={() => handleShareClip(activeClip.id)}
                  disabled={sharingClip}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-800 bg-slate-950 text-amber-300 hover:bg-slate-800 hover:text-white transition disabled:opacity-50"
                  title="Link zu diesem Videoabschnitt teilen (48h gültig)"
                >
                  <Share2 className={`h-3.5 w-3.5 ${sharingClip ? "animate-spin" : ""}`} />
                </button>

                <button
                  type="button"
                  onClick={() => handleDeleteClip(activeClip)}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-rose-900/40 bg-rose-950/20 text-rose-300 hover:bg-rose-900/40 transition"
                  title="Diesen Aufnahmeabschnitt löschen"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>


                  </div>
                </details>

                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-950 text-slate-300 hover:bg-slate-800 hover:text-white transition"
                  title="Vollbild (Taste F oder Doppelklick)"
                >
                  {playerFullscreen ? (
                    <Minimize2 className="h-3.5 w-3.5" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
