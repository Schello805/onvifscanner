"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

type VersionInfo = {
  currentVersion: string;
  latestVersion?: string;
  availableVersions?: string[];
  updateAvailable: boolean;
  updateCommand: string;
  repoUrl: string;
  error?: string;
  checkedAt?: string;
};

const VERSION_CACHE_KEY = "onvifscanner.version-status.v3";
const VERSION_CACHE_TTL_MS = 60_000;
const DEFAULT_REPO_URL = "https://github.com/Schello805/onvifscanner";
const DEFAULT_UPDATE_CMD =
  "curl -fsSL https://raw.githubusercontent.com/Schello805/onvifscanner/main/scripts/debian-lxc/auto.sh | bash";
const RAW_PACKAGE_JSON_URL =
  "https://raw.githubusercontent.com/Schello805/onvifscanner/main/package.json";
const API_PACKAGE_JSON_URL =
  "https://api.github.com/repos/Schello805/onvifscanner/contents/package.json?ref=main";
const API_TAGS_URL =
  "https://api.github.com/repos/Schello805/onvifscanner/tags?per_page=15";

function normalizeVersionClient(version: string): number[] {
  return version
    .replace(/^v/i, "")
    .split(/[.-]/)
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
}

function compareVersionsClient(a: string, b: string): number {
  const left = normalizeVersionClient(a);
  const right = normalizeVersionClient(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const delta = (left[i] ?? 0) - (right[i] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

async function fetchWithTimeout(url: string, parentSignal: AbortSignal, timeoutMs: number) {
  if (parentSignal.aborted) throw new DOMException("Abgebrochen", "AbortError");
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  parentSignal.addEventListener("abort", onAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timer);
    parentSignal.removeEventListener("abort", onAbort);
  }
}

async function fetchGitHubDirectFromBrowser(
  currentVersion: string,
  signal: AbortSignal,
  existingTags?: string[]
): Promise<VersionInfo | null> {
  let latestVersion: string | undefined;

  // 1. Try raw.githubusercontent.com directly from user's browser (CORS '*')
  try {
    const rawRes = await fetchWithTimeout(
      `${RAW_PACKAGE_JSON_URL}?ts=${Date.now()}`,
      signal,
      4000
    );
    if (rawRes.ok) {
      const pkgData = (await rawRes.json()) as { version?: unknown };
      if (typeof pkgData?.version === "string" && pkgData.version.trim()) {
        latestVersion = pkgData.version.trim();
      }
    }
  } catch {
    // Fallback to GitHub Contents API
  }

  // 2. Try api.github.com directly from user's browser (CORS '*')
  if (!latestVersion) {
    try {
      const apiRes = await fetchWithTimeout(
        `${API_PACKAGE_JSON_URL}&ts=${Date.now()}`,
        signal,
        4000
      );
      if (apiRes.ok) {
        const data = (await apiRes.json()) as { content?: unknown; encoding?: unknown };
        if (typeof data?.content === "string" && data.encoding === "base64") {
          const decoded = window.atob(data.content.replace(/\s+/g, ""));
          const pkgData = JSON.parse(decoded) as { version?: unknown };
          if (typeof pkgData?.version === "string" && pkgData.version.trim()) {
            latestVersion = pkgData.version.trim();
          }
        }
      }
    } catch {
      // Both direct browser checks failed
    }
  }

  if (!latestVersion) return null;

  let availableVersions = existingTags && existingTags.length > 0 ? existingTags : [];
  if (availableVersions.length === 0) {
    try {
      const tagsRes = await fetchWithTimeout(API_TAGS_URL, signal, 3000);
      if (tagsRes.ok) {
        const tagsData = await tagsRes.json();
        if (Array.isArray(tagsData)) {
          availableVersions = tagsData
            .map((item: { name?: unknown }) => String(item?.name || "").trim())
            .filter(Boolean);
        }
      }
    } catch {
      // Optional rollback tags
    }
  }

  return {
    currentVersion,
    latestVersion,
    availableVersions,
    updateAvailable: compareVersionsClient(latestVersion, currentVersion) > 0,
    updateCommand: DEFAULT_UPDATE_CMD,
    repoUrl: DEFAULT_REPO_URL,
    checkedAt: new Date().toISOString(),
  };
}

export function VersionStatus(props: { currentVersion: string }) {
  const pathname = usePathname();
  const [info, setInfo] = useState<VersionInfo | null>(null);
  const [checking, setChecking] = useState(true);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [selectedRollbackVersion, setSelectedRollbackVersion] = useState("");
  const [updating, setUpdating] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [updateMessage, setUpdateMessage] = useState("");
  const [updatePercent, setUpdatePercent] = useState(5);
  const containerRef = useRef<HTMLSpanElement>(null);
  const updateMonitorRef = useRef<AbortController | null>(null);
  const checkControllerRef = useRef<AbortController | null>(null);
  const installedVersionRef = useRef(props.currentVersion);
  const previousPropVersion = useRef(props.currentVersion);
  const updatingRef = useRef(updating);
  updatingRef.current = updating;
  if (previousPropVersion.current !== props.currentVersion) {
    previousPropVersion.current = props.currentVersion;
    installedVersionRef.current = props.currentVersion;
  }

  const runVersionCheck = useCallback(async (force = false) => {
    checkControllerRef.current?.abort();
    const controller = new AbortController();
    checkControllerRef.current = controller;
    setChecking(true);
    let currentVersion = installedVersionRef.current;
    let localConfirmed = false;
    const apply = (value: VersionInfo) => {
      if (controller.signal.aborted) return;
      const normalized = { ...value, currentVersion, updateAvailable: Boolean(value.latestVersion && !value.error && compareVersionsClient(value.latestVersion, currentVersion) > 0) };
      setInfo(normalized);
      try {
        if (normalized.latestVersion && !normalized.error) window.localStorage.setItem(VERSION_CACHE_KEY, JSON.stringify(normalized));
        else window.localStorage.removeItem(VERSION_CACHE_KEY);
      } catch {}
    };
    try {
      try {
        const response = await fetchWithTimeout("/api/version?local=1&ts=" + Date.now(), controller.signal, 2500);
        if (response.ok) {
          const local = await response.json() as VersionInfo;
          if (typeof local.currentVersion === "string" && local.currentVersion.trim()) {
            currentVersion = local.currentVersion;
            installedVersionRef.current = currentVersion;
            localConfirmed = true;
          }
        }
      } catch {}
      if (controller.signal.aborted) return;
      let cached: VersionInfo | null = null;
      if (localConfirmed && !force) {
        try {
          const value = JSON.parse(window.localStorage.getItem(VERSION_CACHE_KEY) || "null") as VersionInfo | null;
          const age = Date.now() - Date.parse(value?.checkedAt || "");
          if (value?.currentVersion === currentVersion && typeof value.latestVersion === "string" && !value.error && age >= 0 && age < VERSION_CACHE_TTL_MS) cached = value;
        } catch {}
      }
      apply(cached || { currentVersion, updateAvailable: false, updateCommand: DEFAULT_UPDATE_CMD, repoUrl: DEFAULT_REPO_URL });
      let backend: VersionInfo | null = null;
      let failure = "GitHub nicht erreichbar";
      try {
        const response = await fetchWithTimeout("/api/version?ts=" + Date.now() + (force ? "&force=1" : ""), controller.signal, 8000);
        if (response.ok) backend = await response.json() as VersionInfo;
        else failure = "HTTP " + response.status;
      } catch { failure = "Versionsprüfung nicht erreichbar"; }
      if (controller.signal.aborted) return;
      if (!localConfirmed && typeof backend?.currentVersion === "string" && backend.currentVersion.trim()) {
        currentVersion = backend.currentVersion;
        installedVersionRef.current = currentVersion;
        localConfirmed = true;
      }
      if (localConfirmed && typeof backend?.latestVersion === "string" && backend.latestVersion.trim() && !backend.error) {
        apply(backend);
        return;
      }
      if (localConfirmed) {
        const fallback = await fetchGitHubDirectFromBrowser(currentVersion, controller.signal, backend?.availableVersions);
        if (controller.signal.aborted) return;
        if (fallback) { apply(fallback); return; }
      }
      apply({ currentVersion, updateAvailable: false, availableVersions: backend?.availableVersions || [], updateCommand: DEFAULT_UPDATE_CMD, repoUrl: DEFAULT_REPO_URL, error: backend?.error || (localConfirmed ? failure : "Installierte Serverversion konnte nicht geprüft werden") });
    } finally {
      if (!controller.signal.aborted) setChecking(false);
    }
  }, []);

  useEffect(() => {
    void runVersionCheck(false);
    const refresh = () => { if (!updatingRef.current && document.visibilityState === "visible") void runVersionCheck(false); };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      checkControllerRef.current?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [pathname, props.currentVersion, runVersionCheck]);

  // Close popup when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => () => updateMonitorRef.current?.abort(), []);

  const updateAvailable = Boolean(info?.latestVersion && !info.error && compareVersionsClient(info.latestVersion, info.currentVersion) > 0);
  const checkFailed = Boolean(info?.error && !info.latestVersion);
  const latestVersion = info?.latestVersion;
  const updateCommand = info?.updateCommand || DEFAULT_UPDATE_CMD;

  const installed = info?.currentVersion || installedVersionRef.current;
  const [major, minor] = normalizeVersionClient(installed);
  const availableRollbackVersions = (info?.availableVersions || []).filter((v) => {
    if (!/^v?\d+\.\d+\.\d+$/i.test(v)) return false;
    const [tagMajor, tagMinor] = normalizeVersionClient(v);
    return tagMajor === major && tagMinor === minor && compareVersionsClient(v, installed) < 0;
  });
  const validTarget = selectedRollbackVersion === "main" || availableRollbackVersions.includes(selectedRollbackVersion);

  function estimateProgressPercent(logText: string, offline: boolean, count: number): number {
    if (offline) return 92;
    const lower = logText.toLowerCase();
    if (lower.includes("[5/5]") || lower.includes("aktiviere neue version") || lower.includes("starte dienst neu")) return 88;
    if (lower.includes("generating static pages") || lower.includes("finalizing page")) return 80;
    if (lower.includes("compiled successfully")) return 72;
    if (lower.includes("[4/5]") || lower.includes("kompiliere") || lower.includes("production build")) return 52;
    if (lower.includes("[3/5]") || lower.includes("datenbank")) return 35;
    if (lower.includes("[2/5]") || lower.includes("abhängigkeiten") || lower.includes("npm")) return 22;
    if (lower.includes("[1/5]") || lower.includes("github")) return 12;
    return Math.min(45, 8 + count * 3);
  }

  async function waitForUpdatedServer(controller: AbortController, expectedVersion?: string) {
    const initialVersion = installedVersionRef.current;
    const deadline = Date.now() + 10 * 60 * 1000;
    let serverWasOffline = false;
    let consecutiveSuccessfulChecks = 0;
    let checkCount = 0;

    while (!controller.signal.aborted && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, serverWasOffline ? 1_000 : 1_500));
      if (controller.signal.aborted) return;
      checkCount += 1;

      const requestController = new AbortController();
      const abortRequest = () => requestController.abort();
      controller.signal.addEventListener("abort", abortRequest, { once: true });
      const requestTimeout = window.setTimeout(() => requestController.abort(), 3_000);

      try {
        const response = await fetch(`/api/version?local=1&update=${Date.now()}`, {
          cache: "no-store",
          headers: { "cache-control": "no-cache" },
          signal: requestController.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const version = (await response.json()) as VersionInfo;
        const versionChanged = version.currentVersion !== initialVersion;

        if (versionChanged || (expectedVersion && version.currentVersion.replace(/^v/i, "") === expectedVersion.replace(/^v/i, ""))) {
          installedVersionRef.current = version.currentVersion;
          checkControllerRef.current?.abort();
          try { window.localStorage.removeItem(VERSION_CACHE_KEY); } catch {}
          setUpdatePercent(100);
          setUpdateMessage(`Version v${version.currentVersion} ist bereit! Lade neu…`);
          window.setTimeout(() => window.location.reload(), 350);
          return;
        }

        // Check update log for live step progress while app continues running online
        if (!serverWasOffline) {
          try {
            const updateStatusRes = await fetch(`/api/update?ts=${Date.now()}`, {
              cache: "no-store",
              signal: requestController.signal,
            });
            if (updateStatusRes.ok) {
              const statusData = (await updateStatusRes.json()) as { isRunning?: boolean; lastLog?: string };
              if (statusData.lastLog) {
                setUpdatePercent((prev) => Math.max(prev, estimateProgressPercent(statusData.lastLog!, false, checkCount)));
                const lines = statusData.lastLog.split("\n").map((l) => l.trim()).filter(Boolean);
                const lastLine = lines[lines.length - 1];
                if (lastLine) {
                  const cleanText = lastLine.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "").slice(0, 90);
                  if (cleanText) setUpdateMessage(cleanText);
                }
                if (statusData.isRunning === false && checkCount > 4) {
                  const lowerLog = statusData.lastLog.toLowerCase();
                  if (lowerLog.includes("[error]") || lowerLog.includes("fehlgeschlagen")) {
                    setUpdating(false);
                    setRestarting(false);
                    setOpen(true);
                    return;
                  }
                  if (lowerLog.includes("already current") || lowerLog.includes("bereits aktuell")) {
                    setUpdating(false);
                    setRestarting(false);
                    setUpdateMessage("");
                    window.location.reload();
                    return;
                  }
                }
              }
            }
          } catch {}
        }

        if (serverWasOffline) {
          consecutiveSuccessfulChecks += 1;
          setUpdatePercent(98);
          setUpdateMessage("Dienst ist wieder online – Oberfläche wird aktualisiert…");
          if (consecutiveSuccessfulChecks >= 1) {
            window.setTimeout(() => window.location.reload(), 300);
            return;
          }
        } else if (checkCount <= 2) {
          setUpdateMessage("Update wird im Hintergrund vorbereitet…");
        }
      } catch {
        if (!controller.signal.aborted) {
          serverWasOffline = true;
          setRestarting(true);
          consecutiveSuccessfulChecks = 0;
          setUpdatePercent(92);
          setUpdateMessage("Neustart auf neue Version läuft (wenige Sekunden)…");
        }
      } finally {
        window.clearTimeout(requestTimeout);
        controller.signal.removeEventListener("abort", abortRequest);
      }
    }

    if (!controller.signal.aborted) {
      setUpdating(false);
      setRestarting(false);
      setOpen(true);
      setUpdateMessage("Der Vorgang dauert ungewöhnlich lange. Bitte Status oder Terminal-Log prüfen.");
    }
  }

  async function executeUpdateOrRollback(targetVersion?: string) {
    checkControllerRef.current?.abort();
    setChecking(false);
    try { window.localStorage.removeItem(VERSION_CACHE_KEY); } catch {}
    setUpdating(true);
    setRestarting(false);
    setUpdatePercent(6);
    setUpdateMessage(targetVersion ? `Rollback auf ${targetVersion} startet…` : "Update startet im Hintergrund…");
    try {
      const res = await fetch("/api/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        keepalive: true,
        body: JSON.stringify(targetVersion ? { targetVersion } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setUpdateMessage(data.message || (data.alreadyRunning ? "Prozess läuft bereits…" : "Prozess gestartet…"));
        setOpen(false);
        updateMonitorRef.current?.abort();
        const controller = new AbortController();
        updateMonitorRef.current = controller;
        void waitForUpdatedServer(controller, targetVersion);
      } else {
        setUpdateMessage(data.error || `Aktion konnte nicht gestartet werden (HTTP ${res.status}).`);
        setUpdating(false);
      }
    } catch {
      setUpdateMessage("Update-Dienst ist nicht erreichbar.");
      setUpdating(false);
    }
  }

  async function handleUpdate(e: React.MouseEvent) {
    e.stopPropagation();
    void executeUpdateOrRollback();
  }

  async function handleRecheck(e: React.MouseEvent) {
    e.stopPropagation();
    void runVersionCheck(true);
  }

  async function handleTriggerRollback(e: React.MouseEvent) {
    e.stopPropagation();
    if (!validTarget) return;
    const ok = window.confirm(
      `Möchtest du wirklich auf Version ${selectedRollbackVersion} zurücksetzen?\n\nEin Sicherheits-Backup der Datenbank wird vor dem Rollback automatisch erstellt.`
    );
    if (!ok) return;
    void executeUpdateOrRollback(selectedRollbackVersion);
  }

  async function handleCopy(e: React.MouseEvent) {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(updateCommand);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard fallback
    }
  }

  return (
    <span
      ref={containerRef}
      className="relative inline-flex items-center gap-2 align-middle group/version"
    >
      <span className="text-slate-400">Rev. v{info?.currentVersion || props.currentVersion}</span>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="cursor-pointer focus:outline-none focus:ring-1 focus:ring-white/20 rounded-full"
        title="Klicken für Update- & Rollback-Details"
      >
        {updateAvailable ? (
          <span className="inline-flex items-center rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-400/20 transition">
            Update verfügbar
          </span>
        ) : checking && !info?.latestVersion ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-400/20 bg-slate-400/10 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-slate-300" />
            prüft…
          </span>
        ) : checkFailed ? (
          <span className="inline-flex items-center rounded-full border border-slate-400/20 bg-slate-400/10 px-2 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-400/20 transition">
            {checking ? "prüft…" : "Prüfung nicht möglich"}
          </span>
        ) : (
          <span className="inline-flex items-center rounded-full border border-emerald-400/20 bg-emerald-400/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-400/20 transition">
            aktuell
          </span>
        )}
      </button>

      {/* Floating Popup */}
      <div
        className={`pointer-events-auto absolute bottom-full left-0 mb-2 z-50 w-84 max-w-[90vw] rounded-xl border border-white/15 bg-slate-950/95 p-4 text-xs leading-relaxed text-slate-200 shadow-2xl shadow-black/80 backdrop-blur-md transition-all ${
          open ? "block" : "hidden group-hover/version:block"
        }`}
      >
        {/* Invisible hover bridge to eliminate gap */}
        <div className="absolute -bottom-3 inset-x-0 h-3" />

        {updateAvailable ? (
          <>
            <div className="flex items-center justify-between">
              <span className="font-semibold text-amber-200">
                Neue Version verfügbar: v{latestVersion}
              </span>
              <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 border border-amber-400/30">
                Update
              </span>
            </div>

            <div className="mt-3">
              <button
                type="button"
                onClick={handleUpdate}
                disabled={updating}
                className="w-full rounded-lg bg-amber-500 hover:bg-amber-400 text-amber-950 font-bold py-2 px-3 transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {updating ? updateMessage : "1-Klick Update starten"}
              </button>
              {!updating && updateMessage ? (
                <p className="mt-2 rounded-lg border border-rose-400/25 bg-rose-400/10 px-2.5 py-2 text-[11px] leading-relaxed text-rose-200">
                  {updateMessage}
                </p>
              ) : null}
            </div>

            <span className="mt-3.5 block text-slate-400 text-[10px] uppercase tracking-wide font-semibold">
              Oder manuell im Terminal:
            </span>
            <div className="mt-1 flex flex-col gap-1.5">
              <code className="block select-all break-all rounded-lg border border-white/10 bg-black/60 p-2 font-mono text-[11px] text-cyan-200">
                {updateCommand}
              </code>
              <div className="flex items-center justify-end pt-0.5">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="rounded-md border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-white/20 active:scale-95 cursor-pointer"
                >
                  {copied ? "✓ Kopiert!" : "📋 Kopieren"}
                </button>
              </div>
            </div>
          </>
        ) : checkFailed ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-200">
                Versionsprüfung momentan nicht möglich
              </span>
              <button
                type="button"
                onClick={handleRecheck}
                disabled={checking}
                className="shrink-0 rounded-md border border-white/15 bg-white/10 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-white/20 disabled:opacity-50 transition cursor-pointer"
              >
                {checking ? "Prüft…" : "↻ Erneut prüfen"}
              </button>
            </div>
            <span className="mt-1 block text-slate-400">
              GitHub konnte kurzzeitig nicht abgefragt werden
              {info?.error ? ` (${info.error})` : ""}. Du kannst das Update trotzdem direkt anstoßen:
            </span>

            <div className="mt-2.5">
              <button
                type="button"
                onClick={handleUpdate}
                disabled={updating}
                className="w-full rounded-lg border border-amber-400/35 bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold py-1.5 px-3 transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {updating ? updateMessage : "Trotzdem auf neuesten Stand aktualisieren"}
              </button>
              {!updating && updateMessage ? (
                <p className="mt-2 rounded-lg border border-rose-400/25 bg-rose-400/10 px-2.5 py-2 text-[11px] leading-relaxed text-rose-200">
                  {updateMessage}
                </p>
              ) : null}
            </div>

            <span className="mt-3 block text-slate-400 text-[10px] uppercase tracking-wide font-semibold">
              Oder manuell im Terminal:
            </span>
            <div className="mt-1 flex flex-col gap-1.5">
              <code className="block select-all break-all rounded-lg border border-white/10 bg-black/60 p-2 font-mono text-[11px] text-cyan-200">
                {updateCommand}
              </code>
              <div className="flex items-center justify-end pt-0.5">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="rounded-md border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-white/20 active:scale-95 cursor-pointer"
                >
                  {copied ? "✓ Kopiert!" : "📋 Kopieren"}
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-emerald-200">
                Installation ist aktuell (v{info?.currentVersion || props.currentVersion})
              </span>
              <button
                type="button"
                onClick={handleRecheck}
                disabled={checking}
                className="shrink-0 rounded-md border border-white/15 bg-white/10 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-white/20 disabled:opacity-50 transition cursor-pointer"
                title="Jetzt auf GitHub nach neuer Version suchen"
              >
                {checking ? "Prüft…" : "↻ Prüfen"}
              </button>
            </div>
            <span className="mt-1 block text-slate-400">
              Geprüft gegen GitHub.{checking ? " Aktualisierung läuft im Hintergrund…" : ""}
            </span>
          </>
        )}

        {/* Version Switch / Rollback Section */}
        <div className="mt-3.5 pt-3 border-t border-white/10 space-y-2">
          <span className="block text-slate-400 text-[10px] uppercase tracking-wide font-semibold">
            Version wechseln / Rollback:
          </span>
          <div className="flex items-center gap-1.5">
            <select
              value={validTarget ? selectedRollbackVersion : ""}
              onChange={(e) => setSelectedRollbackVersion(e.target.value)}
              className="grow bg-slate-900 border border-slate-700/80 rounded-lg px-2 py-1 text-[11px] text-slate-200 focus:outline-none focus:border-indigo-500"
            >
              <option value="">Version wählen…</option>
              <option value="main">main (neuester Stand)</option>
              {availableRollbackVersions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleTriggerRollback}
              disabled={!validTarget || updating}
              className="rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-600 px-2.5 py-1 text-[11px] font-medium transition cursor-pointer"
            >
              Wechseln
            </button>
          </div>
          <p className="text-[10px] text-slate-500 leading-tight">
            Sichert die Datenbank automatisch und schaltet auf den gewählten Release-Stand um.
          </p>
        </div>
      </div>

      {updating ? (
        restarting ? (
          <span className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-950/90 px-6 backdrop-blur-md">
            <span className="flex w-full max-w-sm flex-col items-center rounded-2xl border border-cyan-400/25 bg-slate-900/95 p-6 text-center shadow-2xl shadow-black/70">
              <span className="h-11 w-11 animate-spin rounded-full border-4 border-slate-700 border-b-cyan-400" />
              <span className="mt-4 text-base font-bold text-white">Dienst startet neu…</span>
              <span className="mt-1.5 text-xs leading-relaxed text-slate-300">{updateMessage}</span>
              <span className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <span
                  className="block h-full rounded-full bg-cyan-400 transition-all duration-300"
                  style={{ width: `${updatePercent}%` }}
                />
              </span>
            </span>
          </span>
        ) : (
          <span className="fixed bottom-4 right-4 z-[200] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-2xl border border-cyan-400/30 bg-slate-900/95 p-3.5 text-left shadow-2xl shadow-black/80 backdrop-blur-md">
            <span className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-bold text-white">
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-600 border-b-cyan-400" />
                Hintergrund-Update läuft ({updatePercent}%)
              </span>
              <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300">
                Live aktiv
              </span>
            </span>
            <span className="truncate text-[11px] text-slate-300" title={updateMessage}>
              {updateMessage}
            </span>
            <span className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <span
                className="block h-full rounded-full bg-cyan-400 transition-all duration-500"
                style={{ width: `${updatePercent}%` }}
              />
            </span>
            <span className="text-[10px] leading-tight text-slate-400">
              Du kannst Kameras weiter nutzen – Neustart erfolgt erst ganz am Ende automatisch.
            </span>
          </span>
        )
      ) : null}
    </span>
  );
}
