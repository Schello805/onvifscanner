"use client";

import { RESOURCE_HISTORY_MS, resourceLineSegments, type ResourcePoint } from "@/lib/resourceHistory";

export function ResourceHistoryChart({ points, now, backgroundCollection = false }: { points: ResourcePoint[]; now: number; backgroundCollection?: boolean }) {
  const start = now - RESOURCE_HISTORY_MS;
  const visible = points.filter(point => point.timestamp >= start && point.timestamp <= now);
  const maximum = Math.max(100, Math.ceil(Math.max(0, ...visible.flatMap(point => [point.cpu || 0, point.ram || 0])) / 50) * 50);
  const latest = visible[visible.length - 1];
  return <div className="space-y-3 rounded-xl border border-slate-700/70 bg-slate-950/40 p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold text-slate-100">Verlauf · letzte 30 Minuten</h3>
      <div className="flex gap-4 text-xs"><span className="text-cyan-300">● CPU (App)</span><span className="text-violet-300">● RAM (App-RSS)</span></div>
    </div>
    <div className="relative pl-10">
      <div aria-hidden="true" className="pointer-events-none absolute bottom-6 left-0 top-0 flex flex-col justify-between text-[11px] tabular-nums text-slate-400"><span>{maximum}%</span><span>{Math.round(maximum / 2)}%</span><span>0%</span></div>
    <svg viewBox="44 12 652 156" preserveAspectRatio="none" className="h-36 w-full overflow-visible sm:h-48" role="img" aria-label="CPU- und RAM-Verlauf der App-Prozesse über 30 Minuten">
      <title>CPU- und RAM-Verlauf der App-Prozesse über 30 Minuten</title>
      <desc>{backgroundCollection ? "Servermessung alle fünf Sekunden, unabhängig von geöffneten Browsern." : "Messung bei sichtbarer Ressourcenansicht."} Zeiträume ohne Messung bleiben leer.</desc>
      {[0, 0.5, 1].map(fraction => <g key={fraction}>
        <line x1="44" x2="696" y1={160 - fraction * 140} y2={160 - fraction * 140} stroke="#334155" strokeDasharray="3 5" />
      </g>)}
      {(["cpu", "ram"] as const).map(metric => <g key={metric}>
        {resourceLineSegments(visible, metric, start, now, maximum).map((segment, index) => <path key={index} data-series={metric} d={segment} fill="none" stroke={metric === "cpu" ? "#22d3ee" : "#c4b5fd"} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />)}
        {latest?.[metric] !== null && latest?.[metric] !== undefined && <circle cx={44 + (latest.timestamp - start) / RESOURCE_HISTORY_MS * 652} cy={160 - latest[metric]! / maximum * 140} r="3" fill={metric === "cpu" ? "#22d3ee" : "#c4b5fd"} />}
      </g>)}
    </svg>
      <div aria-hidden="true" className="mt-2 flex justify-between text-[11px] text-slate-400"><span>−30 Min.</span><span>−15 Min.</span><span>Jetzt</span></div>
    </div>
    <p className="text-xs text-slate-400">Summe der erfassten App-Prozesse, nicht die gesamte Serverlast. Neue Prozesse haben zunächst keinen CPU-Messwert; sehr kurzlebige Prozesse können fehlen. {backgroundCollection ? "Der Server sammelt unabhängig vom Browser und speichert die letzten 30 Minuten lokal. Bei einem Serverneustart kann die letzte halbe Minute fehlen." : "Ohne Hintergrunddienst wird nur bei geöffneter Ansicht gemessen und nicht dauerhaft gespeichert."} Messpausen bleiben als Lücken sichtbar.</p>
    {!visible.length && <p role="status" className="text-slate-400">Der Verlauf baut sich mit den nächsten Messungen auf.</p>}
  </div>;
}
