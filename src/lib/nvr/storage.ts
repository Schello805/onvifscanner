import fs from "fs";
import fsp from "fs/promises";
import os from "os";
import path from "path";
import { execFile } from "child_process";
import util from "util";
import { prisma } from "@/lib/db";
import { runStorageIO } from "./storageIO";

const execFileAsync = util.promisify(execFile);

export type StorageStats = {
  path: string;
  exists: boolean;
  writable: boolean;
  isOnline: boolean;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usagePercent: number;
  recordingsCount: number;
  recordingsSizeBytes: number;
  estimatedDailyBytes?: number;
  estimatedDaysRemaining?: number | null;
  error?: string;
  volumeId?: string;
  archiveKnown?: boolean;
  writeError?: string;
  probeError?: string;
  cameraUsage?: Array<{ cameraId: string; bytes: number; files: number; last24hBytes: number }>;
};

export type DiscoveredVolume = {
  name: string;
  path: string;
  totalBytes: number;
  freeBytes: number;
  suggestedPath: string;
  isAlreadyConfigured: boolean;
};

const DEFAULT_RECORDINGS_DIR = path.join(process.cwd(), "data", "recordings");

/**
 * Ensures the default local storage target exists in the DB and filesystem.
 */
export async function ensureDefaultStorageTarget() {
  try {
    let defaultTarget = await prisma.storageTarget.findFirst({
      where: { isDefault: true },
    });

    if (!defaultTarget) {
      // Check if any target exists
      const anyTarget = await prisma.storageTarget.findFirst();
      if (anyTarget) {
        defaultTarget = await prisma.storageTarget.update({
          where: { id: anyTarget.id },
          data: { isDefault: true },
        });
      } else {
        // Create initial default target
        defaultTarget = await prisma.storageTarget.create({
          data: {
            name: "Lokaler Speicher (Standard)",
            path: DEFAULT_RECORDINGS_DIR,
            isDefault: true,
            enabled: true,
            maxDays: 14,
            minFreeSpaceGb: 50,
          },
        });
      }
    }

    // Ensure directory exists
    if (path.resolve(defaultTarget.path) === DEFAULT_RECORDINGS_DIR) {
      await runStorageIO("mkdir", { path: DEFAULT_RECORDINGS_DIR });
    }

    return defaultTarget;
  } catch (err) {
    console.error("Error ensuring default storage target:", err);
    return null;
  }
}

/**
 * Calculates disk stats and recording file counts for a directory.
 */
export async function getStorageStats(targetPath: string, summary = false): Promise<StorageStats> {
  const result: StorageStats = { path: targetPath, exists: false, writable: false, isOnline: false, totalBytes: 0, freeBytes: 0, usedBytes: 0, usagePercent: 0, recordingsCount: 0, recordingsSizeBytes: 0 };
  try {
    const basic = await runStorageIO("probe", { path: targetPath });
    const stats = summary ? basic : await runStorageIO("stats", { path: targetPath }).catch((error: Error) => ({ ...basic, error: `Archivstatistik nicht verfügbar: ${error.message}` }));
    const usedBytes = Math.max(0, basic.totalBytes - basic.freeBytes);
    return { ...result, ...stats, ...basic, exists: true, writable: true, isOnline: true, usedBytes, usagePercent: basic.totalBytes ? Math.round(100 * usedBytes / basic.totalBytes) : 0 };
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && ['EACCES', 'EROFS', 'ENOSPC'].includes(String(error.code))) {
      try {
        const readable = await runStorageIO('probeRead', { path: targetPath });
        const usedBytes = Math.max(0, readable.totalBytes - readable.freeBytes);
        const archive = summary ? {} : await runStorageIO("stats", {path:targetPath}).catch(() => ({}));
        const writeError = String(error.code);
        const message = writeError === "ENOSPC" ? "Speicher voll (ENOSPC). Freien Platz und Inodes prüfen." :
          writeError === "EROFS" ? "Dateisystem ist schreibgeschützt." : "Schreibzugriff verweigert.";
        return { ...result, ...archive, ...readable, exists: true, isOnline: true, writable: false, writeError, usedBytes, usagePercent: readable.totalBytes ? Math.round(100 * usedBytes / readable.totalBytes) : 0, error: message };
      } catch {}
    }
    const probeError = error && typeof error === "object" && "code" in error ? String(error.code) : undefined;
    return { ...result, probeError, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Discovers available disk volumes / mount points on the host system.
 */
export async function discoverSystemVolumes(): Promise<DiscoveredVolume[]> {
  const configured = await prisma.storageTarget.findMany({ select: { path: true } });
  const paths = new Set(configured.map((target) => path.resolve(target.path)));
  const volumes = await runStorageIO<DiscoveredVolume[]>("discover");
  return volumes.map((volume) => ({ ...volume, isAlreadyConfigured: paths.has(volume.path) || paths.has(volume.suggestedPath) }));
}

const BLOCKED_SYSTEM_PREFIXES = [
  "/etc",
  "/bin",
  "/sbin",
  "/usr",
  "/lib",
  "/lib64",
  "/boot",
  "/proc",
  "/sys",
  "/dev",
  "/root",
  "/run/systemd",
  "/var/lib",
  "/var/log",
  "/var/run",
  "/var/spool",
  "/System",
  "/Library",
  "/Applications",
  "/private/etc",
  "/private/var",
];

/**
 * Validates that a storage path is safe and not pointing to sensitive OS or application code directories.
 */
export function validateStorageTargetPath(targetPath: string): {
  ok: boolean;
  resolved: string;
  error?: string;
} {
  if (!targetPath || typeof targetPath !== "string" || targetPath.includes("\0")) {
    return { ok: false, resolved: "", error: "Ungültiger Pfad." };
  }
  const resolved = path.resolve(targetPath.trim());
  if (resolved === "/" || resolved === "/mnt" || resolved === "/media" || resolved === "/Volumes") {
    return {
      ok: false,
      resolved,
      error: "Bitte einen konkreten Unterordner (z. B. /mnt/nas/recordings) statt des Wurzelverzeichnisses angeben.",
    };
  }

  for (const prefix of BLOCKED_SYSTEM_PREFIXES) {
    if (resolved === prefix || resolved.startsWith(`${prefix}/`)) {
      return {
        ok: false,
        resolved,
        error: `Systempfad (${prefix}) ist aus Sicherheitsgründen als Speicherziel gesperrt.`,
      };
    }
  }

  const appRoot = path.resolve(process.cwd());
  const appDataDir = path.resolve(appRoot, "data");
  if (
    (resolved === appRoot || resolved.startsWith(`${appRoot}/`)) &&
    resolved !== appDataDir &&
    !resolved.startsWith(`${appDataDir}/`)
  ) {
    return {
      ok: false,
      resolved,
      error: "Innerhalb des Programmordners darf nur das Unterverzeichnis 'data/' für Aufnahmen genutzt werden.",
    };
  }

  return { ok: true, resolved };
}

/**
 * Tests an arbitrary path for existence and write permissions.
 */
export async function testStoragePath(targetPath: string, autoCreate = false) {
  const result = { ok: false, exists: false, writable: false, created: false, totalBytes: 0, freeBytes: 0, error: undefined as string | undefined };
  const check = validateStorageTargetPath(targetPath);
  if (!check.ok) return { ...result, error: check.error };
  try {
    const stats = await runStorageIO("test", { path: check.resolved, autoCreate });
    return { ...result, ...stats, ok: true, exists: true, writable: true, created: Boolean(stats.created) };
  } catch (error) {
    const writeError = error instanceof Error && "code" in error ? String(error.code) : undefined;
    return { ...result, writeError, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Automatically fixes write permissions on a folder via helper script or direct chmod.
 */
function getServiceUsername(): string {
  try {
    return os.userInfo().username || process.env.USER || "onvifscanner";
  } catch {
    return process.env.USER || "onvifscanner";
  }
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildManualPermissionCommand(targetPath: string): {
  manualCommand: string;
  serviceUser: string;
} {
  const serviceUser = getServiceUsername();
  const cleanPath = path.resolve(targetPath.trim());
  const quoted = /^[a-zA-Z0-9_./-]+$/.test(cleanPath) ? cleanPath : shellSingleQuote(cleanPath);
  const manualCommand = [
    `mkdir -p ${quoted}`,
    `chown -R ${serviceUser}:${serviceUser} ${quoted}`,
    `chmod -R 775 ${quoted}`,
  ].join("\n");
  return { manualCommand, serviceUser };
}

export async function fixPathPermissions(targetPath: string): Promise<{
  ok: boolean;
  message: string;
  error?: string;
  manualCommand?: string;
  serviceUser?: string;
}> {
  const check = validateStorageTargetPath(targetPath);
  if (!check.ok) {
    return { ok: false, message: check.error || "Ungültiger Pfad.", error: check.error };
  }
  const resolved = check.resolved;
  const { manualCommand, serviceUser } = buildManualPermissionCommand(resolved);

  // 1. Try privileged storage helper FIRST (handles root-owned mountpoints like /mnt/1tb)
  const helperPath = "/usr/local/bin/onvifscanner-storage-helper";
  if (fs.existsSync(helperPath)) {
    try {
      const { stdout } = await execFileAsync("sudo", ["-n", helperPath, "fix-permissions", resolved], {
        timeout: 10_000,
      });
      const res = JSON.parse(stdout.trim());
      if (res.ok) {
        return { ok: true, message: "Berechtigungen wurden erfolgreich über den System-Dienst freigegeben." };
      }
    } catch (helperErr: any) {
      console.warn("Storage helper failed, trying direct mkdir/chmod fallback:", helperErr?.message);
    }
  }

  // 2. Direct mkdir + chmod fallback (if current user already owns parent dir)
  try {
    await runStorageIO("mkdir", { path: resolved });
    await runStorageIO("chmod", { path: resolved });
    return { ok: true, message: "Berechtigungen wurden freigegeben (775)." };
  } catch (err: any) {
    return {
      ok: false,
      message: "Automatische Reparatur benötigt Root-Rechte. Bitte diese Befehle einmalig im LXC-Terminal ausführen:",
      error: err?.message || String(err),
      manualCommand,
      serviceUser,
    };
  }
}

/**
 * Mounts a network share (SMB/CIFS or NFS) without CLI.
 */
export async function mountNetworkShare(params: {
  type: "cifs" | "nfs";
  server: string;
  share: string;
  mountpoint: string;
  username?: string;
  password?: string;
  domain?: string;
  persist?: boolean;
}): Promise<{
  ok: boolean;
  message: string;
  error?: string;
}> {
  const check = validateStorageTargetPath(params.mountpoint);
  if (!check.ok) {
    return { ok: false, message: check.error || "Ungültiger Mountpunkt.", error: check.error };
  }
  const resolvedMount = check.resolved;

  const cleanServer = String(params.server || "").trim();
  const cleanShare = String(params.share || "").trim().replace(/^\/+/, "");
  if (!/^[a-zA-Z0-9._-]+$/.test(cleanServer) || cleanServer.startsWith("-")) {
    return { ok: false, message: "Ungültiger Servername oder IP-Adresse.", error: "Ungültiger Servername." };
  }
  if (!cleanShare || /[\0\r\n;|&$`\\]/.test(cleanShare) || cleanShare.startsWith("-")) {
    return { ok: false, message: "Ungültiger Freigabename.", error: "Ungültiger Freigabename." };
  }

  const helperPath = "/usr/local/bin/onvifscanner-storage-helper";

  if (!fs.existsSync(helperPath)) {
    return {
      ok: false,
      message: "Der automatische Mount-Dienst ist auf diesem System nicht aktiv.",
      error: "onvifscanner-storage-helper nicht gefunden. Bitte installer ausführen.",
    };
  }

  try {
    if (params.type === "cifs") {
      const { stdout } = await execFileAsync("sudo", [
        helperPath,
        "mount-cifs",
        cleanServer,
        cleanShare,
        resolvedMount,
        params.username || "",
        params.password || "",
        params.domain || "",
        params.persist !== false ? "true" : "false",
      ]);
      const res = JSON.parse(stdout.trim());
      return { ok: true, message: res.message || "SMB/CIFS Freigabe erfolgreich eingehängt." };
    } else {
      const { stdout } = await execFileAsync("sudo", [
        helperPath,
        "mount-nfs",
        cleanServer,
        cleanShare,
        resolvedMount,
        params.persist !== false ? "true" : "false",
      ]);
      const res = JSON.parse(stdout.trim());
      return { ok: true, message: res.message || "NFS Freigabe erfolgreich eingehängt." };
    }
  } catch (mountErr: any) {
    return {
      ok: false,
      message: "Fehler beim Einhängen der Netzwerkfreigabe.",
      error: mountErr?.stderr || mountErr?.message || String(mountErr),
    };
  }
}

/**
 * Executes retention policy (deletes clips older than maxDays, or oldest clips if free space < minFreeSpaceGb).
 */
export async function runStorageRetention(targetId?: string) {
  const targets = await prisma.storageTarget.findMany({ where: targetId ? { id: targetId } : { enabled: true } });
  const results = [];
  for (const target of targets) {
    try {
      const result = await runStorageIO("retention", { path: target.path, maxDays: target.maxDays, minFreeSpaceGb: target.minFreeSpaceGb });
      if (result.deletedPaths.length) await prisma.motionRecording.updateMany({ where: { filePath: { in: result.deletedPaths } }, data: { status: "deleted", filePath: null } });
      results.push({ targetId: target.id, name: target.name, deletedFiles: result.deletedFiles, freedBytes: result.freedBytes });
    } catch (error) {
      results.push({ targetId: target.id, name: target.name, deletedFiles: 0, freedBytes: 0, error: error instanceof Error ? error.message : String(error) });
    }
  }
  await fsp.writeFile(path.join(process.cwd(), "data", "retention_status.json"), JSON.stringify({ lastRun: new Date().toISOString(), totalDeletedFiles: results.reduce((sum, item) => sum + item.deletedFiles, 0), totalFreedBytes: results.reduce((sum, item) => sum + item.freedBytes, 0), results }), "utf8").catch(() => undefined);
  return results;
}

export type RetentionStatus = {
  lastRun: string | null;
  totalDeletedFiles: number;
  totalFreedBytes: number;
  results: Array<{ targetId: string; name: string; deletedFiles: number; freedBytes: number; error?: string }>;
};

/**
 * Returns the timestamp and details of the most recent retention run.
 */
export async function getLastRetentionStatus(): Promise<RetentionStatus> {
  const statusFilePath = path.join(process.cwd(), "data", "retention_status.json");
  try {
    if (fs.existsSync(statusFilePath)) {
      const content = await fsp.readFile(statusFilePath, "utf8");
      return JSON.parse(content);
    }
  } catch {}
  return {
    lastRun: null,
    totalDeletedFiles: 0,
    totalFreedBytes: 0,
    results: [],
  };
}
