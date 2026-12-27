"use client";

import Link from "next/link";
import { WebRtcPlayer } from "@/components/WebRtcPlayer";
import { useWallLiveStreams } from "@/components/camera/useWallLiveStreams";
import { useEffect, useRef, useState } from "react";
import { MapPinned, ChartColumn, Upload, Video } from "lucide-react";

type Camera = {
  id: string; ip: string; name: string; online: boolean | null; last: string | null;
  events?: number; outages?: number; recent?: { id: string; timestamp: string; message: string }[];
};
type Point = { x: number; y: number };
type Plan = { image: string; pins: Record<string, Point> };
type Usage = { cameraId: string; bytes: number; last24hBytes: number };
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-700 px-3 text-sm hover:border-cyan-400";
const active = " bg-cyan-400/15 text-cyan-200 border-cyan-400/60";
const storageKey = "nvr.plan.v1";
const endpoint = "/api/nvr/floorplan";
async function storePlan(revision:string, pins:Plan["pins"], file?:Blob|null) {
  const body = new FormData();
  body.set("revision",revision);
  body.set("pins",JSON.stringify(pins));
  if (file) body.set("image",file,"plan");
  if (file === null) body.set("remove","1");
  const response = await fetch(endpoint,{method:"PUT",body});
  if (!response.ok) throw Error(response.status === 409 ? "Plan wurde auf einem anderen Gerät geändert. Bitte neu laden." : "Grundriss konnte nicht auf dem NVR gespeichert werden.");
  return response.json();
}
function planImage() {
  return new Promise<Blob | undefined>((resolve, reject) => {
    const request = indexedDB.open("nvr.floorplan", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("images");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("images", "readonly");
      const store = transaction.objectStore("images");
      const read = store.get("plan");
      transaction.oncomplete = () => resolve(read?.result);
      transaction.onabort = () => reject(transaction.error);
      database.close();
    };
  });
}
const time = (stamp: string) => new Date(stamp).toLocaleTimeString("de-DE");
function playback(camera: Camera, stamp?: string) {
  const params = new URLSearchParams({ cameraId: camera.id });
  if (stamp) {
    const date = new Date(stamp);
    params.set("date", [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-"));
    params.set("at", time(stamp));
  }
  return "/wiedergabe?" + params;
}

function LivePreview({camera, close}: {camera: Camera; close: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const {prepareLiveStream, liveErrors, livePlaybackUrls, liveHlsUrls, liveWhepUrls} = useWallLiveStreams();
  const {id, name} = camera;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    void prepareLiveStream(id, "sub").catch(() => {});
    return () => { element.close(); document.body.style.overflow = overflow; };
  }, [id, prepareLiveStream]);
  return <dialog ref={dialog} aria-label={"Livevorschau " + name} onCancel={close}
    onClick={event => { if (event.target === event.currentTarget) close(); }}
    className="m-auto w-[95vw] max-w-3xl overflow-y-auto overscroll-contain rounded-2xl border border-slate-700 bg-slate-950 p-0 text-white backdrop:bg-black/75">
    <div className="flex items-center justify-between gap-2 px-3 py-2">
      <strong className="truncate"><span className="mr-2 text-xs text-cyan-300">LIVE</span>{name}</strong>
      <button className={button} onClick={close}>Schließen</button>
    </div>
    <div className="grid aspect-video w-full max-h-[65dvh] grid-cols-1 grid-rows-1 place-items-center bg-black text-sm">
      {livePlaybackUrls[id] ? <WebRtcPlayer title={name} playbackUrl={livePlaybackUrls[id]} whepUrl={liveWhepUrls[id]} hlsUrl={liveHlsUrls[id]} objectFit="contain" className="h-full w-full"/>
        : liveErrors[id] ? <button className={button} onClick={() => void prepareLiveStream(id,"sub").catch(() => {})}>Stream nicht verfügbar · Erneut versuchen</button>
        : "Verbinde mit Kamera …"}
    </div>
    <div className="flex justify-end p-2"><Link className={button+active} href={playback(camera,camera.last || undefined)}>Wiedergabe</Link></div>
  </dialog>;
}

type Mode = "icons" | "images" | "live";

function Snapshot({id, delay}: {id: string; delay: number}) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let url = "";
    let pending = false;
    let controller: AbortController | undefined;
    let interval: number | undefined;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      const request = new AbortController();
      controller = request;
      const timeout = window.setTimeout(() => request.abort(), 9000);
      try {
        const response = await fetch("/api/thumbnail?cameraId=" + encodeURIComponent(id) + "&size=256&quality=65", {signal: request.signal, cache:"no-store"});
        if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) throw Error();
        const blob = await response.blob();
        if (request.signal.aborted) return;
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(blob);
        setSrc(url);
      } catch { setSrc(""); }
      finally { window.clearTimeout(timeout); pending = false; }
    }
    const timer = window.setTimeout(() => {
      void refresh();
      interval = window.setInterval(refresh, 10000);
    }, delay);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
      controller?.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, delay]);
  return src ? <img alt="" src={src} onError={() => setSrc("")} className="absolute inset-0 h-full w-full object-cover"/> : <Video size={18}/>;
}

function PlanMedia({cameras, mode, select, moving}: {
  cameras: (Camera & {point: Point})[]; mode: Mode; select: (id: string) => void; moving: (camera: Camera) => unknown;
}) {
  const {prepareLiveStream, stopLive, livePlaybackUrls, liveWhepUrls, liveHlsUrls, liveErrors} = useWallLiveStreams();
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 639px)");
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const ids = JSON.stringify(mode === "live" ? cameras.slice(0, mobile ? 4 : undefined).map(camera => camera.id) : []);
  useEffect(() => {
    const list: string[] = JSON.parse(ids);
    const timers = list.map((id,index) => window.setTimeout(() => {
      void prepareLiveStream(id,"sub").catch(() => {});
    }, index * 500));
    return () => {
      timers.forEach(timer => window.clearTimeout(timer));
      list.forEach(stopLive);
    };
  }, [ids, prepareLiveStream, stopLive]);
  return cameras.map((camera,index) => {
    const {id,name} = camera;
    const fallback = mode === "live" && (liveErrors[id] || (mobile && index >= 4));
    const live = mode === "live" && livePlaybackUrls[id];
    return <div key={id} style={{left:"clamp(var(--half),"+camera.point.x+"%,100% - var(--half))",top:"clamp(23px,"+camera.point.y+"%,100% - 23px)"}}
      className={"absolute grid -translate-x-1/2 -translate-y-1/2 place-items-center overflow-hidden border-2 bg-slate-950 shadow-xl hover:z-20 focus-within:z-20 " +
      (mode === "icons" ? "size-11 rounded-full [--half:22px] " : "h-11 w-[72px] rounded-lg [--half:36px] md:h-[60px] md:w-[104px] md:[--half:52px] ") +
      (moving(camera) ? "border-amber-300 text-amber-300 ring-4 ring-amber-400/60" : camera.online == null ? "border-slate-400 text-slate-400" : camera.online ? "border-emerald-400 text-emerald-300" : "border-rose-400 text-rose-400")}>
      {mode === "icons" ? <Video size={20}/> : live ?
        <div className="pointer-events-none absolute inset-0"><WebRtcPlayer title={name} playbackUrl={live} whepUrl={liveWhepUrls[id]} hlsUrl={liveHlsUrls[id]} showAudioToggle={false} className="h-full w-full"/></div>
        : mode === "images" || fallback ? <Snapshot id={id} delay={index * Math.min(300,9000/cameras.length)}/> : <Video size={18}/>}
      {mode !== "icons" && <span className="absolute inset-x-0 bottom-0 truncate bg-black/70 px-1 text-center text-[9px] text-white">{fallback ? "Bild · " : ""}{name}</span>}
      <button aria-label={name} title={name} className="absolute inset-0 z-10 h-full w-full" onClick={event => {event.stopPropagation(); select(id);}}/>
    </div>;
  });
}

export default function FloorPlan() {
  const [mode, setMode] = useState<Mode>("icons");
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    update();
    document.addEventListener("visibilitychange",update);
    try {
      const saved = localStorage.getItem("nvr.plan.mode");
      if (saved === "images" || saved === "live") setMode(saved);
    } catch {}
    return () => document.removeEventListener("visibilitychange",update);
  }, []);
  const [editing, setEditing] = useState(false);
  const [stats, setStats] = useState(false);
  const [rows, setRows] = useState<Camera[]>([]);
  const [usage, setUsage] = useState<Usage[]>([]);
  const [plan, setPlan] = useState<Plan>({ image: "", pins: {} });
  const [selected, select] = useState("");
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [flags, setFlags] = useState<string[]>([]);
  const [sort, setSort] = useState("events");
  const [now, setNow] = useState(Date.now);
  const board = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(true);
  const revision = useRef("");
  function applyPlan(data: Plan & {revision:string}) {
    revision.current = data.revision;
    setPlan({pins:data.pins,image:data.image ? endpoint+"?image="+data.image : ""});
  }

  useEffect(() => {
    try {
      setFlags(JSON.parse(localStorage.getItem("nvr.false") || "[]"));
    } catch { setError("Lokale Einstellungen nicht lesbar."); }
    let active = true;
    async function load() {
      const response = await fetch(endpoint,{cache:"no-store"});
      if (!response.ok) throw Error();
      let data = await response.json();
      if (!active) return;
      if (!data.revision) {
        const saved = localStorage.getItem(storageKey);
        const legacy = saved ? JSON.parse(saved) : {pins:{}};
        let blob = await planImage();
        if (!blob && legacy.image?.startsWith("data:image/")) blob = await (await fetch(legacy.image)).blob();
        if (active && (blob || Object.keys(legacy.pins).length)) data = await storePlan("",legacy.pins,blob);
      }
      if (active) applyPlan(data);
    }
    load().catch(() => {if (active) setError("Grundriss konnte nicht synchronisiert werden. Bitte neu laden.");}).finally(() => {if (active) setBusy(false);});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    let pending = false;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const response = await fetch("/api/nvr/overview" + (stats ? "?stats" : ""), { signal, cache: "no-store" });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!signal.aborted) { setRows(data); setNow(Date.now()); setStale(false); }
      } catch { if (!signal.aborted) setStale(true); }
      finally { pending = false; }
    }
    void refresh();
    if (stats) fetch("/api/nvr/storage", { signal }).then(response => response.json()).then(data => {
      if (!signal.aborted) setUsage(data.targets.flatMap((target: { stats: { cameraUsage?: Usage[] } }) => target.stats.cameraUsage || []));
    }).catch(() => setUsage([]));
    const timer = setInterval(refresh, stats ? 60000 : 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [stats]);

  async function save(next: Plan, file?: Blob|null) {
    setBusy(true);
    try { applyPlan(await storePlan(revision.current,next.pins,file)); setError(""); }
    catch (error) { setError(error instanceof Error ? error.message : "Speichern fehlgeschlagen."); }
    finally { setBusy(false); }
  }
  async function upload(file: File | null) {
    if (busy) return;
    if (file && (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size > 50 * 1024 ** 2)) {
      setError("Bitte JPG, PNG oder WebP bis 50 MB auswählen."); return;
    }
    setBusy(true);
    const url = file ? URL.createObjectURL(file) : "";
    try {
      if (file) {
        const image = new Image();
        image.src = url;
        await image.decode();
      }
      await save(plan,file);
    } catch {
      setError("Bild konnte nicht geladen werden. Bildformat prüfen.");
    } finally { if (url) URL.revokeObjectURL(url); setBusy(false); }
  }
  const moving = (camera: Camera) => camera.last && now - Date.parse(camera.last) < 60000 && !stale;
  const current = rows.find(camera => camera.id === selected);
  const comparisons = rows.map(camera => {
    const files = usage.filter(item => item.cameraId === camera.id || item.cameraId === camera.ip);
    const bytes = files.reduce((total,item) => total + item.bytes, 0);
    const daily = files.reduce((total,item) => total + item.last24hBytes, 0);
    const falseCount = camera.recent?.filter(event => flags.includes(event.id)).length || 0;
    return { camera, bytes, daily, falseCount, known: files.length > 0, events: camera.events || 0, outages: camera.outages || 0 };
  }).sort((first, second) => sort === "name" ? first.camera.name.localeCompare(second.camera.name,"de") :
    second[sort as "events" | "bytes" | "daily" | "outages" | "falseCount"] - first[sort as "events" | "bytes" | "daily" | "outages" | "falseCount"]);
  return <main className="mx-auto max-w-7xl space-y-1.5 px-2 pt-1 pb-28 text-slate-100">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h1 className="sr-only">{stats ? "Kameravergleich · 24 Stunden" : "Grundriss"}</h1>
      <div className="flex gap-1">
        <button className={button + (!stats ? active : "")} onClick={() => setStats(false)}><MapPinned size={17}/> Plan</button>
        <button className={button + (stats ? active : "")} onClick={() => setStats(true)}><ChartColumn size={17}/> Statistik</button>
      </div>
      {!stats && !editing && <select aria-label="Kameraansicht" className={button+" bg-slate-900 text-cyan-200"} value={mode} onChange={event => {
        const value = event.target.value as Mode;
        setMode(value);
        try { localStorage.setItem("nvr.plan.mode",value); } catch {}
      }}>
        <option value="icons">Symbole</option>
        <option value="images">Bilder · 10 s</option>
        <option value="live">Live</option>
      </select>}
      {!stats ? <button className={button+(editing ? active : "")} onClick={() => {select(""); setEditing(!editing);}}>{editing ? "Fertig" : "Bearbeiten"}</button> : <strong>Kameravergleich · 24 h</strong>}
    </div>
    {!stats && !editing && current && <LivePreview camera={current} close={() => select("")}/>}
    {stale && <p role="alert" className="text-amber-300">Kamerastatus nicht aktuell.</p>}
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {!stats ? <div className="grid items-start gap-4 lg:grid-cols-[1fr_290px]">
      <section className="flex min-w-0 flex-col gap-2">
        <div className="order-last flex flex-wrap items-center gap-2 text-xs text-slate-300">
          <label className={button + " cursor-pointer focus-within:ring"}><Upload size={16}/> {busy ? "Bitte warten …" : "Plan laden · bis 50 MB"}<input disabled={busy} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = "";}}/></label>
          {plan.image && <button disabled={busy} className={button} onClick={() => upload(null)}>Bild entfernen</button>}
          <span className="text-emerald-300">● Online</span><span className="text-rose-300">● Offline</span><span className="text-amber-300">● Bewegung · 60 s</span>
        </div>
        <div ref={board} onClick={event => {
          if (!editing || busy || !current || !board.current) return;
          const rect = board.current.getBoundingClientRect();
          save({...plan,pins:{...plan.pins,[current.id]:{x:100*(event.clientX-rect.left)/rect.width,y:100*(event.clientY-rect.top)/rect.height}}});
        }} className={"relative overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 " + (plan.image ? "" : "aspect-[4/3] ") + (editing && current ? " cursor-crosshair" : "")}
          style={{backgroundImage:"linear-gradient(#33415555 1px,transparent 1px),linear-gradient(90deg,#33415555 1px,transparent 1px)",backgroundSize:"28px 28px"}}>
          {plan.image && <img alt="Grundriss" draggable={false} src={plan.image} className="block h-auto w-full"/>}
          {!plan.image && !Object.keys(plan.pins).length && <p className="absolute inset-0 grid place-items-center text-center text-sm text-slate-400">Bild unten laden oder über „Bearbeiten“ Kameras platzieren</p>}
          <PlanMedia cameras={rows.filter(camera => plan.pins[camera.id]).map(camera => ({...camera,point:plan.pins[camera.id]}))}
            mode={editing || !visible || current ? "icons" : mode} select={select} moving={moving}/>
        </div>
        <p className="text-xs text-slate-400">{editing ? "Kamera auswählen, dann zum Platzieren oder Verschieben auf den Plan tippen." : "Pin oder Kameranamen für die Livevorschau antippen."} Bild und Positionen sind auf allen Geräten dieses NVR gemeinsam.</p>
      </section>
      <aside className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900/80 p-3">
        {editing && current && <div className="space-y-2 border-b border-slate-700 pb-3 text-sm">
          <strong>{current.name}</strong><p>{current.last ? "Bewegung: "+new Date(current.last).toLocaleString("de-DE") : "Keine Bewegung gespeichert"}</p>
          <div className="flex flex-wrap gap-2"><Link className={button+active} href={playback(current,current.last || undefined)}>Wiedergabe</Link>
          {plan.pins[current.id] && <button className={button} onClick={() => {const pins={...plan.pins}; delete pins[current.id]; save({...plan,pins});}}>Pin entfernen</button>}
          <button className={button} onClick={() => select("")}>Abwählen</button></div>
        </div>}
        {rows.map(camera => <button key={camera.id} className={button+" w-full justify-start "+(camera.id===selected ? active : "")} onClick={() => select(camera.id)}>
          <span className={moving(camera) ? "text-amber-300" : camera.online === null ? "text-slate-500" : camera.online ? "text-emerald-300" : "text-rose-400"}>●</span>{camera.name}
          {plan.pins[camera.id] && <MapPinned size={14} className="ml-auto"/>}</button>)}
      </aside>
    </div> : <>
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
        <select aria-label="Sortieren nach" className={button+" bg-slate-900 text-white"} value={sort} onChange={event => setSort(event.target.value)}>
          {Object.entries({events:"Ereignisse",name:"Name",bytes:"Archivgröße",daily:"Schreibrate",outages:"Ausfälle",falseCount:"Fehlalarme"}).map(([key,title]) => <option key={key} value={key}>{title}</option>)}
        </select>
        Ø Schreibrate aus Dateigrößen der letzten 24 h, kein Live-Netzwerkdurchsatz. Fehlalarme: lokale Markierungen unter den letzten 100 Ereignissen je Kamera.
      </div>
      {comparisons.map(({camera,bytes,daily,known,falseCount}) => <details key={camera.id} className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
        <summary className="cursor-pointer text-sm"><strong>{camera.name}</strong> · {camera.online == null ? "Unbekannt" : camera.online ? "Online" : "Offline"}
          <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-5">
            {Object.entries({"Ereignisse":camera.events,"Ausfälle":camera.outages,"Fehlalarme":falseCount,"Archiv":known?(bytes/1024**3).toFixed(2)+" GB":"–","Ø Schreiben":known?(daily*8/86400/1e6).toFixed(2)+" Mbit/s":"–"}).map(([title,value]) => <div key={title}><span className="block text-xs text-slate-400">{title}</span><b className="text-cyan-200">{value ?? "–"}</b></div>)}
          </div>
        </summary>
        {!camera.recent?.length && <p className="pt-3 text-xs">Keine aktuellen Ereignisse</p>}
        {camera.recent?.map(event => <div key={event.id} className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2 text-sm">
          <Link className="text-cyan-300 underline" href={playback(camera,event.timestamp)}>{time(event.timestamp)} · {event.message || "Bewegung"}</Link>
          <button className={button+(flags.includes(event.id)?active:"")} aria-pressed={flags.includes(event.id)} onClick={() => {
            const next = flags.includes(event.id) ? flags.filter(id => id!==event.id) : [...flags,event.id].slice(-5000);
            try {localStorage.setItem("nvr.false",JSON.stringify(next));setFlags(next);} catch {setError("Markierung konnte nicht gespeichert werden.");}
          }}>Fehlalarm</button>
        </div>)}
      </details>)}
    </>}
  </main>;
}
