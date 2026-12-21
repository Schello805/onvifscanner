"use client";

import { useEffect, useState } from "react";
import type { CameraOperation, OperationsSnapshot } from "@/lib/operations";
import { ResourceBreakdown } from "./ResourceBreakdown";

type Snapshot = OperationsSnapshot & { load?: { level: string; analysisFactor: number; cpuPercent: number; ramPercent: number } };
export const recordingLabels: Record<CameraOperation["recording"], string> = {
  writing: "Schreibt", starting: "Wird geprüft", idle: "Wartet auf Bewegung", paused: "Zeitpause", off: "Aus", stalled: "Kein Dateiwachstum", gap: "Aufnahmelücke", unreadable: "Clip nicht lesbar", storage_offline: "Speicher offline", unknown: "Unbekannt",
};
const clock = (value: string | null) => value ? new Date(value).toLocaleString("de-DE") : "Noch kein Nachweis";
export function operationIsFresh(camera?: CameraOperation, now = Date.now()) {
  return Boolean(camera && now - Date.parse(camera.checkedAt) < 60000 && now >= Date.parse(camera.checkedAt));
}

export function OperationsPanel({
  onSnapshot,
  open,
  hideSummary = false,
}: {
  onSnapshot: (snapshot: Snapshot) => void;
  open?: boolean;
  hideSummary?: boolean;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [tab, setTab] = useState("cameras");
  const [cameraId, setCameraId] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [expanded, setExpanded] = useState(Boolean(open));
  useEffect(() => {
    let disposed = false;
    let pending = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      controller = new AbortController();
      const timer = window.setTimeout(() => controller?.abort(), 5000);
      try {
        const response = await fetch("/api/operations", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Status unavailable");
        const data = await response.json() as Snapshot;
        if (!disposed) { setSnapshot(data); onSnapshot(data); setUnavailable(false); }
      } catch {
        if (!disposed) {
          setUnavailable(true);
          onSnapshot({ checkedAt: null, cameras: {}, incidents: [], decisions: [] });
          setSnapshot(previous => previous ? { ...previous, checkedAt: null, cameras: Object.fromEntries(Object.entries(previous.cameras).map(([id, camera]) => [id, { ...camera, checkedAt: "1970-01-01T00:00:00Z" }])) } : null);
        }
      }
      finally { window.clearTimeout(timer); pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => { disposed = true; controller?.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [onSnapshot]);
  const cameras = Object.values(snapshot?.cameras || {}).sort((left, right) => left.cameraName.localeCompare(right.cameraName, "de", { numeric: true }));
  const writing = cameras.filter(camera => operationIsFresh(camera) && camera.recording === "writing").length;
  const problems = cameras.filter(camera => operationIsFresh(camera) && ["stalled", "gap", "unreadable", "storage_offline"].includes(camera.recording)).length;

  const panelBody = (
    <div className={`space-y-3 ${hideSummary ? "" : "border-t border-slate-800"} p-3`}>
      <p>REC bedeutet nachgewiesenes Dateiwachstum, nicht nur eine aktivierte Aufnahme. Die Clipprüfung dekodiert ein einzelnes Bild, nicht den gesamten Clip.</p>
      <div className="flex flex-wrap gap-2">
        <select aria-label="Diagnose nach Kamera filtern" value={cameraId} onChange={event => setCameraId(event.target.value)} className="min-h-10 rounded border border-slate-700 bg-slate-950 px-2">
          <option value="">Alle Kameras</option>{cameras.map(camera => <option key={camera.id} value={camera.id}>{camera.cameraName}</option>)}
        </select>
        {[["cameras", "Kamerastatus"], ["incidents", "Aufnahmeprotokoll"], ["decisions", "Bewegungsdiagnose"], ["resources", "CPU & RAM"]].map(([value, label]) => <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)} className={`min-h-10 rounded border px-3 ${tab === value ? "border-cyan-500 text-cyan-200" : "border-slate-700"}`}>{label}</button>)}
      </div>
      <div className="max-h-96 space-y-2 overflow-y-auto overscroll-contain">
        {tab === "resources" && <ResourceBreakdown active={hideSummary ? Boolean(open) : expanded} />}
        {tab === "cameras" && cameras.filter(camera => !cameraId || camera.id === cameraId).map(camera => <div key={camera.id} className="rounded border border-slate-700 p-3">
          <strong>{camera.cameraName}</strong> · {operationIsFresh(camera) ? recordingLabels[camera.recording] : "Status veraltet"}
          <p>Stream: {camera.live === "streaming" ? "Daten empfangen" : camera.live === "ready" ? "Bereit" : camera.live === "offline" ? "Offline" : "Unbekannt"} · Speicher: {camera.storage}</p>
          <p>{camera.detail}</p><p>Letzter fertiger Clip: {clock(camera.lastFinishedClip)}</p><p>Letzte lesbare Stichprobe: {clock(camera.lastVerifiedClip)}</p>
        </div>)}
        {tab === "incidents" && (snapshot?.incidents || []).filter(entry => !cameraId || entry.cameraId === cameraId).map(entry => <div key={entry.id} className="rounded border border-slate-700 p-3"><strong>{entry.cameraName}</strong> · {clock(entry.timestamp)}<p className={entry.recovered ? "text-emerald-300" : "text-amber-300"}>{entry.message}</p></div>)}
        {tab === "decisions" && <p>Begrenzte Diagnosehistorie; identische Ablehnungen werden höchstens einmal pro Minute gespeichert. Bilder nur bei bestätigten Ereignissen und freier Kapazität.</p>}
        {tab === "decisions" && (snapshot?.decisions || []).filter(entry => !cameraId || entry.cameraId === cameraId).map(entry => <div key={entry.id} className="rounded border border-slate-700 p-3">
          <strong>{entry.cameraName}</strong> · {clock(entry.timestamp)} · {entry.outcome === "accepted" ? "Bestätigt" : entry.outcome === "rejected" ? "Verworfen" : entry.outcome === "waiting" ? "Wartet auf Bestätigung" : "Übersprungen"}
          <p>{entry.detail}</p>
          {typeof entry.changedArea === "number" && <p>Veränderte Fläche: {(entry.changedArea * 100).toFixed(2)}% / Schwelle {((entry.requiredArea || 0) * 100).toFixed(2)}% · Bilddifferenz {entry.meanDifference?.toFixed(2)} / {entry.requiredMean?.toFixed(2)} · Maskiert {entry.maskedPercent?.toFixed(1)}%</p>}
          {typeof entry.confirmations === "number" && <p>Bestätigungen: {entry.confirmations}/{entry.requiredConfirmations}</p>}
          {entry.imageUrl?.startsWith("/api/snapshots/") && <a className="inline-flex min-h-10 items-center text-cyan-300 underline" href={entry.imageUrl} target="_blank" rel="noreferrer">Diagnosebild öffnen</a>}
        </div>)}
        {!cameras.length && tab !== "resources" && <p>Noch kein Prüfzyklus abgeschlossen.</p>}
      </div>
    </div>
  );

  if (hideSummary) {
    if (!open) return null;
    return (
      <div className="mt-2 rounded-xl border border-slate-700/70 bg-slate-900/75 text-xs text-slate-300 shadow-lg">
        {panelBody}
      </div>
    );
  }

  return <details open={open} onToggle={event => setExpanded(event.currentTarget.open)} className="mb-2 rounded-lg border border-slate-700/60 bg-slate-900/50 text-xs text-slate-300">
    <summary className="cursor-pointer px-3 py-2 font-medium">
      Betriebsstatus · {writing} schreiben {problems > 0 ? `· ${problems} prüfen` : ""}
      {unavailable || !snapshot?.checkedAt || Date.now() - Date.parse(snapshot.checkedAt) > 60000 ? " · Status nicht aktuell" : ""}
      {snapshot?.load && snapshot.load.level !== "normal" ? ` · Lastschutz: Analyseintervall ×${snapshot.load.analysisFactor}` : ""}
    </summary>
    {panelBody}
  </details>;
}
