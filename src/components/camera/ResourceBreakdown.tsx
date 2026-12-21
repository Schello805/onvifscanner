"use client";

import { useEffect, useState } from "react";
import type { ResourceSnapshot } from "@/lib/resourceUsage";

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
  const [snapshot, setSnapshot] = useState<ResourceSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let pending = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (document.hidden || pending) return;
      pending = true;
      controller = new AbortController();
      const deadline = window.setTimeout(() => controller?.abort(), 4000);
      try {
        const response = await fetch("/api/system/resources", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Unavailable");
        const data = await response.json() as ResourceSnapshot;
        if (!disposed) { setSnapshot(data); setFailed(false); }
      } catch { if (!disposed) setFailed(true); }
      finally { window.clearTimeout(deadline); pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => { disposed = true; controller?.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [active]);
  return <section aria-label="Ressourcen nach Aufgabe" className="space-y-3">
    <p>{snapshot?.mode === "separate" ? "Aufnahme-Dienst getrennt vom Webserver" : snapshot?.mode === "combined" ? "Webserver und Analyse laufen gemeinsam" : "Capture-Trennung nicht nachgewiesen"}</p>
    {failed && <p role="status" className="text-amber-300">Messung nicht aktuell; letzte Werte bleiben sichtbar.</p>}
    {!snapshot && !failed && <p>Messung wird geladen …</p>}
    {snapshot?.groups.map(group => <div key={group.id} className="space-y-2 rounded border border-slate-700 p-3">
      <strong>{group.label}</strong><span> · {group.processes} Prozess(e) · {(group.ramBytes / 1048576).toFixed(1)} MiB RSS</span>
      <UsageBar label="CPU" value={group.cpuPercent} /><UsageBar label="RAM" value={group.ramPercent} />
      {group.measuring && <p>Neue Prozesse: CPU-Messung ab dem nächsten Intervall.</p>}
    </div>)}
    {snapshot?.notes.map(note => <p key={note} className="text-slate-400">{note}</p>)}
    {snapshot && <p className="text-slate-400">Stand: {new Date(snapshot.sampledAt).toLocaleTimeString("de-DE")} · Aktualisierung nur bei geöffneter Ansicht.</p>}
  </section>;
}
