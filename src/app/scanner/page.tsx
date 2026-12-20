"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Credentials, ScanResult, ScanRequest, ScanResponse } from "@/lib/types";
import { loadWallData, saveWallData, upsertWallCameras, wallCameraFromScan, type WallCamera } from "@/lib/cameraWall";
import { useToast } from "@/components/ToastProvider";

const defaultPorts = "80,81,88,443,554,2020,5000,8000,8080,8081,8554,8899,9000,10554,19443,34567,37777";
const thoroughPorts = "80,81,82,88,443,554,1554,2020,5000,5544,7070,8000,8001,8008,8080,8081,8090,8554,8888,8899,9000,10554,19443,34567,37777";
function parsePorts(input: string): number[] {
  const ports = input
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
  return Array.from(new Set(ports));
}

function normalizeCameraIp(value: string): string {
  const input = value.trim();
  if (!input) return "";
  try {
    const parsed = new URL(input.includes("://") ? input : `http://${input}`);
    return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  } catch {
    return input.toLowerCase().replace(/^\[|\]$/g, "").replace(/:\d+$/, "").split("%")[0];
  }
}

function wallCameraIdentityKeys(camera: WallCamera): string[] {
  return Array.from(
    new Set(
      [camera.ip, camera.id, ...camera.snapshotUris, ...camera.streamUris]
        .filter((value): value is string => Boolean(value))
        .map(normalizeCameraIp)
        .filter(Boolean)
    )
  );
}

function scanResultIdentityKeys(result: ScanResult): string[] {
  return Array.from(
    new Set(
      [
        result.ip,
        ...(result.streamUris ?? []),
        ...(result.snapshotUris ?? []),
        ...(result.vendor?.rtspUris ?? []),
        ...(result.vendor?.httpStreamUris ?? []),
        ...(result.vendor?.snapshotUris ?? []),
        ...(result.onvif?.xaddrs ?? []),
        ...(result.onvif?.rtspUris?.map((entry) => entry.uri) ?? []),
        ...(result.onvif?.snapshotUris?.map((entry) => entry.uri) ?? [])
      ]
        .filter((value): value is string => Boolean(value))
        .map(normalizeCameraIp)
        .filter(Boolean)
    )
  );
}

function buildCameraSummary(r: ScanResult, thumbnailLog?: string): string[] {
  const lines = [`Kamera gefunden: ${r.ip}`];
  if (r.mac) lines.push(`MAC-Adresse: ${r.mac}`);
  if (r.hostname) lines.push(`DNS/Hostname: ${r.hostname}`);
  if (r.primaryResolution) lines.push(`Auflösung: ${r.primaryResolution}`);
  if (r.ptz) lines.push("PTZ: Pan/Tilt/Zoom unterstützt.");
  if (r.manufacturer || r.model) {
    lines.push(`Gerät: ${[r.manufacturer, r.model].filter(Boolean).join(" · ")}`);
  } else {
    lines.push("Gerät: Hersteller/Modell noch nicht eindeutig erkannt.");
  }
  if (r.streamUris?.length) lines.push(`Stream-URLs: ${r.streamUris.length} erkannt.`);
  else lines.push("Stream-URLs: keine bestätigte URL erkannt.");
  if (r.snapshotUris?.length) lines.push(`Snapshot-URLs: ${r.snapshotUris.length} erkannt.`);
  else lines.push("Snapshot-URLs: keine bestätigte URL erkannt.");
  if (r.onvif?.ok) lines.push("ONVIF: erreichbar, Geräteinfos wurden abgefragt.");
  else if (r.onvif?.discoveryOnly) lines.push("ONVIF: XAddr/Endpoint gefunden, Tiefenanalyse nicht ausgeführt.");
  else if (r.onvif?.error) lines.push(`ONVIF: nicht erfolgreich (${r.onvif.error}).`);
  if (r.rtsp?.ok) lines.push("RTSP: erreichbar.");
  else if (r.rtsp?.discoveryOnly) lines.push("RTSP: Kandidaten vorhanden, nicht aktiv getestet.");
  else if (r.rtsp?.error) lines.push(`RTSP: nicht erfolgreich (${r.rtsp.error}).`);
  if (r.vendor?.profile && r.vendor.profile !== "Vendor-Katalog") {
    lines.push(`Vendor-Profil: ${r.vendor.profile}.`);
  }
  if (thumbnailLog) {
    lines.push(`Vorschau: ${thumbnailLog.includes("error") ? "nicht geladen, Details im Log." : "geprüft."}`);
  }
  return lines;
}

export default function HomePage() {
  const { toast } = useToast();
  const [cidr, setCidr] = useState("192.168.1.0/24");
  const [detectedSubnets, setDetectedSubnets] = useState<
    Array<{ interfaceName: string; ip: string; cidr: string }>
  >([]);
  const [ports, setPorts] = useState(defaultPorts);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showMultiCreds, setShowMultiCreds] = useState(false);
  const [multiCredsText, setMultiCredsText] = useState("");
  const [viewMode, setViewMode] = useState<"table" | "grid">("table");
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(0);
  const [copyWithCreds, setCopyWithCreds] = useState(true);
  const [includeThumbnails, setIncludeThumbnails] = useState(true);
  const [thumbnailsOnExpandOnly, setThumbnailsOnExpandOnly] = useState(false);
  const [verboseLog, setVerboseLog] = useState(true);
  const [deepProbe, setDeepProbe] = useState(true);
  const [timeoutMs, setTimeoutMs] = useState(1200);
  const [concurrency, setConcurrency] = useState(128);
  const [ack, setAck] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [savedCameraIps, setSavedCameraIps] = useState<Set<string>>(new Set());
  const [recordingCameraIps, setRecordingCameraIps] = useState<Set<string>>(new Set());
  const [hiddenExistingCount, setHiddenExistingCount] = useState(0);
  const [showSavedCameras, setShowSavedCameras] = useState(false);
  const [rawScanData, setRawScanData] = useState<ScanResponse | null>(null);

  const [loading, setLoading] = useState(false);
  const [scanStatus, setScanStatus] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<{
    percent: number;
    done?: number;
    total?: number;
    phase?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ScanResponse | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [thumbnailLog, setThumbnailLog] = useState<Record<string, string>>({});
  const [thumbnailState, setThumbnailState] = useState<
    Record<string, "idle" | "loading" | "ok" | "fail">
  >({});
  const [expandedIps, setExpandedIps] = useState<Record<string, boolean>>({});
  const runNonceRef = useRef(0);
  const activeRunNonceRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const latestResultsRef = useRef<Record<string, { ip: string; urls: string[]; credentials?: Credentials }>>({});
  const thumbQueueRef = useRef<string[]>([]);
  const thumbInFlightRef = useRef(0);
  const thumbSuccessRef = useRef(0);
  const thumbStopRef = useRef(false);
  const thumbPumpRef = useRef(false);
  const thumbRequestedRef = useRef<Set<string>>(new Set());
  const initialThumbIpsRef = useRef<Set<string>>(new Set());
  const savedCameraIpsRef = useRef<Set<string>>(new Set());
  const savedCameraIdentityKeysRef = useRef<Set<string>>(new Set());
  const hiddenExistingIpsRef = useRef<Set<string>>(new Set());

  function InfoTip(props: { tip: string }) {
    return (
      <span className="relative z-[9999] inline-flex shrink-0 align-middle group/info">
        <span
          className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-white/20 bg-slate-900 text-[10px] font-bold text-slate-300 shadow-sm hover:border-indigo-400 hover:text-white"
          aria-label="Info"
          role="img"
        >
          i
        </span>
        <span className="pointer-events-none absolute bottom-6 right-0 z-[9999] hidden w-64 rounded-md border border-indigo-400/20 bg-slate-950 px-3 py-2 text-[11px] font-normal leading-snug tracking-normal text-slate-100 shadow-2xl shadow-black/40 group-hover/info:block sm:left-1/2 sm:right-auto sm:-translate-x-1/2">
          {props.tip}
        </span>
      </span>
    );
  }

  function OptionCheck(props: {
    checked: boolean;
    disabled?: boolean;
    label: string;
    tip: string;
    onChange: (checked: boolean) => void;
  }) {
    const disabled = props.disabled ?? false;

    return (
      <label
        className={`relative flex min-h-9 items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 transition-colors ${
          disabled ? "cursor-not-allowed opacity-55" : "cursor-pointer hover:border-indigo-400/30 hover:bg-white/[0.06]"
        }`}
      >
        <span className="relative flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded border border-white/20 bg-white/5">
          {props.checked && (
            <svg className="h-3 w-3 text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          )}
          <input
            type="checkbox"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            checked={props.checked}
            disabled={disabled}
            onChange={(e) => props.onChange(e.target.checked)}
          />
        </span>
        <span className="min-w-0 flex-1 text-[11px] leading-tight text-slate-300">{props.label}</span>
        <InfoTip tip={props.tip} />
      </label>
    );
  }

  function apiUrl(path: string): string {
    return new URL(path, window.location.origin).toString();
  }

  const applySavedCameraState = useCallback((cameras: Awaited<ReturnType<typeof loadWallData>>["cameras"]): Set<string> => {
    const savedIps = new Set(cameras.map((camera) => normalizeCameraIp(camera.ip)).filter(Boolean));
    savedCameraIdentityKeysRef.current = new Set(cameras.flatMap(wallCameraIdentityKeys));
    savedCameraIpsRef.current = savedIps;
    setSavedCameraIps(savedIps);
    setRecordingCameraIps(
      new Set(cameras.filter((camera) => camera.recordEnabled).map((camera) => normalizeCameraIp(camera.ip)).filter(Boolean))
    );
    return savedIps;
  }, []);

  function getThumbUrlsForIp(ip: string): string[] {
    return latestResultsRef.current[ip]?.urls ?? [];
  }

  function indexResultsForThumbs(json: ScanResponse) {
    const map: Record<string, { ip: string; urls: string[]; credentials?: Credentials }> = {};
    for (const r of json.results) {
      const urls = Array.from(
        new Set(
          [
            ...(r.snapshotUris ?? []),
            ...(r.vendor?.snapshotUris ?? []),
            ...(r.onvif?.snapshotUris?.map((u) => u.uri).filter(Boolean) ?? []),
            ...(r.streamUris ?? []),
            ...(r.vendor?.rtspUris ?? []),
            ...(r.vendor?.httpStreamUris ?? []),
            ...(r.onvif?.rtspUris?.map((u) => u.uri).filter(Boolean) ?? []),
          ].filter((u): u is string => Boolean(u) && /^(?:https?|rtsps?):\/\//i.test(u.trim()))
        )
      ).slice(0, 4);
      map[r.ip] = {
        ip: r.ip,
        urls,
        credentials: r.credentials ?? r.onvif?.credentials ?? r.vendor?.credentials ?? r.rtsp?.credentials
      };
    }
    latestResultsRef.current = map;
  }

  async function fetchThumbnail(ip: string): Promise<void> {
    if (thumbStopRef.current) return;
    if (thumbnailState[ip] === "loading" || thumbnailState[ip] === "ok") return;

    const indexed = latestResultsRef.current[ip];
    const urls = (indexed?.urls ?? []).slice(0, 4);
    if (!urls.length) return;

    setThumbnailState((prev) => ({ ...prev, [ip]: "loading" }));
    try {
      const ac = new AbortController();
      const t = window.setTimeout(() => ac.abort(), 4500);
      const camResult = data?.results?.find((r) => r.ip === ip);
      const thumbCreds =
        indexed?.credentials ??
        camResult?.credentials ??
        (username.trim() || password.trim()
          ? { username: username.trim() || "admin", password }
          : undefined);

      const thumbRes = await fetch(apiUrl("/api/thumbnail"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          urls,
          size: 200,
          timeoutMs: 2200,
          fastAuth: true,
          credentials: thumbCreds,
          credentialsList: parsedCredsList.length ? parsedCredsList : undefined
        }),
        signal: ac.signal
      }).finally(() => window.clearTimeout(t));

      // Ignore outdated scan runs.
      if (activeRunNonceRef.current !== runNonceRef.current) return;

      if (!thumbRes.ok) {
        let logWritten = false;
        try {
          const ct = (thumbRes.headers.get("content-type") ?? "").toLowerCase();
          if (ct.includes("application/json")) {
            const j = (await thumbRes.json().catch(() => null)) as any;
            if (j?.error) {
              const lines = [String(j.error), ...(Array.isArray(j.log) ? j.log : [])];
              setThumbnailLog((prev) => ({
                ...prev,
                [ip]: lines.slice(0, verboseLog ? 60 : 12).join("\n")
              }));
              logWritten = true;
            } else {
              const txt = JSON.stringify(j).slice(0, 1200);
              setThumbnailLog((prev) => ({ ...prev, [ip]: txt }));
              logWritten = true;
            }
          } else {
            const txt = await thumbRes.text();
            setThumbnailLog((prev) => ({ ...prev, [ip]: txt.slice(0, 1200) }));
            logWritten = true;
          }
        } catch {
          // ignore
        }
        if (!logWritten) {
          setThumbnailLog((prev) => ({
            ...prev,
            [ip]: `Thumbnail proxy failed (HTTP ${thumbRes.status}).`
          }));
        }
        setThumbnailState((prev) => ({ ...prev, [ip]: "fail" }));
        return;
      }

      const contentType = (thumbRes.headers.get("content-type") ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        const j = (await thumbRes.json().catch(() => null)) as any;
        const lines = [String(j?.error ?? "Kein Vorschaubild."), ...(Array.isArray(j?.log) ? j.log : [])];
        setThumbnailLog((prev) => ({
          ...prev,
          [ip]: lines.slice(0, verboseLog ? 60 : 12).join("\n")
        }));
        setThumbnailState((prev) => ({ ...prev, [ip]: "fail" }));
        return;
      }

      const blob = await thumbRes.blob();
      if (!blob.size) return;
      const objectUrl = URL.createObjectURL(blob);
      if (runNonceRef.current !== activeRunNonceRef.current) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
        return;
      }
      setThumbnails((prev) => {
        const existing = prev[ip];
        if (existing) {
          try {
            if (existing.startsWith("blob:")) URL.revokeObjectURL(existing);
          } catch {
            // ignore
          }
        }
        return { ...prev, [ip]: objectUrl };
      });
      const src = thumbRes.headers.get("x-thumbnail-source");
      if (src) setThumbnailLog((prev) => ({ ...prev, [ip]: `OK: ${src}` }));

      const imgW = parseInt(
        thumbRes.headers.get("x-orig-width") || thumbRes.headers.get("x-image-width") || "0",
        10
      );
      const imgH = parseInt(
        thumbRes.headers.get("x-orig-height") || thumbRes.headers.get("x-image-height") || "0",
        10
      );
      if (imgW > 0 && imgH > 0) {
        setData((prev) => {
          if (!prev?.results) return prev;
          const updated = prev.results.map((item) => {
            if (item.ip !== ip) return item;
            if (item.primaryResolution) return item;
            const resLabel = `${imgW}×${imgH}`;
            return {
              ...item,
              primaryResolution: resLabel,
              resolutions: item.resolutions ?? [{ width: imgW, height: imgH, label: resLabel }]
            };
          });
          return { ...prev, results: updated };
        });
      }

      setThumbnailState((prev) => ({ ...prev, [ip]: "ok" }));
      thumbSuccessRef.current += 1;
    } catch {
      setThumbnailState((prev) => ({ ...prev, [ip]: "fail" }));
    }
  }

  function pumpThumbQueue() {
    if (thumbPumpRef.current) return;
    thumbPumpRef.current = true;

    const tick = () => {
      const maxConcurrency = 4;
      while (
        !thumbStopRef.current &&
        thumbInFlightRef.current < maxConcurrency &&
        thumbQueueRef.current.length > 0
      ) {
        const ip = thumbQueueRef.current.shift()!;
        thumbInFlightRef.current += 1;
        void fetchThumbnail(ip).finally(() => {
          thumbInFlightRef.current = Math.max(0, thumbInFlightRef.current - 1);
          tick();
        });
      }

      if (
        thumbStopRef.current ||
        (thumbInFlightRef.current === 0 && thumbQueueRef.current.length === 0)
      ) {
        thumbPumpRef.current = false;
      }
    };

    tick();
  }

  useEffect(() => {
    const refreshSavedCameras = () => {
      void loadWallData().then((data) => applySavedCameraState(data.cameras));
    };

    refreshSavedCameras();
    window.addEventListener("onvifscanner:wall-updated", refreshSavedCameras);
    fetch("/api/network")
      .then((r) => r.json())
      .then((netData) => {
        if (netData?.primaryCidr) {
          setCidr((prev) => (prev === "192.168.1.0/24" ? netData.primaryCidr : prev));
        }
        if (Array.isArray(netData?.subnets)) {
          setDetectedSubnets(netData.subnets);
        }
      })
      .catch(() => {});

    return () => window.removeEventListener("onvifscanner:wall-updated", refreshSavedCameras);
  }, [applySavedCameraState]);

  async function saveToWall(results: ScanResult[]) {
    try {
      const credentials = username.trim() ? { username: username.trim(), password } : undefined;
      const additions = results.map((result) => wallCameraFromScan(result, credentials));
      const current = await loadWallData();
      const next = upsertWallCameras(current.cameras, additions);
      await saveWallData({ cameras: next, columns: current.columns, refresh: current.refresh });
      applySavedCameraState(next);
      const savedNow = new Set(results.map((result) => normalizeCameraIp(result.ip)));
      setData((currentData) =>
        currentData
          ? { ...currentData, results: currentData.results.filter((result) => !savedNow.has(normalizeCameraIp(result.ip))) }
          : currentData
      );
      for (const ip of savedNow) hiddenExistingIpsRef.current.add(ip);
      setHiddenExistingCount(hiddenExistingIpsRef.current.size);
      if (results.length === 1) {
        toast.success(`Kamera ${results[0].ip} zu den Monitoren hinzugefügt.`);
      } else {
        toast.success(`${results.length} Kameras zu den Monitoren hinzugefügt.`);
      }
    } catch {
      toast.error("Fehler beim Speichern unter Monitore.");
    }
  }

  async function removeFromWall(ip: string) {
    if (!confirm(`Möchtest du die Kamera (${ip}) wirklich von den Monitoren entfernen?`)) return;
    try {
      const current = await loadWallData();
      const normalizedIp = normalizeCameraIp(ip);
      const next = current.cameras.filter(
        (camera) => normalizeCameraIp(camera.ip) !== normalizedIp && camera.id !== ip
      );
      await saveWallData({ cameras: next, columns: current.columns, refresh: current.refresh });
      applySavedCameraState(next);
      toast.info(`Kamera ${ip} von den Monitoren entfernt.`);
    } catch {
      toast.error("Fehler beim Entfernen von den Monitoren.");
    }
  }

  function RecordingBadge({ ip }: { ip: string }) {
    if (!recordingCameraIps.has(normalizeCameraIp(ip))) return null;
    return (
      <Link
        href={`/wiedergabe?search=${encodeURIComponent(ip)}`}
        className="inline-flex items-center gap-1 rounded bg-rose-500/20 border border-rose-500/50 px-2 py-0.5 text-[10px] font-bold text-rose-300 hover:bg-rose-500/30 transition shadow-sm animate-pulse"
        title="Aufnahme aktiv – Klick zum Aufnahmen-Archiv"
      >
        <span className="relative flex h-1.5 w-1.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-80"></span>
          <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-rose-500"></span>
        </span>
        <span>Aufnahme aktiv</span>
      </Link>
    );
  }

  function WallSaveButton({ result, compact = false }: { result: ScanResult; compact?: boolean }) {
    const saved = savedCameraIps.has(normalizeCameraIp(result.ip));
    return (
      <button
        type="button"
        onClick={() => {
          if (saved) {
            void removeFromWall(result.ip);
          } else {
            void saveToWall([result]);
          }
        }}
        className={`${compact ? "px-2 py-1 text-[10px]" : "px-2.5 py-1.5 text-xs"} rounded-lg border font-semibold transition ${
          saved
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-rose-500/20 hover:text-rose-300 hover:border-rose-500/40"
            : "border-indigo-500/30 bg-indigo-500/10 text-indigo-200 hover:bg-indigo-500/20"
        }`}
        title={saved ? "Kamera ist unter Monitore gespeichert. Klicken, um sie zu entfernen." : "Kamera zu Monitore hinzufügen"}
      >
        {saved ? "✓ Monitore" : "+ Monitore"}
      </button>
    );
  }

  function enqueueThumb(ip: string) {
    if (!includeThumbnails) return;
    if (thumbStopRef.current) return;
    if (thumbnailState[ip] === "ok" || thumbnailState[ip] === "loading") return;
    const urls = getThumbUrlsForIp(ip);
    if (!urls.length) return;
    if (thumbRequestedRef.current.has(ip)) return;
    thumbRequestedRef.current.add(ip);
    if (!thumbQueueRef.current.includes(ip)) thumbQueueRef.current.push(ip);
    pumpThumbQueue();
  }

  function refreshAllThumbnails() {
    if (!data?.results?.length) return;
    for (const r of data.results) {
      thumbRequestedRef.current.delete(r.ip);
      setThumbnailState((prev) => ({ ...prev, [r.ip]: "idle" }));
      enqueueThumb(r.ip);
    }
  }

  useEffect(() => {
    if (!autoRefreshSec || autoRefreshSec <= 0) return;
    if (!data?.results?.length || loading) return;
    const interval = setInterval(() => {
      refreshAllThumbnails();
    }, autoRefreshSec * 1000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefreshSec, data?.results?.length, loading]);

  const parsedCredsList: Credentials[] = useMemo(() => {
    if (!multiCredsText.trim()) return [];
    const lines = multiCredsText.split("\n");
    const list: Credentials[] = [];
    const baseUser = username.trim() || "admin";

    for (const l of lines) {
      const trimmed = l.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) continue;
      const colon = trimmed.indexOf(":");
      if (colon >= 0) {
        const u = trimmed.slice(0, colon).trim();
        const p = trimmed.slice(colon + 1);
        const finalUser = u || baseUser;
        list.push({ username: finalUser, password: p });
      } else {
        // Line has no colon: The user entered just a password!
        list.push({ username: baseUser, password: trimmed });
        if (baseUser !== "admin") {
          list.push({ username: "admin", password: trimmed });
        }
      }
    }
    const deduped: Credentials[] = [];
    for (const c of list) {
      if (!deduped.some((x) => x.username === c.username && x.password === c.password)) {
        deduped.push(c);
      }
    }
    return deduped;
  }, [multiCredsText, username]);

  const isSingleIp = useMemo(() => {
    const pfx = cidr.trim().split("/")[1];
    return !pfx || parseInt(pfx, 10) === 32;
  }, [cidr]);

  const request: ScanRequest = useMemo(
    () => ({
      preset: isSingleIp ? "cidr" : "auto",
      cidr,
      ports: parsePorts(ports),
      credentials:
        username.trim() || password.trim()
          ? { username: username.trim() || "admin", password }
          : undefined,
      credentialsList: parsedCredsList.length ? parsedCredsList : undefined,
      timeoutMs,
      concurrency,
      deepProbe,
      includeThumbnails,
      acknowledgeAuthorizedNetwork: ack
    }),
    [
      ack,
      cidr,
      concurrency,
      deepProbe,
      includeThumbnails,
      isSingleIp,
      parsedCredsList,
      password,
      ports,
      timeoutMs,
      username
    ]
  );

  async function runScan(overrideReq?: Partial<ScanRequest>) {
    const activeRequest: ScanRequest = { ...request, ...overrideReq };
    runNonceRef.current += 1;
    const runNonce = runNonceRef.current;
    activeRunNonceRef.current = runNonce;
    abortRef.current?.abort();
    const abortController = new AbortController();
    abortRef.current = abortController;
    setError(null);
    setLoading(true);
    setScanStatus(overrideReq ? "Tiefen-Scan startet (ältere & langsame Kameras)…" : "Scan startet…");
    setScanProgress({ percent: 2 });
    setData(null);
    setRawScanData(null);
    setExpandedIps({});
    hiddenExistingIpsRef.current = new Set();
    setHiddenExistingCount(0);

    try {
      const wallData = await loadWallData();
      applySavedCameraState(wallData.cameras);
    } catch {
      // Der zuletzt bekannte Stand reicht als Fallback aus.
    }

    const isExistingCamera = (result: ScanResult) =>
      scanResultIdentityKeys(result).some((key) => savedCameraIdentityKeysRef.current.has(key));
    const hideExistingCamera = (result: ScanResult) => {
      const ip = normalizeCameraIp(result.ip);
      if (!hiddenExistingIpsRef.current.has(ip)) {
        hiddenExistingIpsRef.current.add(ip);
        setHiddenExistingCount(hiddenExistingIpsRef.current.size);
      }
    };
    const filterScanResponse = (response: ScanResponse, includeSaved: boolean): ScanResponse => ({
      ...response,
      results: response.results.filter((result) => {
        if (!isExistingCamera(result)) return true;
        hideExistingCamera(result);
        return includeSaved;
      })
    });

    const resetThumbs = () => {
      setThumbnails((prev) => {
        for (const v of Object.values(prev)) {
          try {
            if (v.startsWith("blob:")) URL.revokeObjectURL(v);
          } catch {
            // ignore
          }
        }
        return {};
      });
      setThumbnailLog({});
      setThumbnailState({});
      thumbQueueRef.current = [];
      thumbInFlightRef.current = 0;
      thumbSuccessRef.current = 0;
      thumbStopRef.current = false;
      thumbRequestedRef.current = new Set();
      initialThumbIpsRef.current = new Set();
    };

    function enqueueInitialThumbs(json: ScanResponse) {
      if (!includeThumbnails) return;
      const count = thumbnailsOnExpandOnly ? 4 : Math.min(8, json.results.length);
      const ips = json.results.map((r) => r.ip).slice(0, count);
      for (const ip of ips) {
        initialThumbIpsRef.current.add(ip);
        enqueueThumb(ip);
      }
    }

    try {
      resetThumbs();
      const res = await fetch(apiUrl("/api/scan/stream"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(activeRequest),
        signal: abortController.signal
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error ?? `Scan fehlgeschlagen (HTTP ${res.status}).`);
      }

      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream") && res.body) {
        const scanMode = activeRequest.preset;
        const phaseFractions: Record<string, number> = {
          discovery: 0,
          onvif: 0,
          cidr: 0,
          vendor: 0
        };
        let maxPercent = 2;

        const updateMonotonicProgress = (
          detail?: { done?: number; total?: number; phase?: string },
          floorPercent?: number
        ) => {
          let computed = 2;
          if (scanMode === "ws-discovery") {
            const disc = Math.max(phaseFractions.discovery, phaseFractions.onvif);
            computed = 2 + disc * 73 + phaseFractions.vendor * 23;
          } else if (scanMode === "cidr") {
            computed = 2 + phaseFractions.cidr * 76 + phaseFractions.vendor * 20;
          } else {
            const disc = Math.max(phaseFractions.discovery, phaseFractions.onvif);
            computed = 2 + disc * 12 + phaseFractions.cidr * 66 + phaseFractions.vendor * 18;
          }
          if (floorPercent !== undefined) {
            computed = Math.max(computed, floorPercent);
          }
          maxPercent = Math.min(100, Math.max(maxPercent, computed));
          setScanProgress((prev) => ({
            percent: maxPercent,
            done: detail?.done ?? prev?.done,
            total: detail?.total ?? prev?.total,
            phase: detail?.phase ?? prev?.phase
          }));
        };

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (line.startsWith("data: ")) {
              try {
                const event = JSON.parse(line.slice(6));
                if (event.type === "item" && event.item?.ip) {
                  const item: ScanResult = event.item;
                  setRawScanData((prevRaw) => {
                    const existingRaw = prevRaw?.results ? [...prevRaw.results] : [];
                    const rIdx = existingRaw.findIndex((x) => x.ip === item.ip);
                    if (rIdx >= 0) existingRaw[rIdx] = { ...existingRaw[rIdx], ...item };
                    else existingRaw.push(item);
                    return {
                      meta: prevRaw?.meta ?? { mode: "auto", startedAt: new Date().toISOString(), durationMs: 0 },
                      results: existingRaw,
                      warnings: prevRaw?.warnings
                    };
                  });
                  if (isExistingCamera(item) && !showSavedCameras) {
                    hideExistingCamera(item);
                    continue;
                  }
                  if (isExistingCamera(item)) {
                    hideExistingCamera(item);
                  }
                  setData((prev) => {
                    const existingResults = prev?.results ? [...prev.results] : [];
                    const idx = existingResults.findIndex((x) => x.ip === item.ip);
                    if (idx >= 0) {
                      existingResults[idx] = { ...existingResults[idx], ...item };
                    } else {
                      existingResults.push(item);
                    }
                    const updatedResponse: ScanResponse = {
                      meta: prev?.meta ?? { mode: "auto", startedAt: new Date().toISOString(), durationMs: 0 },
                      results: existingResults,
                      warnings: prev?.warnings
                    };
                    indexResultsForThumbs(updatedResponse);
                    if (!thumbnailsOnExpandOnly) {
                      enqueueThumb(item.ip);
                    }
                    return updatedResponse;
                  });
                } else if (event.type === "progress") {
                  if (event.total > 0) {
                    const frac = Math.min(1, Math.max(0, event.done / event.total));
                    if (typeof event.phase === "string" && event.phase in phaseFractions) {
                      phaseFractions[event.phase] = Math.max(phaseFractions[event.phase], frac);
                    }
                    updateMonotonicProgress({ done: event.done, total: event.total, phase: event.phase });
                  }
                  if (event.message && event.message !== "ping") {
                    setScanStatus(event.message);
                  }
                } else if (event.type === "phase") {
                  if (event.status === "start") {
                    if (event.phase === "discovery") {
                      updateMonotonicProgress({ phase: "discovery" }, 5);
                    } else if (event.phase === "cidr") {
                      updateMonotonicProgress({ phase: "cidr" }, 8);
                    } else if (event.phase === "vendor") {
                      phaseFractions.discovery = 1;
                      phaseFractions.cidr = 1;
                      updateMonotonicProgress({ phase: "vendor" }, 80);
                    }
                  } else if (event.status === "done") {
                    if (event.phase === "discovery") {
                      phaseFractions.discovery = 1;
                      phaseFractions.onvif = 1;
                      updateMonotonicProgress();
                    } else if (event.phase === "cidr") {
                      phaseFractions.cidr = 1;
                      updateMonotonicProgress();
                    } else if (event.phase === "vendor") {
                      phaseFractions.vendor = 1;
                      updateMonotonicProgress(undefined, 98);
                    }
                  }
                  if (event.message) {
                    setScanStatus(event.message);
                  }
                } else if (event.type === "result") {
                  updateMonotonicProgress(undefined, 100);
                  setRawScanData(event.result);
                  const filteredResult = filterScanResponse(event.result, showSavedCameras);
                  setData(filteredResult);
                  indexResultsForThumbs(filteredResult);
                  enqueueInitialThumbs(filteredResult);
                } else if (event.type === "error") {
                  setError(event.error);
                }
              } catch {
                // ignore partial JSON chunk
              }
            }
          }
        }
      } else {
        const json = (await res.json().catch(() => ({}))) as ScanResponse;
        if (!res.ok) throw new Error(json.error ?? "Scan fehlgeschlagen.");
        setRawScanData(json);
        const filteredResult = filterScanResponse(json, showSavedCameras);
        setData(filteredResult);
        indexResultsForThumbs(filteredResult);
        enqueueInitialThumbs(filteredResult);
      }
    } catch (e) {
      if (abortController.signal.aborted) {
        setError("Scan abgebrochen.");
        toast.info("Scan abgebrochen.");
      } else {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        toast.error(`Scan fehlgeschlagen: ${msg}`);
      }
    } finally {
      setLoading(false);
      setScanStatus(null);
      setScanProgress(null);
    }
  }

  function stopScan() {
    toast.info("Scan wird gestoppt...");
    abortRef.current?.abort();
  }

  function handleDetailsToggle(ip: string, open: boolean) {
    setExpandedIps((prev) => ({ ...prev, [ip]: open }));
    if (!includeThumbnails) return;
    if (!thumbnailsOnExpandOnly) return;
    if (!open) return;
    // Enqueue thumbnail when a row is expanded.
    enqueueThumb(ip);
  }

  function addCredsIfWanted(url: string, cameraCreds?: Credentials): string {
    if (!copyWithCreds) return url;
    const effUser = cameraCreds?.username || username.trim() || "admin";
    const effPass = cameraCreds?.password !== undefined ? cameraCreds.password : password;
    if (!effUser && !effPass) return url;
    try {
      const u = new URL(url);
      if (u.username || u.password) return url;
      if (u.searchParams.has("user") || u.searchParams.has("password")) return url;
      if (effUser) u.username = effUser;
      if (effPass) u.password = effPass;
      return u.toString();
    } catch {
      // non-standard URLs (some RTSP variants) are left untouched
      return url;
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("In die Zwischenablage kopiert!");
    } catch {
      const el = document.createElement("textarea");
      el.value = text;
      el.style.position = "fixed";
      el.style.left = "-9999px";
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
      toast.success("In die Zwischenablage kopiert!");
    }
  }

  function PreviewThumb(props: { result: ScanResult; compact?: boolean; large?: boolean }) {
    const r = props.result;
    const size = props.large ? "h-48 w-full aspect-video" : props.compact ? "h-20 w-28" : "h-14 w-24";
    if (thumbnails[r.ip]) {
      return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={thumbnails[r.ip]}
          alt={`Preview ${r.ip}`}
          className={`${size} rounded-xl border border-white/10 object-cover shadow-lg transition-transform hover:scale-[1.01]`}
        />
      );
    }

    const log = thumbnailLog[r.ip] ?? "";
    const lower = log.toLowerCase();
    let label = "Kein Bild";
    if (thumbnailState[r.ip] === "loading") label = "Lädt…";
    else if (lower.includes("digest") && lower.includes("401")) label = "Digest nötig";
    else if (lower.includes("401")) label = "Auth nötig";
    else if (
      includeThumbnails &&
      thumbnailsOnExpandOnly &&
      !expandedIps[r.ip] &&
      !initialThumbIpsRef.current.has(r.ip)
    ) {
      label = "Aufklappen";
    }

    return (
      <div className={`${size} flex items-center justify-center rounded-xl border border-white/5 bg-white/5 text-center text-[10px] font-medium uppercase tracking-wider text-slate-500`}>
        {label}
      </div>
    );
  }

  function UrlRow(props: { label: string; url: string; isApi?: boolean; cameraCreds?: Credentials }) {
    const effective = addCredsIfWanted(props.url, props.cameraCreds);
    return (
      <div className="flex flex-col gap-1.5 rounded-lg border border-white/5 bg-white/[0.03] p-2 sm:flex-row sm:items-center sm:gap-2 sm:border-0 sm:bg-transparent sm:p-0">
        <div className="shrink-0 text-xs font-semibold text-slate-400 sm:w-28 sm:font-normal">{props.label}</div>
        {props.isApi ? (
          <span
            className="min-w-0 flex-1 break-all font-mono text-[11px] text-slate-500 sm:truncate"
            title={effective}
          >
            {effective}
          </span>
        ) : (
          <a
            className="min-w-0 flex-1 break-all font-mono text-[11px] text-indigo-300 hover:text-indigo-200 sm:truncate"
            href={effective}
            target="_blank"
            rel="noreferrer"
            title={effective}
          >
            {effective}
          </a>
        )}
        <button
          className="self-start rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-xs text-slate-200 hover:bg-slate-900 sm:self-auto"
          onClick={() => copy(effective)}
          type="button"
        >
          Kopieren
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <section className="glass-panel relative overflow-hidden rounded-2xl p-4 sm:p-6 shadow-xl">
        {/* Decorative background glow */}
        <div className="absolute top-0 right-0 -mt-10 w-48 h-48 rounded-full bg-indigo-500/10 blur-[60px] pointer-events-none" />

        <div className="relative z-10 flex flex-col gap-4">
          <div className="border-b border-white/5 pb-3">
            <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
              <h1 className="text-xl sm:text-2xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-white to-white/70 tracking-tight">
                Netzwerk-Scanner
              </h1>
              <button
                type="button"
                onClick={() => setShowAdvanced(!showAdvanced)}
                className="text-xs text-indigo-300 hover:text-white font-medium flex items-center gap-1.5 transition px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 active:scale-95 shadow-sm"
              >
                <span>⚙️</span>
                <span>{showAdvanced ? "Weniger Optionen" : "Erweiterte Optionen"}</span>
              </button>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              ONVIF & RTSP Kameras im lokalen Netzwerk automatisch erkennen
            </p>
          </div>

          {/* Primary Quick-Scan Bar */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-start">
            {/* IP / Subnet */}
            <div className="sm:col-span-5 flex flex-col gap-1.5">
              <label className="text-[11px] font-medium text-slate-300">
                IP-Bereich / Subnetz
              </label>
              <input
                className="glass-input w-full rounded-xl px-3 py-2 text-sm outline-none font-mono"
                value={cidr}
                placeholder="z. B. 192.168.1.0/24"
                onChange={(e) => setCidr(e.target.value)}
              />
              {detectedSubnets.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <span className="text-[10px] text-slate-500 font-medium">Netz:</span>
                  {detectedSubnets.map((sub) => (
                    <button
                      key={`${sub.interfaceName}-${sub.cidr}`}
                      type="button"
                      onClick={() => setCidr(sub.cidr)}
                      className={`rounded px-1.5 py-0.5 text-[10px] font-mono transition border ${
                        cidr === sub.cidr
                          ? "bg-indigo-500/30 text-indigo-200 border-indigo-500/50 font-bold shadow-sm"
                          : "bg-white/5 text-slate-400 border-white/10 hover:bg-white/10 hover:text-white"
                      }`}
                      title={`Interface ${sub.interfaceName} (${sub.ip})`}
                    >
                      {sub.cidr}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Optional Credentials */}
            <div className="sm:col-span-4 flex min-w-0 flex-col gap-1.5">
              <div className="grid grid-cols-2 gap-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label className="text-[11px] font-medium text-slate-300">
                    Benutzer
                  </label>
                  <input
                    className="glass-input w-full min-w-0 rounded-xl px-3 py-2 text-sm outline-none"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="admin"
                    autoComplete="username"
                  />
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label className="text-[11px] font-medium text-slate-300">
                    Passwort
                  </label>
                  <div className="relative min-w-0">
                    <input
                      className="glass-input w-full min-w-0 rounded-xl py-2 pl-3 pr-10 text-sm outline-none"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="••••••"
                      autoComplete="off"
                      name="camera-scan-credential"
                      data-1p-ignore="true"
                      data-lpignore="true"
                      data-form-type="other"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((visible) => !visible)}
                      className="absolute inset-y-0 right-0 inline-flex w-10 items-center justify-center rounded-r-xl text-slate-400 transition hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60"
                      aria-label={showPassword ? "Passwort ausblenden" : "Passwort anzeigen"}
                      title={showPassword ? "Passwort ausblenden" : "Passwort anzeigen"}
                    >
                      {showPassword ? (
                        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3 3l18 18M10.6 10.7a2 2 0 002.7 2.7M9.9 4.2A10.8 10.8 0 0112 4c5.5 0 9.5 5.2 9.5 8a8.8 8.8 0 01-2.1 3.8M6.6 6.6C4 8.2 2.5 10.6 2.5 12c0 2.8 4 8 9.5 8a10 10 0 004.1-.9" />
                        </svg>
                      ) : (
                        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M2.5 12C2.5 9.2 6.5 4 12 4s9.5 5.2 9.5 8-4 8-9.5 8-9.5-5.2-9.5-8z" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMultiCreds((current) => !current)}
                className="self-start text-[10px] font-semibold text-indigo-300 transition hover:text-white"
                aria-expanded={showMultiCreds}
              >
                {showMultiCreds ? "− Weitere Zugangsdaten schließen" : "+ Weitere Zugangsdaten"}
                {parsedCredsList.length > 0 ? ` (${parsedCredsList.length})` : ""}
              </button>
            </div>

            {/* Scan Button */}
            <div className="sm:col-span-3 flex min-w-0 flex-col gap-1.5">
              <span className="text-[11px] font-medium text-slate-300">Suche</span>
              <div className="flex min-w-0 items-center gap-2">
                <button
                  className="inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 font-semibold text-white shadow-lg shadow-indigo-950 transition-all hover:bg-indigo-500 active:scale-95 disabled:opacity-50"
                  onClick={() => void runScan()}
                  disabled={loading}
                >
                  {loading ? (
                    <svg className="h-4 w-4 animate-spin text-white" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                  ) : (
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>
                  )}
                  <span>{loading ? "Sucht…" : "Scannen"}</span>
                </button>

                {!loading && (
                  <button
                    type="button"
                    onClick={() => {
                      setPorts(thoroughPorts);
                      setTimeoutMs(2600);
                      setConcurrency(48);
                      setDeepProbe(true);
                      void runScan({
                        ports: parsePorts(thoroughPorts),
                        timeoutMs: 2600,
                        concurrency: 48,
                        deepProbe: true,
                      });
                    }}
                    className="h-10 shrink-0 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 active:scale-95"
                    title="Gründlicher Tiefen-Scan mit längerem Timeout (2,6s), 25 Legacy-Ports & SSDP/UPnP – ideal für ältere oder langsame WLAN-Kameras"
                  >
                    Gründlich
                  </button>
                )}

                {loading && (
                  <button
                    type="button"
                    onClick={stopScan}
                    className="h-10 shrink-0 rounded-xl border border-rose-500/40 bg-rose-950/30 px-3 text-xs font-semibold text-rose-300 transition hover:bg-rose-950/60"
                  >
                    Stop
                  </button>
                )}
              </div>
            </div>
          </div>

          {showMultiCreds ? (
            <div className="rounded-xl border border-indigo-500/25 bg-indigo-950/20 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-200">Weitere Zugangsdaten</div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    Eine Kombination pro Zeile als <span className="font-mono text-slate-300">Benutzer:Passwort</span>. Nur ein Passwort verwendet den Benutzer aus dem Hauptfeld.
                  </div>
                </div>
                {parsedCredsList.length > 0 ? (
                  <span className="rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold text-indigo-200">
                    {parsedCredsList.length} weitere Logins
                  </span>
                ) : null}
              </div>
              <textarea
                rows={3}
                value={multiCredsText}
                onChange={(event) => setMultiCredsText(event.target.value)}
                placeholder={"admin:passwort1\nviewer:passwort2\nweiteres-passwort"}
                className="glass-input mt-2.5 w-full resize-y rounded-lg p-2.5 font-mono text-xs outline-none"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          ) : null}

          {/* Progress Indicator */}
          {loading && (
            <div className="overflow-hidden rounded-xl border border-indigo-500/30 bg-slate-950/60 p-3 shadow-lg">
              <div className="flex items-center justify-between text-xs text-indigo-300 font-medium">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-indigo-400 animate-ping" />
                  {scanStatus ?? "Scan läuft…"}
                </span>
                {scanProgress ? (
                  <span className="font-mono text-slate-400">
                    {Math.round(scanProgress.percent)}%
                    {scanProgress.total && scanProgress.total > 0 ? ` (${scanProgress.done ?? 0}/${scanProgress.total})` : ""}
                    {hiddenExistingCount > 0 ? ` • ${hiddenExistingCount} vorhanden` : ""}
                  </span>
                ) : (
                  <span className="text-slate-400">
                    {data?.results.length ?? 0} neue Kamera(s)
                    {hiddenExistingCount > 0 ? ` • ${hiddenExistingCount} bereits gespeichert` : ""}
                  </span>
                )}
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-cyan-400 to-emerald-400 transition-all duration-300 ease-out"
                  style={{ width: `${Math.min(100, Math.max(2, scanProgress?.percent ?? 2))}%` }}
                />
              </div>
            </div>
          )}

          {/* Collapsible Advanced Options Drawer */}
          {showAdvanced && (
            <div className="rounded-xl border border-white/10 bg-black/40 p-4 space-y-3.5 animate-fadeIn">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-slate-400">Ports (kommagetrennt)</span>
                  <input
                    className="glass-input rounded-lg px-2.5 py-1.5 text-xs outline-none font-mono"
                    value={ports}
                    onChange={(e) => setPorts(e.target.value)}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-slate-400">Timeout (ms)</span>
                  <input
                    className="glass-input rounded-lg px-2.5 py-1.5 text-xs outline-none"
                    type="number"
                    min={200}
                    max={10000}
                    step={100}
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(Number(e.target.value))}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-slate-400">Gleichzeitige Anfragen</span>
                  <input
                    className="glass-input rounded-lg px-2.5 py-1.5 text-xs outline-none"
                    type="number"
                    min={1}
                    value={concurrency}
                    onChange={(e) => setConcurrency(Number(e.target.value))}
                  />
                </label>
              </div>

              {/* Checkboxes */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <OptionCheck
                  checked={includeThumbnails}
                  label="Vorschaubilder"
                  tip="Ruft Schnappschüsse der Kameras für das Dashboard ab."
                  onChange={setIncludeThumbnails}
                />
                <OptionCheck
                  checked={deepProbe}
                  label="Tiefenanalyse (ONVIF)"
                  tip="Fragt zusätzliche ONVIF/RTSP Stream-Profile ab."
                  onChange={setDeepProbe}
                />
                <OptionCheck
                  checked={copyWithCreds}
                  label="Logins in Stream-URLs"
                  tip="Fügt Benutzer/Passwort beim Kopieren in die RTSP-URL ein."
                  onChange={setCopyWithCreds}
                />
                <OptionCheck
                  checked={verboseLog}
                  label="Ausführliches Log"
                  tip="Protokolliert detaillierte Verbindungsversuche."
                  onChange={setVerboseLog}
                />
              </div>
            </div>
          )}
        </div>

        {error ? (
          <div className="mt-4 rounded-xl border border-red-900/50 bg-red-950/40 p-3 text-xs text-red-200">
            {error}
          </div>
        ) : null}
      </section>

      <section className="glass-panel overflow-hidden relative rounded-3xl p-4 sm:p-6 md:p-8 mt-4">
        <div className="relative z-10">
          <div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-2xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-400 to-cyan-400 tracking-tight">
                Ergebnisse
              </h2>
              {data?.results.length ? (
                <div className="flex items-center gap-1 rounded-xl bg-white/5 p-1 border border-white/10">
                  <button
                    type="button"
                    onClick={() => setViewMode("table")}
                    className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      viewMode === "table" ? "bg-indigo-600 text-white shadow-md" : "text-slate-400 hover:text-white"
                    }`}
                  >
                    <span>📋</span> Liste
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("grid")}
                    className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      viewMode === "grid" ? "bg-indigo-600 text-white shadow-md" : "text-slate-400 hover:text-white"
                    }`}
                  >
                    <span>🖼️</span> Dashboard
                  </button>
                </div>
              ) : null}
            </div>

            {data ? (
              <div className="flex flex-wrap items-center gap-2">
                {data.results.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => saveToWall(data.results)}
                    className="flex items-center gap-1.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1.5 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/20"
                    title="Alle neuen Kameras unter Monitore speichern"
                  >
                    <span>＋</span>
                    <span>Alle neuen zu Monitore</span>
                  </button>
                ) : null}
                <Link
                  href="/monitore"
                  className="touch-manipulation cursor-pointer relative z-10 flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-white/10 hover:text-white active:scale-95"
                >
                  Monitore öffnen
                </Link>
                {data.results.length > 0 ? (
                  <>
                    <button
                      type="button"
                      onClick={refreshAllThumbnails}
                      className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:bg-white/10 hover:text-white transition"
                      title="Alle Vorschaubilder jetzt neu laden"
                    >
                      <span className={Object.values(thumbnailState).some((s) => s === "loading") ? "animate-spin" : ""}>🔄</span>
                      <span>Refresh</span>
                    </button>
                    <select
                      value={autoRefreshSec}
                      onChange={(e) => setAutoRefreshSec(Number(e.target.value))}
                      className="rounded-xl border border-white/10 bg-slate-900 px-2 py-1.5 text-xs font-semibold text-slate-300 outline-none hover:border-white/20"
                    >
                      <option value={0}>Auto: Aus</option>
                      <option value={10}>Auto: 10s</option>
                      <option value={30}>Auto: 30s</option>
                      <option value={60}>Auto: 60s</option>
                    </select>
                  </>
                ) : null}
                {hiddenExistingCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      const nextVal = !showSavedCameras;
                      setShowSavedCameras(nextVal);
                      if (rawScanData) {
                        const isExisting = (result: ScanResult) =>
                          scanResultIdentityKeys(result).some((key) => savedCameraIdentityKeysRef.current.has(key));
                        const updated: ScanResponse = {
                          ...rawScanData,
                          results: nextVal
                            ? rawScanData.results
                            : rawScanData.results.filter((r) => !isExisting(r))
                        };
                        setData(updated);
                        indexResultsForThumbs(updated);
                        if (includeThumbnails && !thumbnailsOnExpandOnly) {
                          for (const r of updated.results.slice(0, 12)) enqueueThumb(r.ip);
                        }
                      }
                    }}
                    className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      showSavedCameras
                        ? "border-indigo-400/40 bg-indigo-500/20 text-indigo-200 hover:bg-indigo-500/30"
                        : "border-slate-600/40 bg-slate-800/50 text-slate-300 hover:border-slate-500 hover:text-white"
                    }`}
                    title="Klicken, um bereits gespeicherte Kameras ein- oder auszublenden"
                  >
                    {showSavedCameras
                      ? `✓ ${hiddenExistingCount} gespeicherte eingeblendet (ausblenden)`
                      : `👁️ ${hiddenExistingCount} bereits gespeichert (einblenden)`}
                  </button>
                ) : null}
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 shadow-[0_0_15px_rgba(16,185,129,0.1)]">
                  <span className={`w-1.5 h-1.5 rounded-full ${loading ? "bg-amber-400 animate-ping" : "bg-emerald-400 animate-pulse"}`}></span>
                  {data.results.length} neue Kamera(s) {loading ? "gefunden (Scan aktiv…)" : `• ${data.meta?.durationMs ?? 0}ms`}
                  {includeThumbnails ? (
                    <span className="text-slate-300/80">
                      • Preview{" "}
                      {Object.values(thumbnailState).filter((s) => s === "ok").length}/
                      {data.results.length}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-500 font-medium uppercase tracking-wider">{loading ? "Scan läuft…" : "Warte auf Eingabe"}</div>
            )}
          </div>

          {!data ? (
            <div className="mt-12 mb-8 flex flex-col items-center justify-center text-center opacity-60">
              <div className="w-20 h-20 mb-4 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-3xl shadow-xl">
                🔎
              </div>
              <div className="text-slate-300 font-medium">Noch kein Scan ausgeführt</div>
              <div className="text-sm text-slate-500 mt-1">Starte oben den Suchlauf, um Geräte zu finden.</div>
            </div>
          ) : (
            <>
            {data.results.length === 0 ? (
              <div className="my-10 flex flex-col items-center justify-center rounded-2xl border border-dashed border-emerald-500/20 bg-emerald-500/[0.04] px-6 py-10 text-center">
                <div className="mb-3 text-4xl">✓</div>
                <div className="font-semibold text-emerald-300">
                  {loading ? "Noch keine neue Kamera gefunden" : "Keine neuen Kameras gefunden"}
                </div>
                <div className="mt-1 max-w-lg text-sm text-slate-400">
                  {hiddenExistingCount > 0
                    ? `${hiddenExistingCount} bereits gespeicherte Kamera(s) wurden erkannt und bewusst nicht erneut angezeigt.`
                    : loading
                      ? "Der Scan läuft weiter. Neue Kameras erscheinen sofort an dieser Stelle."
                      : "Alle gefundenen Kameras sind bereits gespeichert oder im gewählten Bereich wurde keine neue Kamera erkannt."}
                </div>
                {hiddenExistingCount > 0 ? (
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowSavedCameras(true);
                        if (rawScanData) {
                          setData(rawScanData);
                          indexResultsForThumbs(rawScanData);
                          if (includeThumbnails && !thumbnailsOnExpandOnly) {
                            for (const r of rawScanData.results.slice(0, 12)) enqueueThumb(r.ip);
                          }
                        }
                      }}
                      className="cursor-pointer rounded-xl border border-indigo-400/30 bg-indigo-500/15 px-4 py-2 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25"
                    >
                      👁️ Alle {hiddenExistingCount} erkannten Kameras trotzdem anzeigen
                    </button>
                    <Link href="/monitore" className="rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10">
                      Unter Monitore ansehen
                    </Link>
                  </div>
                ) : null}
              </div>
            ) : viewMode === "grid" ? (
              <div className="mt-6 grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2 sm:gap-4">
                {data.results.map((r) => (
                  <article
                    key={`grid-${r.ip}`}
                    className="group relative flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-black/30 backdrop-blur-md p-3.5 shadow-xl transition-all duration-200 hover:border-indigo-500/40 hover:bg-black/40"
                  >
                    <div className="relative overflow-hidden rounded-xl bg-slate-950/80">
                      <PreviewThumb result={r} large />
                      
                      {/* Top Badges */}
                      <div className="absolute top-2 left-2 flex flex-wrap gap-1 z-10">
                        {r.primaryResolution && (
                          <span className="rounded bg-black/80 backdrop-blur-md px-2 py-0.5 text-[10px] font-bold text-indigo-300 border border-indigo-400/30 shadow">
                            📷 {r.primaryResolution}
                          </span>
                        )}
                        {r.ptz && (
                          <span className="rounded bg-black/80 backdrop-blur-md px-2 py-0.5 text-[10px] font-bold text-fuchsia-300 border border-fuchsia-400/30 shadow">
                            🎮 PTZ
                          </span>
                        )}
                        {r.credentials && (
                          <span className="rounded bg-black/80 backdrop-blur-md px-1.5 py-0.5 text-[10px] font-mono text-emerald-300 border border-emerald-400/30 shadow flex items-center gap-1" title={`Erfolgreicher Login: ${r.credentials.username}`}>
                            🔑 {r.credentials.username}
                          </span>
                        )}
                      </div>

                      <div className="absolute right-2 top-2 z-10 flex items-center gap-1.5">
                        <RecordingBadge ip={r.ip} />
                        <WallSaveButton result={r} compact />
                      </div>

                      {/* Bottom-right Quick Stream Copy */}
                      {r.streamUris?.[0] && (
                        <div className="absolute bottom-2 right-2 z-10">
                          <button
                            type="button"
                            onClick={() => copy(addCredsIfWanted(r.streamUris![0], r.credentials))}
                            className="rounded-lg bg-black/80 backdrop-blur-md px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:text-white border border-white/20 transition shadow"
                          >
                            Stream kopieren
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="mt-3 flex flex-1 flex-col justify-between">
                      <div>
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-sm font-bold text-white">{r.ip}</span>
                          {r.mac && <span className="font-mono text-[10px] text-slate-400">{r.mac}</span>}
                        </div>
                        <div className="mt-1 truncate text-xs font-semibold text-slate-200">
                          {[r.manufacturer, r.model].filter(Boolean).join(" ") || "Kamera"}
                        </div>
                        <div className="truncate text-[11px] text-slate-500">
                          {r.hostname ?? "Kein Hostname"}
                        </div>
                      </div>

                      <div className="mt-3 border-t border-white/5 pt-2.5">
                        <div className="flex items-center justify-between">
                          <div className="flex gap-1.5">
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-emerald-300 border border-emerald-500/25">
                              {r.streamUris?.length ?? 0} Stream
                            </span>
                            <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-cyan-300 border border-cyan-500/25">
                              {r.snapshotUris?.length ?? 0} Snap
                            </span>
                          </div>
                        </div>

                        {/* Collapsible details for streams & log */}
                        <details
                          className="group/details mt-2 rounded-lg border border-white/10 bg-white/5 p-2 transition-all open:bg-black/40"
                          onToggle={(e) =>
                            handleDetailsToggle(
                              r.ip,
                              (e.currentTarget as HTMLDetailsElement).open
                            )
                          }
                        >
                          <summary className="flex cursor-pointer select-none items-center justify-between text-[11px] font-semibold text-slate-300 hover:text-white">
                            Details & URLs
                            <span className="text-indigo-400 transition-transform group-open/details:rotate-180">▼</span>
                          </summary>
                          <div className="mt-2 flex flex-col gap-2 border-t border-white/5 pt-2 text-xs">
                            {r.resolutions?.length ? (
                              <div className="flex flex-wrap gap-1">
                                {r.resolutions.map((res, ridx) => (
                                  <span key={`grid-res-${ridx}`} className="rounded bg-black/40 border border-white/10 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                                    {res.label ?? `${res.width}×${res.height}`}
                                  </span>
                                ))}
                              </div>
                            ) : null}

                            {r.streamUris?.map((u, idx) => (
                              <UrlRow key={`grid-stream-${idx}-${u}`} label={idx === 0 ? "Stream" : `Stream ${idx + 1}`} url={u} cameraCreds={r.credentials} />
                            ))}

                            {r.snapshotUris?.map((u, idx) => (
                              <UrlRow key={`grid-snap-${idx}-${u}`} label={idx === 0 ? "Snapshot" : `Snapshot ${idx + 1}`} url={u} cameraCreds={r.credentials} />
                            ))}

                            <div className="mt-1 text-[10px] text-slate-400">
                              {r.onvif?.ok ? "ONVIF: OK" : r.onvif ? "ONVIF: Fehler" : "ONVIF: —"} • {r.rtsp?.ok ? "RTSP: OK" : r.rtsp ? "RTSP: Fehler" : "RTSP: —"}
                            </div>
                          </div>
                        </details>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <>
            <div className="mt-4 flex flex-col gap-3 lg:hidden">
              {data.results.map((r) => (
                <article key={`mobile-${r.ip}`} className="rounded-2xl border border-white/10 bg-black/25 p-3 shadow-xl">
                  <div className="flex gap-3">
                    <PreviewThumb result={r} compact />
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-base text-slate-100 flex flex-wrap items-center gap-2">
                        <span>{r.ip}</span>
                        {r.mac && (
                          <span className="rounded bg-slate-800/80 px-1.5 py-0.2 font-mono text-[10px] text-slate-400 border border-slate-700/50">
                            {r.mac}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-xs text-slate-500">
                        {r.hostname ?? "Hostname unbekannt"}
                      </div>
                      <div className="mt-2 text-sm font-semibold text-white">
                        {[r.manufacturer, r.model].filter(Boolean).join(" ") || "Unbekannt"}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {r.primaryResolution && (
                          <span className="rounded bg-indigo-500/20 px-2 py-0.5 text-[10px] font-bold text-indigo-300 border border-indigo-500/30 flex items-center gap-1">
                            <span>📷</span> {r.primaryResolution}
                          </span>
                        )}
                        {r.ptz && (
                          <span className="rounded bg-fuchsia-500/20 px-2 py-0.5 text-[10px] font-bold text-fuchsia-300 border border-fuchsia-500/30 flex items-center gap-1 shadow-sm">
                            <span>🎮</span> PTZ
                          </span>
                        )}
                        <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300 border border-emerald-500/25">
                          {r.streamUris?.length ?? 0} Stream
                        </span>
                        <span className="rounded bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-cyan-300 border border-cyan-500/25">
                          {r.snapshotUris?.length ?? 0} Snapshot
                        </span>
                        <RecordingBadge ip={r.ip} />
                        <WallSaveButton result={r} compact />
                      </div>
                    </div>
                  </div>

                  <details
                    className="group mt-3 rounded-xl border border-white/10 bg-white/5 p-3 transition-all open:bg-black/35"
                    onToggle={(e) =>
                      handleDetailsToggle(
                        r.ip,
                        (e.currentTarget as HTMLDetailsElement).open
                      )
                    }
                  >
                    <summary className="flex cursor-pointer select-none items-center justify-between text-sm font-semibold text-slate-300">
                      URLs & Log
                      <span className="text-indigo-400 transition-transform group-open:rotate-180">▼</span>
                    </summary>

                    <div className="mt-4 flex flex-col gap-4 border-t border-white/5 pt-4">
                      <div className="text-xs text-slate-400">
                        {r.onvif
                          ? r.onvif.ok
                            ? "ONVIF: OK"
                            : r.onvif.discoveryOnly
                              ? "ONVIF: gefunden (ungetestet)"
                              : `ONVIF: Fehler${r.onvif.error ? ` (${r.onvif.error})` : ""}`
                          : "ONVIF: —"}
                        {" • "}
                        {r.rtsp
                          ? r.rtsp.ok
                            ? "RTSP: OK"
                            : r.rtsp.discoveryOnly
                              ? "RTSP: Kandidaten"
                              : `RTSP: Fehler${r.rtsp.error ? ` (${r.rtsp.error})` : ""}`
                          : "RTSP: —"}
                      </div>

                      {r.resolutions?.length ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="text-[11px] font-bold uppercase tracking-widest text-indigo-300">Profile & Auflösungen</div>
                          <div className="flex flex-wrap gap-1.5">
                            {r.resolutions.map((res, ridx) => (
                              <span
                                key={`mob-res-${ridx}-${res.width}x${res.height}`}
                                className="rounded bg-black/40 border border-white/10 px-2 py-0.5 text-[11px] font-mono text-slate-300 flex items-center gap-1.5"
                              >
                                <span className="font-semibold text-white">{res.label ?? `${res.width}×${res.height}`}</span>
                                {res.encoding && <span className="text-[9px] text-amber-300 uppercase">{res.encoding}</span>}
                                {res.fps ? <span className="text-[9px] text-slate-400">{res.fps}fps</span> : null}
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-col gap-2">
                        <div className="text-[11px] font-bold uppercase tracking-widest text-cyan-400">Stream & Snapshot URLs</div>
                        {r.streamUris?.length ? (
                          r.streamUris.map((u, idx) => (
                            <UrlRow key={`mobile-stream-${idx}-${u}`} label={idx === 0 ? "Stream" : `Stream ${idx + 1}`} url={u} cameraCreds={r.credentials} />
                          ))
                        ) : (
                          <div className="text-xs text-slate-500">Keine Stream-URL erkannt.</div>
                        )}
                        {r.snapshotUris?.length ? (
                          r.snapshotUris.map((u, idx) => (
                            <UrlRow key={`mobile-snapshot-${idx}-${u}`} label={idx === 0 ? "Snapshot" : `Snapshot ${idx + 1}`} url={u} cameraCreds={r.credentials} />
                          ))
                        ) : (
                          <div className="text-xs text-slate-500">Keine Snapshot-URL erkannt.</div>
                        )}
                      </div>

                      <pre className="max-h-44 overflow-auto rounded-lg border border-white/10 bg-black/40 p-3 text-[11px] leading-snug text-slate-200">
{[
  "Kurzstatus:",
  ...buildCameraSummary(r, thumbnailLog[r.ip]).map((line) => `- ${line}`),
  ...(verboseLog
    ? [
        "",
        "Technisches Log:",
        ...(r.onvif?.log ?? []),
        ...(r.rtsp?.log ?? []),
        ...(r.vendor?.log ?? []),
        ...(thumbnailLog[r.ip] ? [`Thumbnail: ${thumbnailLog[r.ip]}`] : [])
      ]
    : [])
].join("\n")}
                      </pre>
                    </div>
                  </details>
                </article>
              ))}
            </div>

            <div className="mt-6 hidden overflow-hidden rounded-2xl border border-white/10 bg-black/20 backdrop-blur-md shadow-2xl lg:block">
              <table className="w-full text-left text-sm border-collapse">
                <thead>
                  <tr className="bg-white/5 border-b border-white/10 text-xs font-bold uppercase tracking-widest text-slate-400">
                    <th className="py-3 pr-4 pl-4">Preview</th>
	                  <th className="py-3 pr-4">Gerät (IP & Hostname)</th>
                  <th className="py-3 pr-4">Hersteller & Modell</th>
                  <th className="py-3 pr-4 w-1/2">URLs & Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                  {data.results.map((r, i) => (
                    <tr key={r.ip} className={`align-top transition-colors hover:bg-white/[0.03] ${i % 2 === 0 ? 'bg-white/[0.01]' : 'bg-transparent'}`}>
                      <td className="p-4 align-middle">
                        <PreviewThumb result={r} />
                      </td>
                      
                      <td className="p-4 align-middle">
                        <div className="font-mono text-sm text-slate-200">{r.ip}</div>
                        <div className="mt-1 text-xs text-slate-500 font-medium">
                          {r.hostname ?? "Hostname unbekannt"}
                        </div>
                        {r.mac && (
                          <div className="mt-1 font-mono text-[11px] text-slate-400">
                            MAC: {r.mac}
                          </div>
                        )}
                      </td>

                      <td className="p-4 align-middle">
                        <div className="flex flex-col gap-1.5">
	                          {r.manufacturer || r.model ? (
	                            <span className="text-sm font-bold text-white tracking-wide">
	                              {[r.manufacturer, r.model].filter(Boolean).join(" ")}
	                            </span>
	                          ) : (
	                            <span className="text-sm font-medium text-slate-500">Unbekannt</span>
	                          )}
	                          <div className="flex flex-wrap items-center gap-2">
                              {r.primaryResolution && (
                                <span className="rounded bg-indigo-500/20 px-2 py-0.5 text-[10px] font-bold text-indigo-300 border border-indigo-500/30 flex items-center gap-1 shadow-sm">
                                  <span>📷</span> {r.primaryResolution}
                                </span>
                              )}
                              {r.ptz && (
                                <span className="rounded bg-fuchsia-500/20 px-2 py-0.5 text-[10px] font-bold text-fuchsia-300 border border-fuchsia-500/30 flex items-center gap-1 shadow-sm">
                                  <span>🎮</span> PTZ
                                </span>
                              )}
                              <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300 border border-emerald-500/25">
                                {r.streamUris?.length ?? 0} Stream
                              </span>
                              <span className="rounded bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-cyan-300 border border-cyan-500/25">
                                {r.snapshotUris?.length ?? 0} Snapshot
                              </span>
                              <RecordingBadge ip={r.ip} />
                              <WallSaveButton result={r} compact />
                            </div>
                        </div>
                      </td>

                      <td className="p-4">
                        <details
                          className="group rounded-xl border border-white/10 bg-white/5 p-4 backdrop-blur-sm shadow-xl transition-all open:bg-black/40"
                          onToggle={(e) =>
                            handleDetailsToggle(
                              r.ip,
                              (e.currentTarget as HTMLDetailsElement).open
                            )
                          }
                        >
                          <summary className="cursor-pointer select-none text-sm font-semibold text-slate-300 hover:text-white transition flex items-center justify-between">
                            URLs & Log einblenden
                            <span className="text-indigo-400 transition-transform group-open:rotate-180">▼</span>
                          </summary>

                          <div className="mt-5 flex flex-col gap-5 border-t border-white/5 pt-4">
                            {/* Status */}
                            <div className="flex flex-col gap-2.5">
                              <div className="text-[11px] font-bold uppercase tracking-widest text-slate-300 pb-1">Status</div>
                              <div className="text-xs text-slate-400">
                                {r.onvif
                                  ? r.onvif.ok
                                    ? "ONVIF: OK"
                                    : r.onvif.discoveryOnly
                                      ? "ONVIF: gefunden (ungetestet)"
                                    : `ONVIF: Fehler${r.onvif.error ? ` (${r.onvif.error})` : ""}`
                                  : "ONVIF: —"}
                                {" • "}
                                {r.rtsp
                                  ? r.rtsp.ok
                                    ? "RTSP: OK"
                                    : r.rtsp.discoveryOnly
                                      ? "RTSP: Kandidaten (ungetestet)"
                                    : `RTSP: Fehler${r.rtsp.error ? ` (${r.rtsp.error})` : ""}`
                                  : "RTSP: —"}
                              </div>
                            </div>

                            {/* Resolutions / Profiles */}
                            {r.resolutions?.length ? (
                              <div className="flex flex-col gap-2">
                                <div className="text-[11px] font-bold uppercase tracking-widest text-indigo-300 pb-0.5">
                                  Erkannte Auflösungen & Profile
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  {r.resolutions.map((res, ridx) => (
                                    <span
                                      key={`desk-res-${ridx}-${res.width}x${res.height}`}
                                      className="rounded-lg bg-black/40 border border-white/10 px-2.5 py-1 text-xs font-mono text-slate-300 flex items-center gap-2"
                                    >
                                      <span className="font-semibold text-white">{res.label ?? `${res.width}×${res.height}`}</span>
                                      {res.encoding && <span className="text-[10px] text-amber-300 uppercase">{res.encoding}</span>}
                                      {res.fps ? <span className="text-[10px] text-slate-400">{res.fps} fps</span> : null}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ) : null}

                            {/* Media / Streams */}
                            <div className="flex flex-col gap-2.5">
                              <div className="text-[11px] font-bold uppercase tracking-widest text-cyan-400 pb-1">Stream & Snapshot URLs</div>
                              {r.streamUris?.length ? (
                                r.streamUris.map((u, idx) => (
                                  <UrlRow
                                    key={`stream-${idx}-${u}`}
                                    label={idx === 0 ? "Stream" : `Stream ${idx + 1}`}
                                    url={u}
                                    cameraCreds={r.credentials}
                                  />
                                ))
                              ) : (
                                <div className="text-xs text-slate-500">
                                  Keine Stream-URL erkannt.
                                </div>
                              )}

                              {r.snapshotUris?.length ? (
                                r.snapshotUris.map((u, idx) => (
                                  <UrlRow
                                    key={`snapshot-${idx}-${u}`}
                                    label={idx === 0 ? "Snapshot" : `Snapshot ${idx + 1}`}
                                    url={u}
                                    cameraCreds={r.credentials}
                                  />
                                ))
                              ) : (
                                <div className="text-xs text-slate-500">
                                  Keine Snapshot-URL erkannt.
                                </div>
                              )}
                            </div>

                            {/* Log */}
                            <div className="flex flex-col gap-2.5">
                              <div className="text-[11px] font-bold uppercase tracking-widest text-amber-300 pb-1">Log</div>
                              {buildCameraSummary(r, thumbnailLog[r.ip]).length ? (
                                <pre className="max-h-48 overflow-auto rounded-lg border border-white/10 bg-black/40 p-3 text-[11px] leading-snug text-slate-200">
{[
  "Kurzstatus:",
  ...buildCameraSummary(r, thumbnailLog[r.ip]).map((line) => `- ${line}`),
  ...(verboseLog
    ? [
        "",
        "Technisches Log:",
        ...(r.onvif?.log ?? []),
        ...(r.rtsp?.log ?? []),
        ...(r.vendor?.log ?? []),
        ...(thumbnailLog[r.ip] ? [`Thumbnail: ${thumbnailLog[r.ip]}`] : [])
      ]
    : [])
].join("\n")}
                                </pre>
                              ) : (
                                <div className="text-xs text-slate-500">Kein Log verfügbar.</div>
                              )}
                            </div>
                          </div>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
            )}
            {data.warnings?.length ? (
              <div className="mt-4 rounded-lg border border-amber-900/40 bg-amber-950/30 p-4 text-sm text-amber-200">
                <div className="font-medium">Hinweise</div>
                <ul className="mt-2 list-disc pl-5 text-amber-100/90">
                  {data.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            </>
        )}
        </div>
      </section>
    </div>
  );
}
