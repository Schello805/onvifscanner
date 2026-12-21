"use client";

import { useState } from "react";
import { useLiveConnection } from "./camera/useLiveConnection";
import { Volume2, VolumeX } from "lucide-react";

type WebRtcPlayerProps = {
  whepUrl?: string;
  hlsUrl?: string;
  playbackUrl: string;
  title: string;
  className?: string;
  style?: React.CSSProperties;
  iceServers?: RTCIceServer[];
  showAudioToggle?: boolean;
  audioButtonClassName?: string;
  objectFit?: "cover" | "contain";
};

export function WebRtcPlayer({
  whepUrl,
  hlsUrl,
  playbackUrl,
  title,
  className,
  style,
  iceServers,
  showAudioToggle = true,
  audioButtonClassName,
  objectFit,
}: WebRtcPlayerProps) {
  const { videoRef, transport, status } = useLiveConnection({ whepUrl, hlsUrl, iceServers });
  const [isMuted, setIsMuted] = useState(true);

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!videoRef.current) return;
    const next = !isMuted;
    videoRef.current.muted = next;
    setIsMuted(next);
  };


  const fitClass = objectFit
    ? objectFit === "contain"
      ? "object-contain"
      : "object-cover"
    : className?.includes("object-contain")
    ? "object-contain"
    : "object-cover";

  if (transport === "iframe") {
    return (
      <iframe
        src={playbackUrl}
        title={title}
        allow="autoplay; fullscreen"
        className={`${className || ""} ${fitClass}`}
        style={style}
      />
    );
  }

  return (
    <div className={`relative w-full h-full overflow-hidden ${className || ""}`} style={style}>
      <video
        data-stream-phase={status.phase}
        ref={videoRef}
        title={title}
        autoPlay
        playsInline
        muted
        controls={false}
        className={`w-full h-full pointer-events-none ${fitClass}`}
      />
      <span className="sr-only" role="status" aria-live="polite">{status.phase === "playing" ? "Live" : status.phase === "reconnecting" ? "Verbindung wird wiederhergestellt" : status.phase === "failed" ? "Stream nicht verfügbar" : "Stream verbindet"}</span>
      {showAudioToggle && (
        <button
          type="button"
          onClick={toggleMute}
          title={isMuted ? "Ton einschalten" : "Ton stummschalten"}
          aria-label={isMuted ? "Ton einschalten" : "Ton stummschalten"}
          className={`absolute ${audioButtonClassName ?? "bottom-2.5 left-2.5"} z-20 p-2 rounded-full border border-white/20 bg-black/70 hover:bg-black/90 text-white shadow-lg backdrop-blur-md transition-all active:scale-95 cursor-pointer pointer-events-auto`}
        >
          {isMuted ? (
            <VolumeX className="w-4 h-4 text-slate-300" />
          ) : (
            <Volume2 className="w-4 h-4 text-emerald-400" />
          )}
        </button>
      )}
    </div>
  );
}
