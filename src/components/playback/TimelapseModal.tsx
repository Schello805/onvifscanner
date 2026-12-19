"use client";

import { useEffect, useRef, useState } from "react";
import { Clapperboard, Download, RefreshCw, X } from "lucide-react";
import type { CameraSimple } from "./playbackTypes";
import { getTodayStr } from "./playbackUtils";

type TimelapseModalProps = {
  open: boolean;
  onClose: () => void;
  cameras: CameraSimple[];
  defaultCameraId: string;
  defaultDate: string;
};

type JobStatus = {
  jobId: string;
  status: "running" | "encoding" | "ready" | "error" | "canceled";
  percent: number;
  message: string;
  extractedFrames: number;
  totalFrames: number;
  sizeBytes?: number;
  error?: string;
  downloadUrl?: string | null;
};

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function TimelapseModal({
  open,
  onClose,
  cameras,
  defaultCameraId,
  defaultDate,
}: TimelapseModalProps) {
  const [cameraId, setCameraId] = useState(defaultCameraId || cameras[0]?.id || "");
  const [date, setDate] = useState(defaultDate || getTodayStr());
  const [fromTime, setFromTime] = useState("06:00");
  const [toTime, setToTime] = useState("20:00");
  const [durationSeconds, setDurationSeconds] = useState<15 | 30 | 60>(30);
  const [width, setWidth] = useState<1280 | 1920>(1280);
  const [starting, setStarting] = useState(false);
  const [job, setJob] = useState<JobStatus | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      if (defaultCameraId) setCameraId(defaultCameraId);
      else if (!cameraId && cameras[0]?.id) setCameraId(cameras[0].id);
      if (defaultDate) setDate(defaultDate);
    }
  }, [open, defaultCameraId, defaultDate, cameras, cameraId]);

  useEffect(() => {
    if (!job || (job.status !== "running" && job.status !== "encoding")) {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
      return;
    }

    const poll = async () => {
      try {
        const res = await fetch(
          `/api/nvr/recordings/timelapse?jobId=${encodeURIComponent(job.jobId)}`,
          { cache: "no-store" }
        );
        if (!res.ok) return;
        const data = (await res.json()) as JobStatus;
        setJob(data);
      } catch {}
    };

    pollRef.current = window.setInterval(() => void poll(), 900);
    return () => {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [job?.jobId, job?.status]);

  if (!open) return null;

  const isBusy = starting || job?.status === "running" || job?.status === "encoding";

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    setJob(null);
    setStarting(true);
    try {
      const res = await fetch("/api/nvr/recordings/timelapse", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cameraId,
          date,
          fromTime,
          toTime,
          durationSeconds,
          width,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.jobId) {
        setErrorMsg(data?.error || "Zeitraffer konnte nicht gestartet werden.");
        return;
      }
      setJob({
        jobId: data.jobId,
        status: "running",
        percent: 3,
        message: `Extrahiere Keyframes (0 / ${data.totalFrames})…`,
        extractedFrames: 0,
        totalFrames: data.totalFrames || 600,
      });
    } catch {
      setErrorMsg("Server nicht erreichbar.");
    } finally {
      setStarting(false);
    }
  };

  const handleCancel = async () => {
    if (!job?.jobId) return;
    await fetch(`/api/nvr/recordings/timelapse?jobId=${encodeURIComponent(job.jobId)}`, {
      method: "DELETE",
    }).catch(() => undefined);
    setJob(null);
  };

  return (
    <div
      className="fixed inset-0 z-[100020] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-white/15 bg-slate-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/10 bg-slate-900/90 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/20 text-amber-300">
              <Clapperboard className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Tages-Zeitraffer erstellen</h2>
              <p className="text-[11px] text-slate-400">
                Schneller Keyframe-Export aus vorhandenen Aufnahmen
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            aria-label="Schließen"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleStart} className="space-y-3.5 p-4 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="font-semibold text-slate-300">Kamera</span>
              <select
                value={cameraId}
                onChange={(e) => setCameraId(e.target.value)}
                disabled={isBusy}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
              >
                {cameras.map((cam) => (
                  <option key={cam.id} value={cam.id}>
                    {cam.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-semibold text-slate-300">Datum</span>
              <input
                type="date"
                value={date}
                max={getTodayStr()}
                onChange={(e) => setDate(e.target.value)}
                disabled={isBusy}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-xs text-white focus:border-amber-400 focus:outline-none"
              />
            </label>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-semibold text-slate-300">Zeitraum</span>
              <div className="flex flex-wrap gap-1">
                {[
                  { label: "Tag (06–20)", from: "06:00", to: "20:00" },
                  { label: "24h", from: "00:00", to: "23:59" },
                  { label: "Nacht (22–06)", from: "00:00", to: "06:00" },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setFromTime(preset.from);
                      setToTime(preset.to);
                    }}
                    className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-white/15 hover:text-white"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input
                type="time"
                value={fromTime}
                onChange={(e) => setFromTime(e.target.value)}
                disabled={isBusy}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-xs text-white focus:border-amber-400 focus:outline-none"
              />
              <input
                type="time"
                value={toTime}
                onChange={(e) => setToTime(e.target.value)}
                disabled={isBusy}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-xs text-white focus:border-amber-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <span className="font-semibold text-slate-300">Zieldauer</span>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5">
                {([15, 30, 60] as const).map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    disabled={isBusy}
                    onClick={() => setDurationSeconds(sec)}
                    className={`rounded-md py-1.5 font-mono text-xs font-bold transition ${
                      durationSeconds === sec
                        ? "bg-amber-500 text-slate-950"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <span className="font-semibold text-slate-300">Auflösung</span>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5">
                {([
                  { w: 1280 as const, label: "720p" },
                  { w: 1920 as const, label: "1080p" },
                ]).map((opt) => (
                  <button
                    key={opt.w}
                    type="button"
                    disabled={isBusy}
                    onClick={() => setWidth(opt.w)}
                    className={`rounded-md py-1.5 font-mono text-xs font-bold transition ${
                      width === opt.w
                        ? "bg-amber-500 text-slate-950"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-rose-200">
              {errorMsg}
            </div>
          )}

          {job && (
            <div className="space-y-2.5 rounded-xl border border-white/10 bg-slate-900/80 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                  {(job.status === "running" || job.status === "encoding") && (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  )}
                  <span>{job.message}</span>
                </span>
                <span className="font-mono font-bold text-amber-300">{job.percent}%</span>
              </div>

              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    job.status === "error"
                      ? "bg-rose-500"
                      : job.status === "ready"
                      ? "bg-emerald-400"
                      : "bg-amber-400"
                  }`}
                  style={{ width: `${Math.max(3, job.percent)}%` }}
                />
              </div>

              {job.status === "ready" && job.downloadUrl && (
                <div className="space-y-2 pt-1">
                  <video
                    src={job.downloadUrl}
                    controls
                    playsInline
                    className="aspect-video w-full rounded-lg border border-white/10 bg-black"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400">
                      Fertige MP4-Datei {job.sizeBytes ? `(${formatBytes(job.sizeBytes)})` : ""}
                    </span>
                    <a
                      href={job.downloadUrl}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 transition"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>MP4 herunterladen</span>
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            {isBusy ? (
              <button
                type="button"
                onClick={() => void handleCancel()}
                className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
              >
                Abbrechen
              </button>
            ) : (
              <button
                type="submit"
                disabled={!cameraId || !date}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40 transition"
              >
                <Clapperboard className="h-3.5 w-3.5" />
                <span>Zeitraffer erstellen</span>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
