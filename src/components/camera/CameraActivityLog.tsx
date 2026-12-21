"use client";

import Link from 'next/link';
import { createPortal } from 'react-dom';
import { Maximize2 } from 'lucide-react';
import type { WallCamera } from '@/lib/cameraWall';

type LicensePlateItem = string | { plate: string; knownName?: string | null; category?: string };

export type ActivityEvent = {
  id: string;
  type: "motion" | "online" | "offline";
  cameraId: string;
  cameraName: string;
  cameraIp: string;
  timestamp: string;
  message: string;
  imageUrl?: string | null;
  objectDetections?: Array<{ className?: string; group?: string; score?: number }>;
  licensePlates?: LicensePlateItem[];
};


type Props = { cameras: WallCamera[]; activityEvents: ActivityEvent[]; activityLoading: boolean; activityType: 'all'|'motion'|'online'|'offline'; activityCameraId: string; setActivityType: (value: Props['activityType']) => void; setActivityCameraId: (value: string) => void; setActivityLogOpen: (value: boolean) => void; loadActivityLog: () => void; setSelectedSnapshot: (value: {url:string; title:string}) => void };

export function CameraActivityLog({ cameras, activityEvents, activityLoading, activityType, activityCameraId, setActivityType, setActivityCameraId, setActivityLogOpen, loadActivityLog, setSelectedSnapshot }: Props) {
  return createPortal(
        <div
          data-pull-to-refresh-ignore="true"
          className="fixed inset-0 z-[100010] flex items-center justify-center bg-black/80 px-3 pt-[max(3.5rem,calc(env(safe-area-inset-top,0px)+1rem))] pb-[max(1rem,calc(env(safe-area-inset-bottom,0px)+0.75rem))] backdrop-blur-md sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="activity-log-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setActivityLogOpen(false);
          }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setActivityLogOpen(false);
          }}
        >
          <section className="flex max-h-[82dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-950 shadow-2xl sm:max-h-[calc(100dvh-3rem)]">
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-slate-900/90 px-4 py-3.5 sm:px-5">
              <div>
                <h2 id="activity-log-title" className="text-base font-bold text-white sm:text-lg">Kamera-Protokoll</h2>
                <p className="text-[11px] text-slate-400">Online- und Offline-Wechsel der Kameras</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActivityLogOpen(false)}
                  className="inline-flex min-h-9 min-w-9 items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20 active:scale-95"
                  aria-label="Protokoll schließen"
                >
                  <span>✕</span>
                  <span>Schließen</span>
                </button>
              </div>
            </header>

            <div className="grid shrink-0 grid-cols-1 gap-2 border-b border-white/10 px-4 py-3 sm:grid-cols-[1fr_1fr_auto] sm:px-5">
              <select
                value={activityCameraId}
                onChange={(event) => setActivityCameraId(event.target.value)}
                className="glass-input rounded-lg bg-slate-900 px-3 py-2 text-xs text-white"
                aria-label="Kamera im Protokoll filtern"
              >
                <option value="">Alle Kameras</option>
                {[...cameras].sort((left, right) => left.name.localeCompare(right.name, "de", { numeric: true })).map((camera) => (
                  <option key={camera.id} value={camera.id}>{camera.name} · {camera.ip}</option>
                ))}
              </select>
              <select
                value={activityType}
                onChange={(event) => setActivityType(event.target.value as typeof activityType)}
                className="glass-input rounded-lg bg-slate-900 px-3 py-2 text-xs text-white"
                aria-label="Status im Protokoll filtern"
              >
                <option value="all">Alle Ereignisse (Bewegung & Status)</option>
                <option value="motion">⚡ Nur Bewegungen</option>
                <option value="offline">Nur Offline</option>
                <option value="online">Nur Online</option>
              </select>
              <button type="button" onClick={() => void loadActivityLog()} disabled={activityLoading} className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-50">
                {activityLoading ? "Lädt…" : "↻ Aktualisieren"}
              </button>
            </div>

            <div className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain p-3 sm:p-5">
              {activityEvents.length === 0 && !activityLoading ? (
                <div className="rounded-xl border border-dashed border-white/15 px-5 py-10 text-center text-sm text-slate-400">
                  Für diesen Filter sind noch keine Einträge gespeichert.
                </div>
              ) : (
                <div className="space-y-2">
                  {activityEvents.map((event) => {
                    const appearance = event.type === "motion"
                      ? { icon: "⚡", label: "Bewegung", color: "border-amber-500/35 bg-amber-500/15 text-amber-300" }
                      : event.type === "offline"
                        ? { icon: "●", label: "Offline", color: "border-rose-500/25 bg-rose-500/10 text-rose-300" }
                        : { icon: "●", label: "Online", color: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300" };
                    return (
                      <article key={event.id} className="grid gap-2.5 rounded-xl border border-white/10 bg-white/[0.025] p-3 sm:grid-cols-[auto_1fr_auto_auto] sm:items-center">
                        <span className={`inline-flex w-fit items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-bold ${appearance.color}`}>
                          {appearance.icon} {appearance.label}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-white">{event.cameraName}</div>
                          <div className="truncate text-[11px] text-slate-400">{event.cameraIp} · {event.message}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {event.imageUrl ? (
                            <button
                              type="button"
                              onClick={() => setSelectedSnapshot({ url: event.imageUrl!, title: `${event.cameraName} · ${event.message}` })}
                              className="group relative h-11 w-16 shrink-0 overflow-hidden rounded-lg border border-slate-700/80 bg-black/60 shadow transition hover:border-red-500"
                              title="Schnappschuss vergrößern"
                            >
                              <img
                                src={event.imageUrl}
                                alt="Schnappschuss"
                                className="h-full w-full object-cover transition duration-150 group-hover:scale-105"
                              />
                              <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 group-hover:opacity-100 transition">
                                <Maximize2 className="h-3.5 w-3.5 text-white drop-shadow" />
                              </div>
                            </button>
                          ) : null}
                          {event.type === "motion" && (
                            <Link
                              href={`/wiedergabe?cameraId=${encodeURIComponent(event.cameraId)}`}
                              onClick={() => setActivityLogOpen(false)}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 transition"
                              title="Zur Wiedergabe dieser Kamera springen"
                            >
                              ▶ Video
                            </Link>
                          )}
                        </div>
                        <time className="whitespace-nowrap font-mono text-[11px] text-slate-400" dateTime={event.timestamp}>
                          {new Date(event.timestamp).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "medium" })}
                        </time>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>

            <footer className="shrink-0 border-t border-white/10 bg-slate-900/90 p-3 sm:hidden">
              <button
                type="button"
                onClick={() => setActivityLogOpen(false)}
                className="w-full rounded-xl border border-white/15 bg-white/10 py-2.5 text-xs font-bold text-white transition hover:bg-white/20 active:scale-[0.99]"
              >
                Protokoll schließen
              </button>
            </footer>
          </section>
        </div>, document.body);
}
