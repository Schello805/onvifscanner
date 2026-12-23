"use client";

import { storageBytes } from "./StorageInsights";
import { useEffect } from "react";

export type CleanupPreview = { token: string; expiresAt: number; targets: Array<{ targetId: string; name: string; files: number; bytes: number; examples: Array<{ name: string; cameraId: string; bytes: number; reason: string }> }> };
export function CleanupPreviewModal({ preview, busy, onClose, onConfirm }: { preview: CleanupPreview; busy: boolean; onClose: () => void; onConfirm: () => void }) {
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
      <header className="border-b border-slate-800 p-4"><h2 className="text-lg font-semibold">Bereinigungsvorschau</h2><p className="mt-1 text-sm text-cyan-200">{count} Clips · voraussichtlich {storageBytes(bytes)} freigeben</p></header>
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4 text-xs text-slate-300"><p>Es wurde noch nichts gelöscht. Nur die hier ausgewählten, unveränderten Dateien werden nach Bestätigung gelöscht. Inzwischen veränderte oder entfernte Dateien werden übersprungen.</p><p className="text-amber-200">Vorschau gültig bis {new Date(preview.expiresAt).toLocaleTimeString('de-DE')}. Eine aktivierte automatische Aufbewahrungsregel läuft unabhängig weiter.</p>
        {preview.targets.map(target => <div key={target.targetId} className="rounded-xl border border-slate-800 p-3"><h3 className="font-semibold text-slate-100">{target.name} · {target.files} Clips · {storageBytes(target.bytes)}</h3><ul className="mt-2 space-y-2">{target.examples.map((file, index) => <li key={index} className="break-all text-slate-400">{file.cameraId} / {file.name} · {storageBytes(file.bytes)} · {file.reason === 'age' ? 'Aufbewahrungszeit überschritten' : 'Freier Speicher unter Puffer'}</li>)}</ul>{target.files > target.examples.length && <p className="mt-2 text-slate-500">Weitere {target.files - target.examples.length} ausgewählte Clips; angezeigt werden die ersten 20.</p>}</div>)}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-slate-800 p-4"><button type="button" autoFocus disabled={busy} onClick={onClose} className="min-h-11 rounded-lg border border-slate-700 px-4">Abbrechen</button><button type="button" disabled={busy || count === 0 || Date.now() >= preview.expiresAt} onClick={onConfirm} className="min-h-11 rounded-lg bg-rose-700 px-4 font-semibold text-white disabled:opacity-40">{busy ? 'Bereinigung läuft …' : `${count} Clips endgültig löschen`}</button></footer>
    </section>
  </div>;
}
