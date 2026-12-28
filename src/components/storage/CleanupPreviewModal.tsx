"use client";

import { storageBytes } from "./StorageInsights";
import { useEffect } from "react";

type Outlook = {
  free: number; threshold: number; daily: number; days: number;
  oldest: { name: string; cameraId: string; size: number; mtimeMs: number }[];
};

function duration(minutes: number) {
  if (minutes < 60) return Math.max(1, Math.ceil(minutes)) + " Min.";
  if (minutes < 1440) return (minutes / 60).toLocaleString("de-DE", {maximumFractionDigits:1}) + " Std.";
  return (minutes / 1440).toLocaleString("de-DE", {maximumFractionDigits:1}) + " Tagen";
}

function Forecast({data, automatic}: {data: Outlook; automatic: boolean | null}) {
  const {free,threshold,daily,days,oldest} = data;
  if (!oldest.length) return <p className="mt-2">Auf diesem Ziel wurden keine Aufnahmeclips gefunden.</p>;
  if (!threshold && !days) return <p className="mt-2">Speicherpuffer und Altersgrenze sind ausgeschaltet.</p>;
  const margin = Math.max(0, free - threshold);
  const now = Date.now();
  const protectedMinutes = Math.max(0, 5 - (now - oldest[0].mtimeMs) / 60000);
  const reserveMinutes = !threshold ? Infinity : !margin ? 0 : daily ? margin / daily * 1440 : Infinity;
  const ageMinutes = days ? (oldest[0].mtimeMs + days * 86400000 - now) / 60000 : Infinity;
  const next = Math.max(protectedMinutes, Math.min(reserveMinutes, ageMinutes));
  return <div className="mt-3 space-y-3 leading-relaxed">
    <div className="rounded-xl border border-cyan-900/60 bg-cyan-950/25 p-3">
      {threshold > 0 && <><p className="text-sm font-semibold text-cyan-200">{margin ? "Noch " + storageBytes(margin) + " bis zur Löschschwelle" : "Löschschwelle erreicht"}</p>
        <p>{storageBytes(free)} frei · Puffer {storageBytes(threshold)}</p></>}
      {days > 0 && ageMinutes > 0 && <p>Noch kein Clip ist älter als {days} Tage.</p>}
      {protectedMinutes > 0 && <p>Alle Clips sind noch durch die 5-Minuten-Regel geschützt.</p>}
      {automatic === false ? <p className="text-amber-300">Automatische Bereinigung deaktiviert.</p> :
        <p className="mt-2 text-slate-100">{Number.isFinite(next)
          ? <>{automatic ? "Nächste Bereinigung" : "Löschregel greift"} voraussichtlich in ca. <b>{duration(next)}</b> · {ageMinutes <= reserveMinutes ? "Altersgrenze" : daily ? storageBytes(daily)+"/Tag" : "Speicherpuffer"}</>
          : "Keine aktuelle Wachstumsrate für eine Zeitprognose."}</p>}
    </div>
    <p className="font-medium text-slate-100">Älteste Clips · nur Vorschau, nicht zur Löschung ausgewählt</p>
    <ol className="divide-y divide-slate-800">{oldest.map(file=><li key={file.cameraId+"/"+file.name} className="py-2">
      <div className="flex flex-wrap justify-between gap-1"><span>{file.cameraId} · {new Date(file.mtimeMs).toLocaleString("de-DE")}</span><span>{storageBytes(file.size)}</span></div>
      <div className="break-all text-slate-400">{file.name}</div>
    </li>)}</ol>
  </div>;
}

export type CleanupPreview = { token: string; expiresAt: number; targets: Array<{ targetId: string; name: string; outlook?: Outlook; files: number; bytes: number; examples: Array<{ name: string; cameraId: string; bytes: number; reason: string }> }> };
export function CleanupPreviewModal({ preview, automatic, busy, onClose, onConfirm }: { preview: CleanupPreview; automatic: boolean | null; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  useEffect(() => {
    const previous = document.activeElement;
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  const count = preview.targets.reduce((sum, target) => sum + target.files, 0);
  const bytes = preview.targets.reduce((sum, target) => sum + target.bytes, 0);
  return <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/80 p-3 backdrop-blur" onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section role="dialog" aria-modal="true" aria-label="Bereinigungsvorschau" className="flex max-h-[85dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl">
      <header className="border-b border-slate-800 p-4"><h2 className="text-lg font-semibold">Bereinigungsvorschau</h2><p className="mt-1 text-sm text-cyan-200">{count ? `${count} Clips · voraussichtlich ${storageBytes(bytes)} freigeben` : "Aktuell keine Clips zum Löschen"}</p></header>
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4 text-xs text-slate-300">{count > 0 && <><p>Es wurde noch nichts gelöscht. Nur die hier ausgewählten, unveränderten Dateien werden nach Bestätigung gelöscht. Inzwischen veränderte oder entfernte Dateien werden übersprungen.</p><p className="text-amber-200">Vorschau gültig bis {new Date(preview.expiresAt).toLocaleTimeString('de-DE')}. Eine aktivierte automatische Aufbewahrungsregel läuft unabhängig weiter.</p></>}
        {preview.targets.map(target => <div key={target.targetId} className="rounded-xl border border-slate-800 p-3"><h3 className="font-semibold text-slate-100">{target.name} · {target.files} Clips · {storageBytes(target.bytes)}</h3>{target.outlook && <Forecast data={target.outlook} automatic={automatic}/>}<ul className="mt-2 space-y-2">{target.examples.map((file, index) => <li key={index} className="break-all text-slate-400">{file.cameraId} / {file.name} · {storageBytes(file.bytes)} · {file.reason === 'age' ? 'Aufbewahrungszeit überschritten' : 'Freier Speicher unter Puffer'}</li>)}</ul>{target.files > target.examples.length && <p className="mt-2 text-slate-500">Weitere {target.files - target.examples.length} ausgewählte Clips; angezeigt werden die ersten 20.</p>}</div>)}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-slate-800 p-4"><button type="button" autoFocus disabled={busy} onClick={onClose} className="min-h-11 rounded-lg border border-slate-700 px-4">{count ? "Abbrechen" : "Schließen"}</button>{count > 0 && <button type="button" disabled={busy || count === 0 || Date.now() >= preview.expiresAt} onClick={onConfirm} className="min-h-11 rounded-lg bg-rose-700 px-4 font-semibold text-white disabled:opacity-40">{busy ? 'Bereinigung läuft …' : `${count} Clips endgültig löschen`}</button>}</footer>
    </section>
  </div>;
}
