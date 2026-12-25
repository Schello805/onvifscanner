"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ArrowRight } from "lucide-react";
const { storageReserveApplies } = require("../../../scripts/storage-reserve-policy");

export type StorageInsightTarget = {
  id: string; name: string; enabled: boolean; minFreeSpaceGb: number; alertsEnabled?: boolean; reserveApplies?: boolean;
  assignedCameras?: Array<{ id: string; name: string; isRecording: boolean }>;
  defaultCameras?: Array<{ id: string; name: string; isRecording: boolean }>;
  stats: { isOnline: boolean; writable: boolean; volumeId?: string; totalBytes: number; freeBytes: number; usagePercent: number; cameraUsage?: Array<{ cameraId: string; bytes: number; files: number; last24hBytes: number }> };
  telemetry?: { checkedAt: number; state: string; history: Array<{ timestamp: number; usedPercent: number | null }> } | null;
};

export function storageBytes(bytes: number) {
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes < 1024 ** 4) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
}

export function summarizeStorage(targets: StorageInsightTarget[]) {
  const volumes = new Map<string, StorageInsightTarget>();
  const writing = new Set<string>();
  for (const target of targets) {
    if (target.enabled && target.stats.isOnline && target.stats.totalBytes > 0) volumes.set(target.stats.volumeId || target.id, target);
    for (const camera of [...(target.assignedCameras || []), ...(target.defaultCameras || [])]) if (camera.isRecording) writing.add(camera.id);
  }
  return {
    free: [...volumes.values()].reduce((sum, target) => sum + target.stats.freeBytes, 0), volumes: volumes.size,
    ready: targets.filter(target => target.enabled && target.stats.isOnline && target.stats.writable).length,
    writing: writing.size,
    problems: storageIssues(targets).length,
  };
}

export function storageIssues(targets: StorageInsightTarget[]) {
  return targets.flatMap(target => {
    if (!target.enabled) return [];
    const reasons: string[] = [];
    if (!target.stats.isOnline) reasons.push('Speicher nicht erreichbar oder nicht eingehängt. Verbindung und Mount prüfen.');
    else {
      if (!target.stats.writable) reasons.push('error' in target.stats && typeof target.stats.error === 'string' ? target.stats.error : 'Keine Schreibrechte. Berechtigungen oder Schreibschutz prüfen.');
      if (target.stats.usagePercent >= 85) reasons.push(`Belegung ${target.stats.usagePercent}%: Die Warnschwelle von 85% ist erreicht.`);
      if (storageReserveApplies(target) && target.stats.freeBytes < target.minFreeSpaceGb * 1024 ** 3) reasons.push(`${storageBytes(target.stats.freeBytes)} frei – weniger als der eingestellte Puffer von ${storageBytes(target.minFreeSpaceGb * 1024 ** 3)}. Platz schaffen oder den Puffer in den Speicher-Einstellungen prüfen.`);
    }
    return reasons.length ? [{ id: target.id, name: target.name, reasons }] : [];
  });
}

export function StorageOverview({ targets }: { targets: StorageInsightTarget[] }) {
  const summary = summarizeStorage(targets);
  const issues = storageIssues(targets);
  const [issuesOpen, setIssuesOpen] = useState(false);
  return <section aria-label="Speicherübersicht" className="space-y-3">
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
    {[["Freier Platz", summary.volumes ? storageBytes(summary.free) : "—", `${summary.volumes} erreichbare Dateisysteme; doppelte Pfade nicht mehrfach gezählt`], ["Speicherziele bereit", `${summary.ready} / ${targets.length}`, "Aktiv, erreichbar und beschreibbar"], ["Schreibende Kameras", summary.writing, "Aktueller Dateiwachstumsnachweis, nicht nur aktiviert"]].map(([label, value, detail]) => <div key={label} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3 sm:p-4"><p className="text-xs text-slate-400">{label}</p><p className="mt-2 text-2xl font-bold tabular-nums text-cyan-200">{value}</p><p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-500 sm:line-clamp-none" title={String(detail)}>{detail}</p></div>)}
    <button type="button" aria-expanded={issuesOpen} aria-controls="storage-issues" onClick={() => setIssuesOpen(value => !value)} className={`group rounded-2xl border bg-slate-900/70 p-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 sm:p-4 ${issues.length ? 'border-amber-500/30 hover:border-amber-400 hover:bg-amber-500/10' : 'border-slate-800 hover:border-cyan-500/50'}`}>
      <span className="block text-xs text-slate-400">Hinweise</span><span className={`mt-2 block text-2xl font-bold tabular-nums ${issues.length ? 'text-amber-300' : 'text-cyan-200'}`}>{summary.problems}</span>
      <span className="mt-1 flex min-h-6 items-center justify-between gap-2 text-xs font-medium text-slate-200">{issuesOpen ? 'Hinweise schließen' : 'Hinweise ansehen'}<ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${issuesOpen ? 'rotate-180' : ''}`} /></span>
    </button>
    </div>
    {issuesOpen && <section id="storage-issues" aria-label="Speicherhinweise" className="space-y-3 rounded-2xl border border-amber-500/25 bg-slate-900/70 p-4">
      <h2 className="text-sm font-semibold text-slate-100">{issues.length ? `${issues.length} Speicherziel(e) mit Hinweisen` : 'Keine aktuellen Speicherhinweise'}</h2>
      {issues.map(issue => <article key={issue.id} className="rounded-xl border border-slate-800 bg-slate-950/50 p-3"><h3 className="text-sm font-semibold text-slate-100">{issue.name}</h3><ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-amber-200">{issue.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
        <a href={`#storage-${issue.id}`} onClick={() => { const card = document.getElementById(`storage-${issue.id}`); const details = card?.querySelector('details'); if (details) details.open = true; }} className="mt-2 inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-cyan-300 underline underline-offset-4">Zum Speicherziel<ArrowRight className="h-4 w-4" /></a>
      </article>)}
    </section>}
  </section>;
}

export function StorageTargetInsights({ target, names, ntfyConfigured, saving, onAlerts }: { target: StorageInsightTarget; names: Record<string, string>; ntfyConfigured: boolean; saving: boolean; onAlerts: (enabled: boolean) => void }) {
  const points = target.telemetry?.history || [];
  const end = Date.now();
  const checkedAt = target.telemetry?.checkedAt;
  let line = "";
  let previous = 0;
  for (const point of points) {
    if (point.usedPercent === null || point.timestamp < end - 86400000) { previous = 0; continue; }
    const horizontal = (point.timestamp - (end - 86400000)) / 86400000 * 1000;
    const vertical = 100 - Math.max(0, Math.min(100, point.usedPercent));
    line += `${previous && point.timestamp - previous <= 180000 ? ' L' : ' M'}${horizontal.toFixed(2)},${vertical.toFixed(2)}`;
    previous = point.timestamp;
  }
  return <div className="space-y-4">
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
      <h4 className="text-sm font-semibold text-slate-200">Belegung · letzte 24 Stunden</h4>
      <svg viewBox="0 -5 1000 110" preserveAspectRatio="none" className="mt-3 h-24 w-full" role="img" aria-label={`Speicherverlauf ${target.name}`}><title>Belegung in Prozent, letzte 24 Stunden</title><line x1="0" x2="1000" y1="15" y2="15" stroke="#475569" strokeDasharray="4 6" /><path d={line} fill="none" stroke="#22d3ee" strokeWidth="2" vectorEffect="non-scaling-stroke" /></svg>
      <div className="flex justify-between text-[11px] text-slate-500"><span>−24 Stunden</span><span>Warnschwelle 85%</span><span>Jetzt</span></div>
      <p className="mt-2 text-[11px] text-slate-400">Hintergrundprüfung jede Minute. Ausfälle bleiben als Lücken sichtbar. {checkedAt ? `Stand: ${new Date(checkedAt).toLocaleString('de-DE')}${end - checkedAt > 180000 ? ' · veraltet' : ''}` : 'Der Verlauf baut sich nach dem Update auf.'}</p>
    </div>
    <div className="rounded-xl border border-slate-800 p-3">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-xs text-slate-200"><input type="checkbox" checked={Boolean(target.alertsEnabled)} disabled={saving || !ntfyConfigured} onChange={event => onAlerts(event.target.checked)} className="h-5 w-5 accent-cyan-500" />ntfy-Warnungen für dieses Speicherziel</label>
      <p className="text-[11px] text-slate-400">Bei wenig Platz, Ausfall oder Schreibfehlern sowie Wiederherstellung. Zwei Prüfungen bestätigen den Zustand; Wiederholungen werden begrenzt.</p>
      {!ntfyConfigured && <Link href="/einstellungen#notifications" className="mt-2 inline-flex min-h-11 items-center text-xs text-cyan-300 underline">Zuerst ntfy in den Einstellungen einrichten</Link>}
    </div>
    <div><h4 className="mb-2 text-sm font-semibold text-slate-200">Verbrauch je Kamera</h4>
      <p className="mb-3 text-[11px] text-slate-400">„24h“ summiert Dateien mit Änderung in den letzten 24 Stunden, keine exakte Schreibrate. Archivdaten werden höchstens einmal pro Minute neu gezählt.</p>
      {(target.stats.cameraUsage || []).slice(0, 100).map(camera => <div key={camera.cameraId} className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 p-3 text-xs"><span className="min-w-0 break-all font-medium text-slate-200">{names[camera.cameraId] || camera.cameraId}</span><span className="text-slate-400">24h: <strong className="text-cyan-200">{storageBytes(camera.last24hBytes)}</strong> · Archiv: {storageBytes(camera.bytes)} · {camera.files} Clips</span><Link href={`/?editCamera=${encodeURIComponent(camera.cameraId)}`} className="inline-flex min-h-11 items-center text-cyan-300 underline">Aufnahme einstellen</Link></div>)}
      {!target.stats.cameraUsage?.length && <p className="text-xs text-slate-500">Keine auswertbaren Archivdaten vorhanden oder Bestandszählung derzeit nicht verfügbar.</p>}
    </div>
  </div>;
}
