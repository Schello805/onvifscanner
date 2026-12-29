"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Pins } from "@/lib/cameraLinks";
import { ChevronDown, ChevronUp, Film, Layers, Play, Zap } from "lucide-react";
import { EpisodeStoryModal } from "@/components/camera/EpisodeStoryModal";
import { prewarmEpisode } from "@/lib/episodePreload";
import {
  buildPlaybackDeepLink,
  groupMotionEpisodes,
  type EpisodeEventInput,
  type MotionEpisode,
} from "@/lib/episodes";

const COLLAPSE_STORAGE_KEY = "onvifscanner.recent-events-collapsed.v1";

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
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

type RecentEventsStripProps = {
  hidden?: boolean;
  onOpenFullLog?: () => void;
};

export function RecentEventsStrip({ hidden = false, onOpenFullLog }: RecentEventsStripProps) {
  const [events, setEvents] = useState<EpisodeEventInput[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<"episodes" | "single">("episodes");
  const [collapsed, setCollapsed] = useState(false);
  const [pins,setPins] = useState<Pins>({});
  const [selectedEpisode, setSelectedEpisode] = useState<MotionEpisode | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(COLLAPSE_STORAGE_KEY);
      if (saved === "1") setCollapsed(true);
    } catch {}
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(COLLAPSE_STORAGE_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  };

  const fetchRecent = useCallback(async () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    try {
      void fetch("/api/nvr/floorplan",{cache:"no-store"})
        .then(response=>response.ok ? response.json() : null)
        .then(plan=>{if(plan?.pins) setPins(plan.pins);})
        .catch(()=>{});
      const res = await fetch("/api/activity-log?type=motion&limit=80", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (Array.isArray(data?.events)) {
        setEvents(data.events);
      }
    } catch {
      // silent background refresh
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (hidden) return;
    void fetchRecent();
    const timer = window.setInterval(() => void fetchRecent(), 30_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchRecent();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [fetchRecent, hidden]);

  const episodes = useMemo(() => groupMotionEpisodes(events, 150_000, pins).slice(0, 16), [events,pins]);
  const singleEvents = useMemo(() => events.slice(0, 18), [events]);

  if (hidden || (!loading && events.length === 0)) return null;

  return (
    <section
      aria-label="Letzte Ereignisse und Episoden"
      className="mb-3 rounded-xl border border-white/10 bg-slate-900/75 px-3 py-2 shadow-lg backdrop-blur-md"
    >
      {/* Strip Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={toggleCollapsed}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-white hover:text-amber-300 transition"
          >
            <Zap className="h-3.5 w-3.5 text-amber-400 fill-amber-400 shrink-0" />
            <span>Letzte Ereignisse</span>
            <span className="rounded-full bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.2 font-mono text-[10px] text-amber-300">
              {mode === "episodes" ? episodes.length : singleEvents.length}
            </span>
            {collapsed ? (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
            )}
          </button>

          {!collapsed && (
            <div className="inline-flex items-center rounded-lg border border-white/10 bg-slate-950/80 p-0.5 text-[10px] font-semibold">
              <button
                type="button"
                onClick={() => setMode("episodes")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                  mode === "episodes"
                    ? "bg-amber-500 text-slate-950 font-bold"
                    : "text-slate-400 hover:text-white"
                }`}
                title="Zusammenhängende Bewegungen über mehrere Kameras bündeln"
              >
                <Layers className="h-2.5 w-2.5" />
                <span>Episoden</span>
              </button>
              <button
                type="button"
                onClick={() => setMode("single")}
                className={`rounded px-2 py-0.5 transition ${
                  mode === "single"
                    ? "bg-amber-500 text-slate-950 font-bold"
                    : "text-slate-400 hover:text-white"
                }`}
                title="Jede einzelne Bewegung separat anzeigen"
              >
                Einzeln
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {onOpenFullLog && (
            <button
              type="button"
              onClick={onOpenFullLog}
              className="text-[11px] font-medium text-slate-400 hover:text-white transition"
            >
              Alle im Protokoll →
            </button>
          )}
        </div>
      </div>

      {/* Horizontal Scrollable Cards */}
      {!collapsed && (
        <div className="mt-2 flex gap-2.5 overflow-x-auto pb-1.5 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-transparent">
          {loading && events.length === 0 ? (
            Array.from({ length: 4 }).map((_, idx) => (
              <div
                key={idx}
                className="h-[132px] sm:h-[150px] w-[232px] sm:w-[268px] shrink-0 animate-pulse rounded-xl border border-white/10 bg-slate-800/60"
              />
            ))
          ) : mode === "episodes" ? (
            episodes.map((ep) => {
              const deepLink = buildPlaybackDeepLink(ep.primaryCameraId, ep.startedAt);
              const isMulti = ep.eventCount > 1;
              const startClock = formatClock(ep.startedAt);
              const endClock = formatClock(ep.endedAt);
              const timeLabel =
                startClock === endClock ? `${startClock} Uhr` : `${startClock}–${endClock}`;

              const cardInner = (
                <div className="relative aspect-video w-full overflow-hidden bg-slate-950">
                  {ep.coverImageUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={ep.coverImageUrl}
                      alt={ep.routeLabel}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-200 group-hover/ep:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-600">
                      <Film className="h-8 w-8" />
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-black/20" />

                  {/* Top-left time */}
                  <span className="absolute left-2 top-2 rounded-md bg-black/75 px-2 py-0.5 font-mono text-[11px] font-bold text-white backdrop-blur-sm border border-white/10">
                    {formatDayShort(ep.startedAt) !== "Heute"
                      ? `${formatDayShort(ep.startedAt)} · `
                      : ""}
                    {timeLabel}
                  </span>

                  {/* Top-right event count for grouped episodes */}
                  {isMulti && (
                    <span
                      className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-amber-500 px-1.5 py-0.5 font-mono text-[11px] font-extrabold text-slate-950 shadow"
                      title={`${ep.eventCount} zusammengefasste Clips in dieser Episode`}
                    >
                      <Layers className="h-3 w-3" />
                      {ep.eventCount}
                    </span>
                  )}

                  {/* Bottom overlay: detected object/plate badges + camera route */}
                  <div className="absolute inset-x-0 bottom-0 flex flex-col gap-1 px-2.5 pb-2 pt-4">
                    {ep.labels.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {ep.labels.slice(0, 2).map((lbl) => (
                          <span
                            key={lbl}
                            className="truncate max-w-[140px] rounded bg-sky-400/90 px-1.5 py-0.5 text-[10px] font-bold text-slate-950 shadow-sm"
                          >
                            {lbl}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-bold text-white drop-shadow">
                        {ep.routeLabel}
                      </span>
                      <Play className="h-3.5 w-3.5 shrink-0 text-amber-400 fill-amber-400/80 opacity-85 group-hover/ep:opacity-100 group-hover/ep:scale-110 transition" />
                    </div>
                  </div>
                </div>
              );

              if (isMulti) {
                return (
                  <button
                    key={ep.id}
                    type="button"
                    onClick={() => setSelectedEpisode(ep)}
                    onMouseEnter={() => void prewarmEpisode(ep)}
                    onTouchStart={() => void prewarmEpisode(ep)}
                    onFocus={() => void prewarmEpisode(ep)}
                    className="group/ep flex w-[232px] sm:w-[268px] shrink-0 flex-col overflow-hidden rounded-xl border border-white/15 bg-slate-950 text-left shadow-md transition hover:border-amber-400/70"
                    title={`${ep.routeLabel} (${ep.eventCount} Ereignisse) – klicken für Story-Player`}
                  >
                    {cardInner}
                  </button>
                );
              }

              return (
                <Link
                  key={ep.id}
                  href={deepLink}
                  className="group/ep flex w-[232px] sm:w-[268px] shrink-0 flex-col overflow-hidden rounded-xl border border-white/15 bg-slate-950 text-left shadow-md transition hover:border-amber-400/70"
                  title={`${ep.routeLabel} um ${startClock} Uhr in der Wiedergabe öffnen`}
                >
                  {cardInner}
                </Link>
              );
            })
          ) : (
            singleEvents.map((ev) => (
              <Link
                key={ev.id}
                href={buildPlaybackDeepLink(ev.cameraId, ev.timestamp)}
                className="group/ep flex w-[232px] sm:w-[268px] shrink-0 flex-col overflow-hidden rounded-xl border border-white/15 bg-slate-950 text-left shadow-md transition hover:border-amber-400/70"
                title={`${ev.cameraName} · ${ev.message || "Bewegung"} – direkt in Wiedergabe öffnen`}
              >
                <div className="relative aspect-video w-full overflow-hidden bg-slate-950">
                  {ev.imageUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={ev.imageUrl}
                      alt={ev.cameraName}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-200 group-hover/ep:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-600">
                      <Film className="h-8 w-8" />
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-black/20" />
                  <span className="absolute left-2 top-2 rounded-md bg-black/75 px-2 py-0.5 font-mono text-[11px] font-bold text-white backdrop-blur-sm border border-white/10">
                    {formatClock(ev.timestamp)} Uhr
                  </span>
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-1.5 px-2.5 pb-2 pt-4">
                    <span className="truncate text-xs font-bold text-white drop-shadow">
                      {ev.cameraName}
                    </span>
                    <Play className="h-3.5 w-3.5 shrink-0 text-amber-400 fill-amber-400/80 opacity-85 group-hover/ep:opacity-100 group-hover/ep:scale-110 transition" />
                  </div>
                </div>
              </Link>
            ))
          )}
        </div>
      )}

      {/* Episode Story Player Modal (rendered via portal above header & monitors) */}
      {selectedEpisode && (
        <EpisodeStoryModal
          episode={selectedEpisode}
          onClose={() => setSelectedEpisode(null)}
        />
      )}
    </section>
  );
}
