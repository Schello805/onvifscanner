"use client";

import { useEffect, useMemo, useState } from "react";
import { useListTools } from "../settings/useListTools";
import {
  Activity,
  X,
  RefreshCw,
  Radio,
  CheckCircle,
  AlertTriangle,
  Video,
  Volume2,
  Users,
  Gauge,
} from "lucide-react";
import { formatBytes } from "@/components/playback/playbackUtils";

type CameraHealthData = {
  id: string;
  name: string;
  ip: string;
  group?: string | null;
  manufacturer?: string | null;
  resolution?: string | null;
  isOnline: boolean;
  lastSeen: string | null;
  pingFailures: number;
  disconnects24h: number;
  uptimePercent: number;
  isRecording?: boolean;
  recordingDetail?: string;
  lastFinishedClip?: string | null;
  isSchedulePaused?: boolean;
  scheduleWindow?: string | null;
  streamBroken?: boolean;
  streaming: {
    active: boolean;
    readySince?: string | null;
    readers: number;
    bytesReceived: number;
    bitrateBps?: number;
    tracks: Array<{ type: string; codec: string }>;
  };
};

type HealthResponse = {
  ok: boolean;
  mediaMtxAlive: boolean;
  cameras: CameraHealthData[];
  totalCameras: number;
  onlineCameras: number;
  totalBitrateBps?: number;
};

type FilterMode = "all" | "active" | "issues";

function formatBitrate(bps?: number): string {
  const val = Number(bps) || 0;
  if (val <= 0) return "—";
  if (val >= 1_000_000) {
    return `${(val / 1_000_000).toFixed(val >= 10_000_000 ? 1 : 2)} Mbit/s`;
  }
  if (val >= 1_000) {
    return `${Math.round(val / 1_000)} kbit/s`;
  }
  return `${val} bit/s`;
}

function formatLastSeenAgo(iso?: string | null): string {
  if (!iso) return "Noch nie verbunden";
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return "Unbekannt";
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return "gerade eben";
  if (diffSec < 3600) return `vor ${Math.floor(diffSec / 60)} Min.`;
  if (diffSec < 86400) return `vor ${Math.floor(diffSec / 3600)} Std.`;
  return `vor ${Math.floor(diffSec / 86400)} Tagen`;
}

export function HealthDashboardModal({
  isOpen,
  onClose,
  embedded = false,
}: {
  isOpen: boolean;
  onClose?: () => void;
  embedded?: boolean;
}) {
  const [data, setData] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<FilterMode>("all");

  const fetchHealth = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/system/health", { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch {
      // quiet fallback
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      void fetchHealth();
      const interval = setInterval(() => void fetchHealth(), 3000);
      return () => clearInterval(interval);
    }
  }, [isOpen]);

  const counts = useMemo(() => {
    const cams = data?.cameras ?? [];
    const activeCount = cams.filter((c) => c.streaming.active).length;
    const issuesCount = cams.filter(
      (c) => !c.isOnline || c.streamBroken || c.disconnects24h > 0 || c.pingFailures > 0
    ).length;
    const totalTraffic = cams.reduce((sum, c) => sum + (c.streaming.bytesReceived || 0), 0);
    const totalViewers = cams.reduce((sum, c) => sum + (c.streaming.readers || 0), 0);
    return { activeCount, issuesCount, totalTraffic, totalViewers };
  }, [data]);

  const filteredCameras = useMemo(() => {
    const cams = [...(data?.cameras ?? [])];
    // Sort: offline/issues first if in "issues", otherwise active streams & online first
    cams.sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? 1 : -1;
      if (Boolean(a.streamBroken) !== Boolean(b.streamBroken)) return a.streamBroken ? -1 : 1;
      if (a.streaming.active !== b.streaming.active) return a.streaming.active ? -1 : 1;
      return 0;
    });

    if (filter === "active") return cams.filter((c) => c.streaming.active || c.isRecording);
    if (filter === "issues") {
      return cams.filter((c) => !c.isOnline || c.streamBroken || c.disconnects24h > 0 || c.pingFailures > 0);
    }
    return cams;
  }, [data, filter]);

  const list = useListTools(filteredCameras, {
    Priorität: camera => !camera.isOnline ? 0 : camera.streamBroken ? 1 : camera.streaming.active ? 2 : 3,
    Kamera: camera => camera.name, IP: camera => camera.ip, Gruppe: camera => camera.group,
    Verfügbarkeit: camera => camera.uptimePercent, Abbrüche: camera => camera.disconnects24h,
    "Ping-Fehler": camera => camera.pingFailures, "Letzter Clip": camera => camera.lastFinishedClip,
  }, camera => [camera.name, camera.ip, camera.group, camera.manufacturer, camera.resolution, camera.recordingDetail, camera.isOnline ? "Online" : "Offline"]);
  if (!isOpen) return null;

  return (
    <div
      className={embedded ? "w-full" : "fixed inset-0 z-[100020] flex items-center justify-center bg-black/80 px-2.5 pt-[max(3rem,calc(env(safe-area-inset-top,0px)+0.75rem))] pb-[max(0.75rem,calc(env(safe-area-inset-bottom,0px)+0.5rem))] backdrop-blur-md sm:p-5"}
      role={embedded ? "region" : "dialog"}
      aria-label="System- und Kameragesundheit"
      aria-modal={embedded ? undefined : true}
      onClick={(e) => {
        if (!embedded && e.target === e.currentTarget) onClose?.();
      }}
      onMouseDown={(e) => {
        if (!embedded && e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className={`flex w-full flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-950 ${embedded ? "" : "max-h-[88dvh] max-w-4xl shadow-2xl sm:max-h-[calc(100dvh-2.5rem)]"}`}>
        {/* Header */}
        <header className="flex shrink-0 items-center justify-between border-b border-white/10 bg-slate-900/90 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
              <Activity className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm sm:text-base font-bold text-white">
                System- & Kamera-Gesundheit
              </h2>
              <p className="truncate text-[11px] text-slate-400">
                Live-Bitrate, Codecs, Verbindungsstabilität & Stream-Status
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={fetchHealth}
              disabled={loading}
              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
              title="Jetzt aktualisieren"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin text-emerald-400" : ""}`} />
            </button>
            {!embedded && <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
              title="Schließen"
            >
              <X className="h-5 w-5" />
            </button>}
          </div>
        </header>

        {/* Compact Global KPI Strip */}
        <div className="shrink-0 border-b border-white/10 bg-slate-900/50 px-3.5 py-2.5 sm:px-5 sm:py-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-2.5">
            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-slate-900/80 px-3 py-2">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Kameras Online
                </div>
                <div className="mt-0.5 flex items-baseline gap-1">
                  <span className="text-lg font-bold text-white">{data?.onlineCameras ?? 0}</span>
                  <span className="text-xs text-slate-400">/ {data?.totalCameras ?? 0}</span>
                </div>
              </div>
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  (data?.onlineCameras ?? 0) === (data?.totalCameras ?? 0) && (data?.totalCameras ?? 0) > 0
                    ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]"
                    : "bg-amber-400"
                }`}
              />
            </div>

            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-slate-900/80 px-3 py-2">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Streaming-Engine
                </div>
                <div className="mt-0.5 flex items-center gap-1.5">
                  {data?.mediaMtxAlive ? (
                    <>
                      <CheckCircle className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span className="truncate text-xs font-semibold text-emerald-300">
                        MediaMTX Aktiv
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                      <span className="truncate text-xs font-semibold text-rose-300">Getrennt</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-slate-900/80 px-3 py-2">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Aktive Streams
                </div>
                <div className="mt-0.5 flex items-baseline gap-1.5">
                  <span className="text-lg font-bold text-emerald-400">{counts.activeCount}</span>
                  <span className="text-[11px] text-slate-400">
                    {counts.totalViewers > 0 ? `• ${counts.totalViewers} Viewer` : "bereit"}
                  </span>
                </div>
              </div>
              <Radio className={`h-4 w-4 ${counts.activeCount > 0 ? "text-emerald-400" : "text-slate-600"}`} />
            </div>

            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-slate-900/80 px-3 py-2">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Gesamt-Bitrate
                </div>
                <div className="mt-0.5 flex items-baseline gap-1.5">
                  <span className="truncate font-mono text-sm sm:text-base font-bold text-cyan-300">
                    {formatBitrate(data?.totalBitrateBps)}
                  </span>
                </div>
                {counts.totalTraffic > 0 && (
                  <div className="text-[10px] font-mono text-slate-500">
                    ∑ {formatBytes(counts.totalTraffic)}
                  </div>
                )}
              </div>
              <Gauge className="h-4 w-4 shrink-0 text-cyan-400/80" />
            </div>
          </div>

          {/* Filter Pills */}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFilter("all")}
                className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                  filter === "all"
                    ? "bg-white/15 text-white shadow-sm"
                    : "text-slate-400 hover:bg-white/5 hover:text-slate-200"
                }`}
              >
                Alle ({data?.totalCameras ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setFilter("active")}
                className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                  filter === "active"
                    ? "bg-emerald-500/20 text-emerald-200 border border-emerald-500/30"
                    : "text-slate-400 hover:bg-white/5 hover:text-slate-200"
                }`}
              >
                Live / Aufnahme ({counts.activeCount})
              </button>
              {counts.issuesCount > 0 && (
                <button
                  type="button"
                  onClick={() => setFilter("issues")}
                  className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                    filter === "issues"
                      ? "bg-rose-500/20 text-rose-200 border border-rose-500/30"
                      : "text-rose-300/80 hover:bg-rose-500/10 hover:text-rose-200"
                  }`}
                >
                  Auffällig ({counts.issuesCount})
                </button>
              )}
            </div>
            <span className="hidden sm:inline text-[10px] text-slate-500">
              Aktualisiert automatisch alle 3 Sek.
            </span>
          </div>
        </div>

        {/* Camera List (clean, fade-safe scrolling without top clipping) */}
        <div className={`${embedded ? "" : "flex-1 overflow-y-auto"} px-3.5 py-3 sm:px-5 sm:py-3.5 space-y-2`}>
          {list.controls}
          {list.rows.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-400">
              {list.searching ? "Keine passenden Kameras." : filter === "issues"
                ? "Keine Störungen – alle Kameras laufen stabil."
                : filter === "active"
                ? "Aktuell sind keine dauerhaften Streams aktiv (Standby / On Demand)."
                : "Keine Kameras konfiguriert."}
            </div>
          ) : (
            list.rows.map((cam) => {
              const hasTracks = cam.streaming.tracks.length > 0;
              return (
                <div
                  key={cam.id}
                  className={`flex flex-col gap-2.5 rounded-xl border px-3.5 py-2.5 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                    !cam.isOnline
                      ? "border-rose-500/35 bg-rose-950/20 hover:border-rose-500/50"
                      : cam.streamBroken
                      ? "border-amber-500/35 bg-amber-950/15 hover:border-amber-500/50"
                      : cam.streaming.active
                      ? "border-emerald-500/20 bg-slate-900/80 hover:border-emerald-500/35"
                      : "border-white/10 bg-slate-900/55 hover:border-white/20"
                  }`}
                >
                  {/* Left: Status Dot + Name + IP + Stability */}
                  <div className="flex items-start gap-3 min-w-0 sm:items-center">
                    <span
                      className={`mt-1.5 sm:mt-0 h-2.5 w-2.5 shrink-0 rounded-full ${
                        cam.isOnline
                          ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]"
                          : "bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.65)]"
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="truncate text-sm font-semibold text-white">
                          {cam.name}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">{cam.ip}</span>
                        {cam.group && (
                          <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] font-medium text-slate-400 border border-white/10">
                            {cam.group}
                          </span>
                        )}
                        {cam.isRecording && (
                          <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 border border-rose-500/30 px-1.5 py-0.5 text-[10px] font-bold text-rose-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-rose-400 animate-pulse" />
                            REC
                          </span>
                        )}
                        {cam.isSchedulePaused && (
                          <span
                            className="inline-flex items-center gap-1 rounded bg-sky-500/10 border border-sky-400/25 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300"
                            title="Aufnahme ist per Zeitplan konfiguriert und startet im angegebenen Zeitfenster automatisch"
                          >
                            🕒 Zeitplan {cam.scheduleWindow || "aktiv"}
                          </span>
                        )}
                      </div>

                      {cam.recordingDetail && <p className="mt-1 text-[11px] text-slate-400">{cam.recordingDetail}{cam.lastFinishedClip ? ` · Letzter fertiger Clip: ${new Date(cam.lastFinishedClip).toLocaleString("de-DE")}` : ""}</p>}
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                        {cam.isOnline ? (
                          <span>
                            24h-Stabilität:{" "}
                            <strong
                              className={
                                cam.uptimePercent >= 98
                                  ? "text-emerald-400"
                                  : cam.uptimePercent >= 90
                                  ? "text-amber-300"
                                  : "text-orange-400"
                              }
                            >
                              {cam.uptimePercent}%
                            </strong>
                          </span>
                        ) : (
                          <span className="font-semibold text-rose-400">
                            Offline ({formatLastSeenAgo(cam.lastSeen)})
                          </span>
                        )}
                        {cam.disconnects24h > 0 && (
                          <span className="font-medium text-rose-400">
                            {cam.disconnects24h} {cam.disconnects24h === 1 ? "Abbruch" : "Abbrüche"} (24h)
                          </span>
                        )}
                        {cam.pingFailures > 0 && cam.isOnline && (
                          <span className="text-amber-400">Ping-Warnung ({cam.pingFailures}/3)</span>
                        )}
                        {cam.resolution && (
                          <span className="text-slate-500">{cam.resolution}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Stream State + Codec Pills + Bitrate & Traffic + Viewers */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/5 pt-2 sm:justify-end sm:border-t-0 sm:pt-0 shrink-0">
                    <div className="flex flex-col sm:items-end gap-1">
                      <div className="flex items-center gap-1.5 text-xs">
                        {cam.streamBroken ? (
                          <>
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-400 animate-pulse" />
                            <span className="font-semibold text-amber-300" title="Aufnahme ist aktiv, aber der RTSP-Stream liefert aktuell keine Daten an MediaMTX">
                              RTSP verbindet… / Stream-Fehler
                            </span>
                          </>
                        ) : (
                          <>
                            <Radio
                              className={`h-3.5 w-3.5 ${
                                cam.streaming.active
                                  ? "text-emerald-400 animate-pulse"
                                  : "text-slate-500"
                              }`}
                            />
                            <span
                              className={`font-semibold ${
                                cam.streaming.active ? "text-emerald-300" : "text-slate-400"
                              }`}
                            >
                              {cam.streaming.active
                                ? "Live aktiv"
                                : cam.isSchedulePaused
                                ? `Pausiert bis ${cam.scheduleWindow?.split("–")[0] || "Zeitplan"}`
                                : "Standby (kein Dauerstream)"}
                            </span>
                          </>
                        )}
                      </div>

                      {hasTracks && (
                        <div className="flex flex-wrap items-center gap-1">
                          {cam.streaming.tracks.map((t, idx) => {
                            const isVideo = t.type === "video";
                            const isAudio = t.type === "audio";
                            return (
                              <span
                                key={`${t.codec}-${idx}`}
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold border ${
                                  isVideo
                                    ? "border-indigo-400/25 bg-indigo-500/15 text-indigo-200"
                                    : isAudio
                                    ? "border-cyan-400/25 bg-cyan-500/15 text-cyan-200"
                                    : "border-white/10 bg-slate-800 text-slate-300"
                                }`}
                                title={isVideo ? `Video-Codec: ${t.codec}` : isAudio ? `Audio-Codec: ${t.codec}` : t.codec}
                              >
                                {isVideo ? (
                                  <Video className="h-2.5 w-2.5 opacity-80" />
                                ) : isAudio ? (
                                  <Volume2 className="h-2.5 w-2.5 opacity-80" />
                                ) : null}
                                {t.codec}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Bitrate & Total Traffic Column */}
                    {(cam.streaming.bytesReceived > 0 || (cam.streaming.bitrateBps ?? 0) > 0) && (
                      <div className="flex items-center gap-3 sm:min-w-[105px] sm:flex-col sm:items-end sm:gap-0.5">
                        <span className="font-mono text-xs font-bold text-cyan-300">
                          {formatBitrate(cam.streaming.bitrateBps)}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400" title="Empfangene Datenmenge seit Stream-Start">
                          ∑ {formatBytes(cam.streaming.bytesReceived)}
                        </span>
                      </div>
                    )}

                    {/* Active WebRTC Viewers */}
                    {cam.streaming.readers > 0 && (
                      <div
                        className="flex items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/15 px-2 py-0.5 text-amber-300"
                        title={`${cam.streaming.readers} aktive(r) Zuschauer`}
                      >
                        <Users className="h-3 w-3" />
                        <span className="text-xs font-bold">{cam.streaming.readers}</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
