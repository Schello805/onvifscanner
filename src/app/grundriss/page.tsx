"use client";

import { usePlanView } from "./usePlanView";
import Link from "next/link";
import { WebRtcPlayer } from "@/components/WebRtcPlayer";
import { useWallLiveStreams } from "@/components/camera/useWallLiveStreams";
import { useEffect, useRef, useState } from "react";
import { MapPinned, ChartColumn, Upload, Video, Maximize, Minimize, Scan, Plus, Minus, Fan } from "lucide-react";

type Camera = {
  id: string; ip: string; name: string; online: boolean | null; last: string | null;
  person?: boolean; events?: number; outages?: number; recent?: { id: string; timestamp: string; message: string }[];
};
import { connection, setConnection, type Point } from "../../lib/cameraLinks";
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

function HoverStream({camera}:{camera:Camera}) {
  const {prepareLiveStream,livePlaybackUrls,liveHlsUrls,liveWhepUrls,liveErrors} = useWallLiveStreams();
  const {id,name} = camera;
  useEffect(() => { void prepareLiveStream(id,"sub").catch(()=>{}); },[id,prepareLiveStream]);
  return <div className="pointer-events-none fixed bottom-5 right-5 z-[2000] w-80 overflow-hidden rounded-xl border border-cyan-400/50 bg-slate-950 shadow-2xl">
    <div className="px-3 py-2 text-sm"><span className="mr-2 text-cyan-300">LIVE</span>{name}</div>
    <div className="grid aspect-video place-items-center bg-black text-xs">
      {livePlaybackUrls[id] ? <WebRtcPlayer title={name} playbackUrl={livePlaybackUrls[id]} whepUrl={liveWhepUrls[id]} hlsUrl={liveHlsUrls[id]} showAudioToggle={false} className="h-full w-full"/> : liveErrors[id] ? "Stream nicht verfügbar" : "Verbinde …"}
    </div>
  </div>;
}

function PlanMedia({cameras, mode, select, moving, hover, scale, fields}: {
  cameras: (Camera & {point: Point})[]; mode: Mode; select: (id: string) => void; moving: (camera: Camera) => unknown;
  hover: (id:string)=>void; scale:number; fields:boolean;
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
  return <>
    {fields && cameras.map(({id,point}) => point.angle !== undefined && <div key={id} aria-hidden="true"
      className="pointer-events-none absolute aspect-square w-[40%] -translate-x-1/2 -translate-y-1/2 rounded-full"
      style={{left:point.x+"%",top:point.y+"%",
        background:`conic-gradient(from ${point.angle-(point.fov??90)/2}deg, #22d3ee99, #22d3ee44 ${(point.fov??90)/2}deg, #22d3ee99 ${point.fov??90}deg, transparent ${point.fov??90}deg)`,
        maskImage:"radial-gradient(closest-side,black 45%,transparent)"}}/>)}
    {cameras.map((camera,index) => {
    const {id,name} = camera;
    const fallback = mode === "live" && (liveErrors[id] || (mobile && index >= 4));
    const live = mode === "live" && livePlaybackUrls[id];
    return <div key={id} style={{transform:"translate(-50%,-50%) scale("+1/scale+")",left:"clamp(calc(var(--half) / "+scale+"),"+camera.point.x+"%,100% - var(--half) / "+scale+")",top:"clamp("+30/scale+"px,"+camera.point.y+"%,100% - "+30/scale+"px)"}}
      onPointerEnter={event=>{if(event.pointerType==="mouse") hover(id);}} onPointerLeave={()=>hover("")}
      className={"absolute grid -translate-x-1/2 -translate-y-1/2 place-items-center overflow-hidden border-2 bg-slate-950 shadow-xl hover:z-20 focus-within:z-20 " +
      (mode === "icons" ? "size-11 rounded-full [--half:22px] " : "h-11 w-[72px] rounded-lg [--half:36px] md:h-[60px] md:w-[104px] md:[--half:52px] ") +
      (moving(camera) ? camera.person ? "border-red-500 text-red-400 ring-4 ring-red-500/60" : "border-orange-400 text-orange-300 ring-4 ring-orange-400/60" : camera.online == null ? "border-slate-400 text-slate-400" : camera.online ? "border-emerald-400 text-emerald-300" : "border-rose-400 text-rose-400")}>
      {mode === "icons" ? <Video size={20}/> : live ?
        <div className="pointer-events-none absolute inset-0"><WebRtcPlayer title={name} playbackUrl={live} whepUrl={liveWhepUrls[id]} hlsUrl={liveHlsUrls[id]} showAudioToggle={false} className="h-full w-full"/></div>
        : mode === "images" || fallback ? <Snapshot id={id} delay={index * Math.min(300,9000/cameras.length)}/> : <Video size={18}/>}
      {mode !== "icons" && <span className="absolute inset-x-0 bottom-0 truncate bg-black/70 px-1 text-center text-[9px] text-white">{fallback ? "Bild · " : ""}{name}</span>}
      {!!moving(camera) && <span className={"pointer-events-none absolute inset-0 motion-safe:animate-pulse "+(camera.person?"bg-red-500/50":"bg-orange-400/45")}/>}
      <button aria-label={name} title={name} className="absolute inset-0 z-10 h-full w-full" onClick={event => {event.stopPropagation(); select(id);}}/>
    </div>;
  })}</>;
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
  const [full,setFull] = useState(false);
  const [fields,setFields] = useState(true);
  const [showLinks,setShowLinks] = useState(false);
  const [aspect,setAspect] = useState(4/3);
  const [hovered,setHovered] = useState("");
  const hoverTimer = useRef<number>();
  function hover(id:string) {
    window.clearTimeout(hoverTimer.current);
    setHovered("");
    if (id && !editing) hoverTimer.current=window.setTimeout(()=>setHovered(id),500);
  }
  useEffect(()=>()=>window.clearTimeout(hoverTimer.current),[]);
  useEffect(()=>{
    if (!full) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow="hidden";
    const escape = (event:KeyboardEvent)=>{if(event.key==="Escape" && !document.querySelector("dialog[open]")) setFull(false);};
    window.addEventListener("keydown",escape);
    return ()=>{document.body.style.overflow=overflow; window.removeEventListener("keydown",escape);};
  },[full]);
  const {frame,view,suppress,zoom,reset} = usePlanView(String(stats)+String(full)+plan.image);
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
    try {
      applyPlan(await storePlan(revision.current,next.pins,file));
      if (file && !Object.keys(next.pins).length) setEditing(true);
      setError("");
    }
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
  const moving = (camera: Camera) => !stale && (camera.person || (camera.last && now - Date.parse(camera.last) < 60000));
  const preview = rows.find(camera=>camera.id===hovered);
  const current = rows.find(camera => camera.id === selected);
  const hasPins = Object.keys(plan.pins).length > 0;
  const starting = !editing && !plan.image && !hasPins;
  const unplaced = rows.filter(camera=>!plan.pins[camera.id]);
  const placed = rows.filter(camera=>plan.pins[camera.id]);
  function changeLink(other:string, value?:boolean) {
    setShowLinks(true);
    void save({...plan,pins:setConnection(plan.pins,selected,other,value)});
  }
  const comparisons = rows.map(camera => {
    const files = usage.filter(item => item.cameraId === camera.id || item.cameraId === camera.ip);
    const bytes = files.reduce((total,item) => total + item.bytes, 0);
    const daily = files.reduce((total,item) => total + item.last24hBytes, 0);
    const falseCount = camera.recent?.filter(event => flags.includes(event.id)).length || 0;
    return { camera, bytes, daily, falseCount, known: files.length > 0, events: camera.events || 0, outages: camera.outages || 0 };
  }).sort((first, second) => sort === "name" ? first.camera.name.localeCompare(second.camera.name,"de") :
    second[sort as "events" | "bytes" | "daily" | "outages" | "falseCount"] - first[sort as "events" | "bytes" | "daily" | "outages" | "falseCount"]);
  return <main className={full ? "fixed inset-0 z-[1500] bg-slate-950 text-slate-100" : "mx-auto max-w-7xl space-y-1.5 px-2 pt-1 pb-28 text-slate-100"}>
    {preview && visible && !editing && !current && !stats && <HoverStream key={preview.id} camera={preview}/>}
    {!full && <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="sr-only">{stats ? "Kameravergleich · 24 Stunden" : "Grundriss"}</h1>
      <div className="flex gap-2">
        <button className={button + (!stats ? active : "")} onClick={() => setStats(false)}><MapPinned size={17}/> Plan</button>
        <button className={button + (stats ? active : "")} onClick={() => setStats(true)}><ChartColumn size={17}/> Statistik</button>
      </div>
      {!stats && !editing && hasPins && <select aria-label="Kameraansicht" className={button+" bg-slate-900 text-cyan-200"} value={mode} onChange={event => {
        const value = event.target.value as Mode;
        setMode(value);
        try { localStorage.setItem("nvr.plan.mode",value); } catch {}
      }}>
        <option value="icons">Symbole</option>
        <option value="images">Bilder · 10 s</option>
        <option value="live">Live</option>
      </select>}
      {!stats ? !starting && <button disabled={busy} className={button+(editing ? active : "")} onClick={() => {select(""); setEditing(!editing);}}>{editing ? "Fertig" : hasPins ? "Bearbeiten" : "Kameras platzieren"}</button> : <strong>Kameravergleich · 24 h</strong>}
    </div>
    </>}
    {!stats && !editing && current && <LivePreview camera={current} close={() => select("")}/>}
    {stale && <p role="alert" className="text-amber-300">Kamerastatus nicht aktuell.</p>}
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {!stats ? <div className={full || starting?"":"grid items-start gap-4 lg:grid-cols-[1fr_290px]"}>
      <section className="flex min-w-0 flex-col gap-2">
        <div className={full?"hidden":starting?"mt-4 flex min-h-[45vh] flex-col items-center justify-center gap-4 rounded-2xl border border-dashed border-cyan-800 bg-slate-900/80 p-6 text-center":"order-last flex flex-wrap items-center gap-3 text-xs text-slate-300"}>
          {starting && <><MapPinned size={36} className="text-cyan-300"/><h2 className="text-xl font-semibold">Grundriss einrichten</h2>
            <p className="max-w-sm text-sm text-slate-300">Lade ein Bild hoch und platziere deine Kameras darauf. Die Blickrichtung stellst du danach ein.</p></>}
          <label className={button + " cursor-pointer focus-within:ring"+(starting?" bg-cyan-300 font-semibold text-slate-950":"")}><Upload size={16}/> {busy ? "Bitte warten …" : "Plan laden · bis 50 MB"}<input disabled={busy} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = "";}}/></label>
          {starting && <><span className="text-xs text-slate-400">JPG, PNG oder WebP</span><button disabled={busy} className={button} onClick={()=>setEditing(true)}>Ohne Bild starten</button></>}
          {plan.image && <button disabled={busy} className={button} onClick={() => upload(null)}>Bild entfernen</button>}
          {!starting && !editing && <><span className="text-emerald-300">● Online</span><span className="text-rose-300">● Offline</span><span className="text-orange-300">● Bewegung · 60 s</span><span className="text-red-400">● Person</span></>}
        </div>
        {editing && <div className="flex flex-wrap items-center gap-3 rounded-xl border border-cyan-900 bg-slate-900 p-3 text-sm">
          <select aria-label="Kamera platzieren" className={button+" max-w-full bg-slate-950 text-cyan-200"} value={selected} onChange={event=>select(event.target.value)}>
            <option value="">Kamera auswählen</option>
            {rows.map(camera=><option key={camera.id} value={camera.id}>{camera.name}{plan.pins[camera.id]?" · platziert":""}</option>)}
          </select>
          <span role="status">{!rows.length?"Keine Kameras verfügbar.":!current?"Kamera wählen und auf den Plan tippen.":!plan.pins[current.id]?"Auf den gewünschten Standort tippen.":"Standort antippen zum Verschieben oder Sichtfeld einstellen."}</span>
          {current && plan.pins[current.id] && unplaced.length>0 && <button className={button+active} onClick={()=>select(unplaced[0].id)}>Nächste Kamera</button>}
          {placed.length>1 && <button className={button+(showLinks?active:"")} aria-pressed={showLinks} onClick={()=>setShowLinks(!showLinks)}>Verbindungen anzeigen</button>}
        </div>}
        <div className={starting?"hidden":full?"grid h-dvh place-items-center":"relative pt-16"}>
          <div className={(full?"fixed bottom-5 left-1/2 -translate-x-1/2":"absolute right-0 top-1")+" z-30 flex gap-2 rounded-xl bg-slate-950/90 p-1 shadow-lg"}>
            <button className={button} aria-label="Verkleinern" onClick={()=>zoom(0.8)}><Minus size={16}/></button>
            <button className={button} aria-label="Ansicht zurücksetzen" onClick={reset}><Scan size={16}/>{Math.round(view.scale*100)}%</button>
            <button className={button} aria-label="Vergrößern" onClick={()=>zoom(1.25)}><Plus size={16}/></button>
            <button className={button+(fields?active:"")} title="Alle Sichtfelder ein- oder ausblenden" aria-label="Sichtfelder" aria-pressed={fields} onClick={()=>setFields(!fields)}><Fan size={16}/><span className="hidden sm:inline">Sichtfelder</span></button>
            {!editing && <button className={button} aria-label={full?"Vollbild verlassen":"Vollbild"} onClick={()=>setFull(!full)}>{full?<Minimize size={16}/>:<Maximize size={16}/>}</button>}
          </div>
          <div ref={frame} className="relative select-none overflow-hidden rounded-2xl bg-slate-900"
            style={{touchAction:"none",width:full?"min(100vw, "+(plan.image?aspect:4/3)*100+"dvh)":"100%"}}
            onClickCapture={event=>{if(suppress.current && event.detail){event.stopPropagation();event.preventDefault();}}}>
        <div ref={board} onClick={event => {
          if (!editing || busy || !current || !board.current) return;
          const rect = board.current.getBoundingClientRect();
          const previous = plan.pins[current.id];
          if (!previous) setFields(true);
          void save({...plan,pins:{...plan.pins,[current.id]:{...(previous ?? {angle:0,fov:90}),x:100*(event.clientX-rect.left)/rect.width,y:100*(event.clientY-rect.top)/rect.height}}});
        }} className={"relative overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 " + (plan.image ? "" : "aspect-[4/3] ") + (editing && current ? " cursor-crosshair" : "")}
          style={{transformOrigin:"top left",transform:"translate("+view.x+"px,"+view.y+"px) scale("+view.scale+")",backgroundImage:"linear-gradient(#33415555 1px,transparent 1px),linear-gradient(90deg,#33415555 1px,transparent 1px)",backgroundSize:"28px 28px"}}>
          {plan.image && <img alt="Grundriss" onLoad={event=>setAspect(event.currentTarget.naturalWidth/event.currentTarget.naturalHeight)} draggable={false} src={plan.image} className="block h-auto w-full"/>}
          {!plan.image && !hasPins && <p className="pointer-events-none absolute inset-0 grid place-items-center text-center text-sm text-slate-400">{current ? current.name+" hier platzieren" : "Wähle oben eine Kamera"}</p>}
          {editing && showLinks && <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full">
            {placed.flatMap(({id},index)=>placed.slice(index+1).map(({id:other})=>{
              if (selected && id!==selected && other!==selected) return null;
              const weight = connection(plan.pins,id,other);
              if (!weight) return null;
              const from = plan.pins[id], to = plan.pins[other];
              return <line key={id+":"+other} x1={from.x+"%"} y1={from.y+"%"} x2={to.x+"%"} y2={to.y+"%"}
                stroke={weight===3?"#fbbf24":"#22d3ee"} strokeWidth={3/view.scale} strokeDasharray="6 4" style={{filter:"drop-shadow(0 1px 2px black)"}}/>;
            }))}
          </svg>}
          <PlanMedia cameras={placed.map(camera => ({...camera,point:plan.pins[camera.id]}))}
            mode={editing || !visible || current ? "icons" : mode} select={id=>{hover("");select(id);}} moving={moving} scale={view.scale} fields={fields} hover={hover}/>
        </div></div>
        </div>
        <p hidden={full || starting} className="text-xs text-slate-400">{editing ? "Änderungen werden automatisch auf dem NVR gespeichert." : "Pin oder Kameranamen für die Livevorschau antippen."}</p>
      </section>
      <aside hidden={full || starting} className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900/80 p-3">
        {editing && current && <div className="space-y-3 border-b border-slate-700 pb-4 text-sm">
          <strong>{current.name}</strong><p>{current.last ? "Bewegung: "+new Date(current.last).toLocaleString("de-DE") : "Keine Bewegung gespeichert"}</p>
          {plan.pins[current.id] ? <div className="rounded-xl border border-cyan-900 bg-cyan-950/30 px-3 py-1">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold text-cyan-200">
              <input type="checkbox" className="size-5 accent-cyan-400" disabled={busy} checked={plan.pins[current.id].angle!==undefined} onChange={event=>{
                setFields(true);
                void save({...plan,pins:{...plan.pins,[current.id]:{...plan.pins[current.id],angle:event.target.checked?0:undefined}}});
              }}/>Sichtfeld anzeigen
            </label>
            {plan.pins[current.id].angle===undefined ? <p className="pb-2 text-xs text-slate-300">Aktivieren, um Richtung und Öffnungswinkel einzustellen.</p> :
              (["angle","fov"] as const).map(key=>{
                const direction = key==="angle";
                const label = direction ? "Blickrichtung" : "Öffnungswinkel";
                const value = plan.pins[current.id][key] ?? (direction?0:90);
                const updated = (degrees:number)=>({...plan,pins:{...plan.pins,[current.id]:{...plan.pins[current.id],[key]:degrees}}});
                return <label key={key} className="block border-t border-cyan-900/60 pt-3">
                  <span className="flex justify-between">{label}<b className="text-cyan-200">{value}°</b></span>
                  <input aria-label={label} type="range" min={direction?0:10} max={direction?359:180}
                    className="block h-11 w-full touch-none accent-cyan-400" disabled={busy} value={value}
                    onChange={event=>{setFields(true);setPlan(updated(event.target.valueAsNumber));}}
                    onPointerUp={event=>void save(updated(event.currentTarget.valueAsNumber))}
                    onKeyUp={event=>{if (/^(Arrow|Page|Home|End)/.test(event.key)) void save(plan);}}/>
                </label>;
              })}
          </div> : <p className="text-cyan-200">Zuerst auf dem Plan platzieren, dann das Sichtfeld einstellen.</p>}
          <div className="grid grid-cols-2 gap-3"><Link className={button+active+" col-span-2"} href={playback(current,current.last || undefined)}>Wiedergabe</Link>
          {plan.pins[selected] && placed.length>1 && <details className="col-span-2 rounded-xl border border-slate-700 p-3" onToggle={event=>{if(event.currentTarget.open) setShowLinks(true);}}>
            <summary className="cursor-pointer font-semibold">Verbundene Kameras</summary>
            <p className="my-2 text-xs text-slate-400">Cyan: automatisch · Gelb: manuell. Änderungen gelten in beide Richtungen.</p>
            {placed.filter(camera=>camera.id!==selected).map(camera=>{
              const weight = connection(plan.pins,selected,camera.id);
              const manual = typeof plan.pins[selected].links?.[camera.id] === "boolean";
              return <div key={camera.id} className="flex items-center gap-2 border-t border-slate-800">
                <label className="flex min-h-12 flex-1 items-center gap-2 py-1">
                  <input type="checkbox" className="size-4 accent-cyan-400" checked={!!weight} disabled={busy} onChange={event=>changeLink(camera.id,event.target.checked)}/>
                  <span>{camera.name}<small className={"block "+(manual?"text-amber-300":"text-slate-400")}>{manual?"Manuell":weight===2?"Sichtfelder überlappen":weight===0.5?"Nur bis 60 Sekunden Abstand":weight?"In der Nähe":"Nicht benachbart"}</small></span>
                </label>
                {manual && <button className={button} disabled={busy} onClick={()=>changeLink(camera.id)}>Auto</button>}
              </div>;
            })}
          </details>}
          {plan.pins[current.id] && <button className={button} disabled={busy} onClick={() => {
            const pins={...plan.pins};
            delete pins[current.id];
            for (const id of Object.keys(pins)) {
              const links={...pins[id].links};
              delete links[current.id];
              pins[id]={...pins[id],links};
            }
            void save({...plan,pins});
          }}>Pin entfernen</button>}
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
