"use client";

import Hls from "hls.js";
import { useEffect, useRef, useState } from "react";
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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [transport, setTransport] = useState<"webrtc" | "hls" | "iframe">(() =>
    whepUrl ? "webrtc" : hlsUrl ? "hls" : "iframe"
  );
  const [isMuted, setIsMuted] = useState(true);

  useEffect(() => {
    setTransport(whepUrl ? "webrtc" : hlsUrl ? "hls" : "iframe");
  }, [whepUrl, hlsUrl]);

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!videoRef.current) return;
    const next = !isMuted;
    videoRef.current.muted = next;
    setIsMuted(next);
  };

  // Mode 1: WebRTC (WHEP) with automatic fallback to LL-HLS (fMP4) if blocked/failing
  useEffect(() => {
    if (transport !== "webrtc") return;
    if (!whepUrl || typeof window === "undefined" || !("RTCPeerConnection" in window)) {
      setTransport(hlsUrl ? "hls" : "iframe");
      return;
    }

    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let sessionUrl: string | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attemptCount = 0;
    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    let requestController: AbortController | null = null;

    const handlePlaying = () => {
      attemptCount = 0;
      if (startupTimer) clearTimeout(startupTimer);
      startupTimer = null;
    };
    const element = videoRef.current;
    element?.addEventListener("playing", handlePlaying);

    const cleanupCurrentPc = () => {
      if (startupTimer) clearTimeout(startupTimer);
      startupTimer = null;
      requestController?.abort();
      requestController = null;
      if (pc) {
        try {
          pc.ontrack = null;
          pc.onconnectionstatechange = null;
          pc.oniceconnectionstatechange = null;
          pc.close();
        } catch {}
        pc = null;
      }
      if (sessionUrl) {
        const urlToDelete = sessionUrl;
        sessionUrl = null;
        fetch(urlToDelete, { method: "DELETE" }).catch(() => {});
      }
    };

    const scheduleReconnect = () => {
      if (cancelled) return;
      cleanupCurrentPc();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      attemptCount += 1;
      // After 2 failed WebRTC attempts (e.g. UDP blocked on 5G/firewall), switch to LL-HLS fMP4!
      if (attemptCount >= 2 && hlsUrl) {
        setTransport("hls");
        return;
      }
      const delay = Math.min(1000 * Math.min(attemptCount, 5), 5000);
      retryTimer = setTimeout(() => {
        if (!cancelled) void connectWhep();
      }, delay);
    };

    const connectWhep = async () => {
      if (cancelled) return;
      cleanupCurrentPc();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      const controller = new AbortController();
      requestController = controller;

      try {
        const configuredIceServers =
          iceServers ??
          (process.env.NEXT_PUBLIC_STUN_SERVER
            ? [{ urls: process.env.NEXT_PUBLIC_STUN_SERVER }]
            : []);

        const peer = new RTCPeerConnection({
          ...(configuredIceServers.length > 0 ? { iceServers: configuredIceServers } : {}),
        });
        pc = peer;
        startupTimer = setTimeout(() => {
          if (cancelled || pc !== peer) return;
          if (hlsUrl) { cleanupCurrentPc(); setTransport("hls"); }
          else scheduleReconnect();
        }, 7000);

        peer.addTransceiver("video", { direction: "recvonly" });
        peer.addTransceiver("audio", { direction: "recvonly" });

        peer.ontrack = (event) => {
          if (cancelled || pc !== peer) return;
          const videoEl = videoRef.current;
          if (!videoEl || !event.streams[0]) return;
          if (videoEl.srcObject !== event.streams[0]) {
            videoEl.srcObject = event.streams[0];
            videoEl.play().catch(() => {});
          }
        };

        const handleDisconnect = () => {
          if (cancelled || pc !== peer) return;
          const state = peer.connectionState;
          const iceState = peer.iceConnectionState;
          if (
            state === "failed" ||
            state === "disconnected" ||
            iceState === "failed" ||
            iceState === "disconnected"
          ) {
            scheduleReconnect();
          }
        };

        peer.onconnectionstatechange = handleDisconnect;
        peer.oniceconnectionstatechange = handleDisconnect;

        const offer = await peer.createOffer();
        if (cancelled || pc !== peer) return;
        await peer.setLocalDescription(offer);

        await new Promise<void>((resolve) => {
          if (peer.iceGatheringState === "complete") {
            resolve();
            return;
          }
          const timeout = setTimeout(() => {
            peer.removeEventListener("icegatheringstatechange", checkState);
            resolve();
          }, 1000);
          const checkState = () => {
            if (peer.iceGatheringState === "complete") {
              clearTimeout(timeout);
              peer.removeEventListener("icegatheringstatechange", checkState);
              resolve();
            }
          };
          peer.addEventListener("icegatheringstatechange", checkState);
        });

        if (cancelled || pc !== peer || !peer.localDescription) return;

        const res = await fetch(whepUrl, {
          method: "POST",
          headers: { "Content-Type": "application/sdp" },
          body: peer.localDescription.sdp,
          signal: controller.signal,
        });

        if (!res.ok) {
          if (!cancelled && pc === peer) scheduleReconnect();
          return;
        }

        const locationHeader = res.headers.get("location");
        if (cancelled || pc !== peer) {
          if (locationHeader) void fetch(locationHeader, { method: "DELETE" }).catch(() => {});
          return;
        }
        if (locationHeader) {
          sessionUrl = locationHeader;
        }

        const answerSdp = await res.text();
        if (cancelled || pc !== peer) return;

        await peer.setRemoteDescription({
          type: "answer",
          sdp: answerSdp,
        });
      } catch {
        if (!cancelled && requestController === controller && !controller.signal.aborted) {
          scheduleReconnect();
        }
      }
    };

    void connectWhep();

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        if (!pc || pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          void connectWhep();
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      cancelled = true;
      element?.removeEventListener("playing", handlePlaying);
      document.removeEventListener("visibilitychange", handleVisibility);
      if (retryTimer) clearTimeout(retryTimer);
      cleanupCurrentPc();
    };
  }, [transport, whepUrl, hlsUrl, iceServers]);

  // Mode 2: LL-HLS (fMP4) for native H.265/HEVC cameras & WebRTC fallback
  useEffect(() => {
    if (transport !== "hls" || !hlsUrl) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    videoEl.srcObject = null;
    let hls: Hls | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const startHls = () => {
      if (cancelled || !videoRef.current) return;
      if (hls) {
        hls.destroy();
        hls = null;
      }
      const video = videoRef.current;

      // Native Apple HLS (iOS Safari / macOS Safari — supports native H.265 hardware decode!)
      if (!Hls.isSupported() || (video.canPlayType("application/vnd.apple.mpegurl") && !whepUrl)) {
        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = hlsUrl;
          video.play().catch(() => {});
          return;
        }
      }

      if (Hls.isSupported()) {
        hls = new Hls({
          lowLatencyMode: true,
          liveSyncDurationCount: 2,
          liveMaxLatencyDurationCount: 4,
          maxBufferLength: 6,
          maxMaxBufferLength: 12,
          backBufferLength: 4,
          startFragPrefetch: true,
        });
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          video.play().catch(() => {});
        });
        hls.on(Hls.Events.ERROR, (_, data) => {
          if (!data.fatal || cancelled) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls?.recoverMediaError();
            return;
          }
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = setTimeout(() => {
            if (!cancelled) startHls();
          }, 2500);
        });
        hls.loadSource(hlsUrl);
        hls.attachMedia(video);
      } else {
        setTransport("iframe");
      }
    };

    startHls();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (hls) {
        hls.destroy();
        hls = null;
      }
      videoEl.removeAttribute("src");
      videoEl.load();
    };
  }, [transport, hlsUrl, whepUrl]);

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
        ref={videoRef}
        title={title}
        autoPlay
        playsInline
        muted
        controls={false}
        className={`w-full h-full pointer-events-none ${fitClass}`}
      />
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
