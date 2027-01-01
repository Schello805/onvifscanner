"use client";

import { useEffect, useState } from "react";
import type { ResourceSnapshot } from "@/lib/resourceUsage";
import { appendResourceSample, normalizeResourceHistory, RESOURCE_INTERVAL_MS, type ResourcePoint } from "@/lib/resourceHistory";
import { ResourceHistoryChart } from "./ResourceHistoryChart";
import { useListTools } from "../settings/useListTools";

type PlaybackSample = { at: number; ms: number; bytes: number; diskMs: number; status: string };

function UsageBar({ label, value }: { label: string; value: number | null }) {
  return <div className="flex items-center gap-2">
    <span className="w-9">{label}</span>
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : Math.min(100, value)} className="h-2 flex-1 overflow-hidden rounded bg-slate-800">
      <div className={`h-full ${value !== null && value >= 80 ? "bg-red-400" : value !== null && value > 50 ? "bg-orange-400" : "bg-emerald-400"}`} style={{ width: `${Math.min(100, value || 0)}%` }} />
    </div>
    <span className="w-16 text-right tabular-nums">{value === null ? "Misst …" : `${value.toFixed(1)}%`}</span>
  </div>;
}

export function ResourceBreakdown({ active }: { active: boolean }) {
  const [snapshot, setSnapshot] = useState<(ResourceSnapshot & {
    playlist?: PlaybackSample;
    segment?: PlaybackSample;
    pressure?: { startedAt: number; active: boolean; count: number; queueSize: number; cameras: { id: string; at: number }[] };
  }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [history, setHistory] = useState<ResourcePoint[]>([]);
  const [now, setNow] = useState(0);
  useEffect(() => { setNow(Date.now()); }, []);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let pending = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (document.hidden || pending) return;
      setNow(Date.now());
      pending = true;
      controller = new AbortController();
      const deadline = window.setTimeout(() => controller?.abort(), 4000);
      try {
        const response = await fetch("/api/system/resources", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Unavailable");
        const data = await response.json() as ResourceSnapshot;
        if (!disposed) {
          const receivedAt = Date.now();
          setSnapshot(data); setFailed(Boolean(data.samplingError)); setNow(receivedAt);
          setHistory(previous => data.backgroundCollection ? normalizeResourceHistory(data.history, receivedAt) : appendResourceSample(previous, data, receivedAt));
        }
      } catch { if (!disposed) setFailed(true); }
      finally { window.clearTimeout(deadline); pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), RESOURCE_INTERVAL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => { disposed = true; controller?.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [active]);
  const groups = useListTools(snapshot?.groups || [], {
    CPU: group => group.cpuPercent, RAM: group => group.ramBytes, Prozesse: group => group.processes, Aufgabe: group => group.label,
  }, group => [group.label, group.processes ? "Aktiv" : "Pausiert"], true);
  const pressure = snapshot?.pressure;
  return <section aria-label="Ressourcen nach Aufgabe" className="space-y-3">
    {pressure && <section className={`space-y-2 rounded-xl border p-3 ${pressure.active ? "border-amber-500/60 bg-amber-950/30" : "border-slate-700 bg-slate-950/40"}`}>
      <strong>Aufnahmepuffer · {pressure.queueSize} Einträge</strong>
      <p>{pressure.count} Überlaufmeldungen seit {new Date(pressure.startedAt).toLocaleString("de-DE")}</p>
      {pressure.active && <p role="status" className="text-amber-300">Schreibrückstau erkannt. Hintergrundprüfungen sind reduziert. Aufnahmelücken möglich.</p>}
      {pressure.cameras.length > 0 && <details>
        <summary className="cursor-pointer text-cyan-300">Betroffene Kameras · letzte Meldung</summary>
        {pressure.cameras.map(camera => <div key={camera.id} className="flex flex-wrap justify-between gap-2 py-1"><span>{camera.id}</span><span>{new Date(camera.at).toLocaleString("de-DE")}</span></div>)}
      </details>}
    </section>}
    <p>{snapshot?.mode === "separate" ? "Aufnahme-Dienst getrennt vom Webserver" : snapshot?.mode === "combined" ? "Webserver und Analyse laufen gemeinsam" : "Capture-Trennung nicht nachgewiesen"}</p>
    {failed && <p role="status" className="text-amber-300">Messung nicht aktuell; letzte Werte bleiben sichtbar.</p>}
    {snapshot?.persistenceError && <p role="status" className="text-amber-300">Verlauf derzeit nur im Server-Arbeitsspeicher: Lokale Speicherung fehlgeschlagen. Dateirechte und freien Speicher im App-Datenverzeichnis prüfen.</p>}
    {!snapshot && !failed && <p>Messung wird geladen …</p>}
    {now > 0 && <ResourceHistoryChart points={history} now={now} backgroundCollection={snapshot?.backgroundCollection} />}
    <section className="space-y-2 rounded-xl border border-slate-700 bg-slate-950/40 p-3">
      <strong>Wiedergabe · letzte Serveranfragen</strong>
      <div className="grid gap-3 sm:grid-cols-2">
        {(["playlist", "segment"] as const).map(kind => {
          const sample = snapshot?.[kind];
          return <div key={kind} className="rounded-lg bg-slate-800/60 p-3">
            <div className="text-slate-300">{kind === "playlist" ? "Videoliste" : "Videosegment"}</div>
            {sample ? <>
              <div className="my-1 flex flex-wrap items-baseline gap-2">
                <strong className={sample.ms > 2000 ? "text-lg text-amber-300" : "text-lg text-cyan-300"}>{sample.ms} ms</strong>
                <span>{sample.status}</span>
              </div>
              <div className="text-slate-400">{new Date(sample.at).toLocaleString("de-DE")}
                {sample.bytes > 0 && <> · {(sample.bytes / 1048576).toFixed(1)} MiB · Cache-Lesen {sample.diskMs} ms</>}
              </div>
            </> : <p className="text-slate-400">Noch keine Messung</p>}
          </div>;
        })}
      </div>
    </section>
    {groups.controls}
    {groups.searching && !groups.rows.length && <p>Keine passenden Aufgaben.</p>}
    {groups.rows.map(group => <div key={group.id} data-resource-group={group.id} className="space-y-2 rounded border border-slate-700 p-3">
      <strong>{group.label}</strong><span> · {group.processes} Prozess(e) · {(group.ramBytes / 1048576).toFixed(1)} MiB RSS</span>
      <UsageBar label="CPU" value={group.cpuPercent} /><UsageBar label="RAM" value={group.ramPercent} />
      {group.processes === 0 && <p className="text-slate-400">In dieser Stichprobe kein aktiver Prozess erfasst. Kurze Hilfsaufträge können zwischen den Messungen liegen.{group.id === "images" ? " Das bedeutet nicht, dass die Bildanalyse gestoppt ist; Arbeit im Node-Prozess wird dort mitgezählt." : ""}</p>}
      {group.measuring && <p>Neue Prozesse: CPU-Messung ab dem nächsten Intervall.</p>}
    </div>)}
    {snapshot?.notes.map(note => <p key={note} className="text-slate-400">{note}</p>)}
    {snapshot && <p className="text-slate-400">Stand: {new Date(snapshot.sampledAt).toLocaleTimeString("de-DE")} · {snapshot.backgroundCollection ? "Servermessung alle 5 Sekunden, auch bei geschlossener Seite. Anzeige alle 5 Sekunden aktualisiert." : "Hintergrundmessung nicht aktiv. Nur Abrufmessung; für dauerhafte Erfassung die App über npm start starten."}</p>}
  </section>;
}
