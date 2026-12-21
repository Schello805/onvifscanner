"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Session = { playbackUrl: string; whepUrl?: string; hlsUrl?: string; quality: "main" | "sub" };
type CameraStream =
  | { phase: "idle" }
  | { phase: "preparing"; session?: Session }
  | { phase: "ready"; session: Session }
  | { phase: "failed"; session?: Session; error: string };

export function useWallLiveStreams() {
  const [streams, setStreams] = useState<Record<string, CameraStream>>({});
  const streamsRef = useRef(streams);
  const liveCamerasRef = useRef(new Set<string>());
  const pending = useRef(new Map<string, AbortController>());
  const disposed = useRef(false);
  const publish = useCallback((cameraId: string, value: CameraStream) => {
    if (disposed.current) return;
    const next = { ...streamsRef.current, [cameraId]: value };
    streamsRef.current = next;
    liveCamerasRef.current = new Set(Object.entries(next).filter(([, state]) => "session" in state && state.session).map(([id]) => id));
    setStreams(next);
  }, []);
  const stopLive = useCallback((cameraId: string) => {
    const request = pending.current.get(cameraId);
    pending.current.delete(cameraId);
    request?.abort();
    publish(cameraId, { phase: "idle" });
  }, [publish]);
  const stopAllLive = useCallback(() => {
    for (const id of Object.keys(streamsRef.current)) stopLive(id);
  }, [stopLive]);
  const prepareLiveStream = useCallback(async (cameraId: string, quality: "main" | "sub") => {
    if (disposed.current) throw new DOMException("Stream-Steuerung ist beendet", "AbortError");
    const requested = new Set([...liveCamerasRef.current, ...pending.current.keys()]);
    if (window.matchMedia("(max-width: 639px)").matches && !requested.has(cameraId) && requested.size >= 4) throw new Error("Auf Smartphones sind maximal vier parallele Live-Streams möglich.");
    pending.current.get(cameraId)?.abort();
    const controller = new AbortController();
    pending.current.set(cameraId, controller);
    const previous = streamsRef.current[cameraId];
    const session = previous && "session" in previous ? previous.session : undefined;
    publish(cameraId, { phase: "preparing", session });
    const timer = window.setTimeout(() => controller.abort(new Error("Zeitüberschreitung beim Stream-Start.")), 20000);
    try {
      const response = await fetch("/api/stream/prepare", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cameraId, quality }), signal: controller.signal });
      const result = await response.json() as Partial<Session> & { error?: string };
      if (!response.ok || !result.playbackUrl) throw new Error(result.error || `Live-Stream HTTP ${response.status}`);
      if (pending.current.get(cameraId) !== controller || disposed.current) throw new DOMException("Überholter Stream-Start", "AbortError");
      const next = { ...result, playbackUrl: result.playbackUrl, quality: result.quality || quality };
      publish(cameraId, { phase: "ready", session: next });
      return next;
    } catch (error) {
      if (pending.current.get(cameraId) === controller) publish(cameraId, { phase: "failed", session, error: error instanceof Error ? error.message : "Live-Stream konnte nicht gestartet werden." });
      throw error;
    } finally { window.clearTimeout(timer); if (pending.current.get(cameraId) === controller) pending.current.delete(cameraId); }
  }, [publish]);
  useEffect(() => {
    disposed.current = false;
    const requests = pending.current;
    return () => { disposed.current = true; for (const request of requests.values()) request.abort(); requests.clear(); };
  }, []);
  const sessionKey = JSON.stringify(Object.entries(streams).flatMap(([id, state]) => "session" in state && state.session ? [[id, state.session]] : []));
  const sessions = useMemo<Array<[string, Session]>>(() => JSON.parse(sessionKey), [sessionKey]);
  const activity = useMemo(() => {
    const liveLoading = new Set<string>();
    const liveErrors: Record<string, string> = {};
    for (const [id, state] of Object.entries(streams)) {
      if (state.phase === "preparing") liveLoading.add(id);
      if (state.phase === "failed") liveErrors[id] = state.error;
    }
    return { liveLoading, liveErrors };
  }, [streams]);
  const derived = useMemo(() => {
    const liveCameras = new Set<string>();
    const livePlaybackUrls: Record<string, string> = {};
    const liveWhepUrls: Record<string, string> = {};
    const liveHlsUrls: Record<string, string> = {};
    const liveQualities: Record<string, "main" | "sub"> = {};
    for (const [id, session] of sessions) {
        liveCameras.add(id);
        livePlaybackUrls[id] = session.playbackUrl;
        liveWhepUrls[id] = session.whepUrl || "";
        liveHlsUrls[id] = session.hlsUrl || "";
        liveQualities[id] = session.quality;
    }
    return { liveCameras, livePlaybackUrls, liveWhepUrls, liveHlsUrls, liveQualities };
  }, [sessions]);
  return { ...derived, ...activity, liveCamerasRef, prepareLiveStream, stopLive, stopAllLive };
}
