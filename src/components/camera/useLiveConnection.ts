"use client";

import Hls from 'hls.js';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { initialLiveConnection, liveConnectionReducer, type LiveTransport } from './liveConnectionState';

export function useLiveConnection({ whepUrl, hlsUrl, iceServers }: { whepUrl?: string; hlsUrl?: string; iceServers?: RTCIceServer[] }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const iceKey = JSON.stringify(iceServers ?? null);
  const iceConfiguration = useMemo<RTCIceServer[] | null>(() => JSON.parse(iceKey), [iceKey]);
  const key = JSON.stringify([whepUrl, hlsUrl, iceKey]);
  const [state, dispatch] = useReducer(liveConnectionReducer, initialLiveConnection(key, whepUrl ? "webrtc" : hlsUrl ? "hls" : "iframe"));
  const { transport, generation } = state;
  const setTransport = useCallback((next: LiveTransport) => dispatch({ type: "transport", transport: next, generation }), [generation]);

  useEffect(() => {
    dispatch({ type: "configure", key, transport: whepUrl ? "webrtc" : hlsUrl ? "hls" : "iframe" });
  }, [key, whepUrl, hlsUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || state.key !== key) return;
    const playing = () => dispatch({ type: "phase", phase: "playing", generation });
    const waiting = () => dispatch({ type: "phase", phase: "reconnecting", generation });
    const failed = () => dispatch({ type: "phase", phase: "failed", generation });
    video.addEventListener("playing", playing);
    video.addEventListener("waiting", waiting);
    video.addEventListener("error", failed);
    return () => { video.removeEventListener("playing", playing); video.removeEventListener("waiting", waiting); video.removeEventListener("error", failed); };
  }, [generation, key, state.key]);

  // Mode 1: WebRTC (WHEP) with automatic fallback to LL-HLS (fMP4) if blocked/failing
  useEffect(() => {
    if (transport !== "webrtc" || state.key !== key) return;
    if (!whepUrl || typeof window === "undefined" || !("RTCPeerConnection" in window)) {
      setTransport(hlsUrl ? "hls" : "iframe");
      return;
    }

    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let remoteStream: MediaStream | null = null;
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
      if (remoteStream) {
        remoteStream.getTracks().forEach(track => track.stop());
        if (element?.srcObject === remoteStream) element.srcObject = null;
        remoteStream = null;
      }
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
      dispatch({ type: "phase", phase: "reconnecting", generation });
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
          iceConfiguration ??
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
            remoteStream = event.streams[0];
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
  }, [transport, whepUrl, hlsUrl, iceConfiguration, generation, setTransport, state.key, key]);

  // Mode 2: LL-HLS (fMP4) for native H.265/HEVC cameras & WebRTC fallback
  useEffect(() => {
    if (transport !== "hls" || !hlsUrl || state.key !== key) return;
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
          dispatch({ type: "phase", phase: "reconnecting", generation });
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
  }, [transport, hlsUrl, whepUrl, generation, setTransport, state.key, key]);

  return { videoRef, transport, status: state };
}
