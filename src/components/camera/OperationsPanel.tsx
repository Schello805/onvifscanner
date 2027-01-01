"use client";

import { useState } from "react";
import { useListTools } from "../settings/useListTools";
import type { CameraOperation, OperationsSnapshot } from "@/lib/operations";
import { ResourceBreakdown } from "./ResourceBreakdown";
import { useOperationsSnapshot } from "./useOperationsSnapshot";

type Snapshot = OperationsSnapshot & { clockOffsetMs?: number; load?: { level: string; analysisFactor: number; cpuPercent: number; ramPercent: number } };
export type OperationView = "cameras" | "incidents" | "decisions" | "resources";
export const recordingLabels: Record<CameraOperation["recording"], string> = {
  writing: "Schreibt", starting: "Wird geprüft", idle: "Wartet auf Bewegung", paused: "Zeitpause", off: "Aus", stalled: "Kein Dateiwachstum", gap: "Aufnahmelücke", unreadable: "Clip nicht lesbar", storage_offline: "Speicher offline", unknown: "Unbekannt",
};
const clock = (value: string | null) => value ? new Date(value).toLocaleString("de-DE") : "Noch kein Nachweis";
export function operationIsFresh(camera?: CameraOperation, now = Date.now()) {
  if (!camera) return false;
  const age = now + (camera.clockOffsetMs ?? 0) - Date.parse(camera.checkedAt);
  return age >= 0 && age < 60000;
}

export function OperationsPanel({
  onSnapshot,
  open,
  hideSummary = false,
  scrollable = true,
  view,
}: {
  onSnapshot?: (snapshot: Snapshot) => void;
  open?: boolean;
  hideSummary?: boolean;
  scrollable?: boolean;
  view?: OperationView;
}) {
  const { snapshot, unavailable } = useOperationsSnapshot(onSnapshot);
  const [selectedTab, setTab] = useState("cameras");
  const tab = view || selectedTab;
  const [cameraId, setCameraId] = useState("");
  const [expanded, setExpanded] = useState(Boolean(open));
  const cameras = Object.values(snapshot?.cameras || {}).sort((left, right) => left.cameraName.localeCompare(right.cameraName, "de", { numeric: true }));
  const writing = cameras.filter(camera => operationIsFresh(camera) && camera.recording === "writing").length;
  const problems = cameras.filter(camera => operationIsFresh(camera) && ["stalled", "gap", "unreadable", "storage_offline"].includes(camera.recording)).length;

  const status = (camera: CameraOperation) => operationIsFresh(camera) ? recordingLabels[camera.recording] : "Status veraltet";
  const cameraList = useListTools(cameras.filter(camera => !cameraId || camera.id === cameraId), {
    Kamera: camera => camera.cameraName, Aufnahme: status, Stream: camera => camera.live,
    Speicher: camera => camera.storage, "Letzter Clip": camera => camera.lastFinishedClip,
    "Letzte Stichprobe": camera => camera.lastVerifiedClip,
  }, camera => [camera.cameraName, status(camera), camera.live, camera.storage, camera.detail, clock(camera.lastFinishedClip), clock(camera.lastVerifiedClip)]);
  const incidents = useListTools((snapshot?.incidents || []).filter(entry => !cameraId || entry.cameraId === cameraId), {
    Zeitpunkt: entry => entry.timestamp, Kamera: entry => entry.cameraName, Meldung: entry => entry.message,
    Status: entry => Number(entry.recovered),
  }, entry => [entry.cameraName, clock(entry.timestamp), entry.message, entry.code, entry.recovered ? "Behoben" : "Warnung"], true);
  const outcomes: Record<string, string> = { accepted: "Bestätigt", rejected: "Verworfen", waiting: "Wartet auf Bestätigung" };
  const decisions = useListTools((snapshot?.decisions || []).filter(entry => !cameraId || entry.cameraId === cameraId), {
    Zeitpunkt: entry => entry.timestamp, Kamera: entry => entry.cameraName, Ergebnis: entry => outcomes[entry.outcome] || "Übersprungen",
    Fläche: entry => entry.changedArea, Bilddifferenz: entry => entry.meanDifference, Bestätigungen: entry => entry.confirmations,
  }, entry => [entry.cameraName, clock(entry.timestamp), entry.detail, entry.reason, outcomes[entry.outcome] || "Übersprungen"], true);
  const list = tab === "cameras" ? cameraList : tab === "incidents" ? incidents : decisions;
  const panelBody = (
    <div className={`space-y-3 ${hideSummary ? "" : "border-t border-slate-800"} p-3`}>
      {unavailable && <p role="status" className="text-amber-300">Betriebsstatus nicht aktuell. Letzte Diagnosewerte bleiben sichtbar.</p>}
      {tab === "cameras" && <p>REC bedeutet nachgewiesenes Dateiwachstum, nicht nur eine aktivierte Aufnahme. Die Clipprüfung dekodiert ein einzelnes Bild, nicht den gesamten Clip.</p>}
      {(tab !== "resources" || !view) && <div className="flex flex-wrap gap-2">
        {tab !== "resources" && <>
        <select aria-label="Diagnose nach Kamera filtern" value={cameraId} onChange={event => setCameraId(event.target.value)} className="min-h-10 rounded border border-slate-700 bg-slate-950 px-2">
          <option value="">Alle Kameras</option>{cameras.map(camera => <option key={camera.id} value={camera.id}>{camera.cameraName}</option>)}
        </select>
        </>}
        {!view && [["cameras", "Kamerastatus"], ["incidents", "Aufnahmeprotokoll"], ["decisions", "Bewegungsdiagnose"], ["resources", "CPU & RAM"]].map(([value, label]) => <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)} className={`min-h-10 rounded border px-3 ${tab === value ? "border-cyan-500 text-cyan-200" : "border-slate-700"}`}>{label}</button>)}
      </div>}
      {tab !== "resources" && list.controls}
      {tab !== "resources" && snapshot && !list.rows.length && cameras.length > 0 && <p>Keine passenden Einträge.</p>}
      <div className={scrollable ? "max-h-96 space-y-2 overflow-y-auto overscroll-contain" : "space-y-2"}>
        {tab === "resources" && <ResourceBreakdown active={hideSummary ? Boolean(open) : expanded} />}
        {tab === "cameras" && cameraList.rows.map(camera => <div key={camera.id} className="rounded border border-slate-700 p-3">
          <strong>{camera.cameraName}</strong> · {operationIsFresh(camera) ? recordingLabels[camera.recording] : "Status veraltet"}
          <p>Stream: {camera.live === "streaming" ? "Daten empfangen" : camera.live === "ready" ? "Bereit" : camera.live === "offline" ? "Offline" : "Unbekannt"} · Speicher: {camera.storage}</p>
          <p>{camera.detail}</p><p>Letzter fertiger Clip: {clock(camera.lastFinishedClip)}</p><p>Letzte lesbare Stichprobe: {clock(camera.lastVerifiedClip)}</p>
        </div>)}
        {tab === "incidents" && incidents.rows.map(entry => <div key={entry.id} className="rounded border border-slate-700 p-3"><strong>{entry.cameraName}</strong> · {clock(entry.timestamp)} · {entry.recovered ? "Behoben" : "Warnung"}<p className={entry.recovered ? "text-emerald-300" : "text-amber-300"}>{entry.message}</p></div>)}
        {tab === "decisions" && <p>Begrenzte Diagnosehistorie; identische Ablehnungen werden höchstens einmal pro Minute gespeichert. Bilder nur bei bestätigten Ereignissen und freier Kapazität.</p>}
        {tab === "decisions" && decisions.rows.map(entry => <div key={entry.id} className="rounded border border-slate-700 p-3">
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
    if (view) return <div className="text-xs leading-relaxed text-slate-300">{panelBody}</div>;
    return (
      <div className="mt-2 rounded-xl border border-slate-700/70 bg-slate-900/75 text-xs text-slate-300 shadow-lg">
        {panelBody}
      </div>
    );
  }

  return <details open={open} onToggle={event => setExpanded(event.currentTarget.open)} className="mb-2 rounded-lg border border-slate-700/60 bg-slate-900/50 text-xs text-slate-300">
    <summary className="cursor-pointer px-3 py-2 font-medium">
      Betriebsstatus · {writing} schreiben {problems > 0 ? `· ${problems} prüfen` : ""}
      {unavailable || !snapshot?.checkedAt || Date.now() + (snapshot.clockOffsetMs ?? 0) - Date.parse(snapshot.checkedAt) >= 60000 ? " · Status nicht aktuell" : ""}
      {snapshot?.load && snapshot.load.level !== "normal" ? ` · Lastschutz: Analyseintervall ×${snapshot.load.analysisFactor}` : ""}
    </summary>
    {panelBody}
  </details>;
}
