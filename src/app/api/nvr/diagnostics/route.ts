import { runStorageIO, type StorageFile } from "@/lib/nvr/storageIO";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { effectiveRecordingMode } from "@/lib/recordingPolicy";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const diagnostics: Record<string, any> = {
    timestamp: new Date().toISOString(),
    mediaMtx: {
      running: false,
      apiReachable: false,
      configuredPaths: 0,
      activeStreams: 0,
      recordingPaths: [] as string[],
      error: null as string | null,
    },
    cameras: [] as any[],
    storage: [] as any[],
    diskFiles: [] as string[],
  };

  // 1. Check MediaMTX API
  try {
    const resConfig = await fetch("http://127.0.0.1:9997/v3/config/paths/list", {
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (resConfig.ok) {
      diagnostics.mediaMtx.apiReachable = true;
      diagnostics.mediaMtx.running = true;
      const json = await resConfig.json();
      const items = json.items || [];
      diagnostics.mediaMtx.configuredPaths = items.length;
      diagnostics.mediaMtx.recordingPaths = items
        .filter((item: any) => item.record === true)
        .map((item: any) => ({
          name: item.name,
          source: item.source ? item.source.replace(/:[^:@]+@/, ":***@") : "none",
          recordPath: item.recordPath,
          recordSegmentDuration: item.recordSegmentDuration,
        }));
    } else {
      diagnostics.mediaMtx.error = `MediaMTX API returned HTTP ${resConfig.status}`;
    }
  } catch (err: any) {
    diagnostics.mediaMtx.error = `MediaMTX API nicht erreichbar (Port 9997): ${err?.message || err}`;
  }

  // Check active running streams in MediaMTX
  try {
    const resPaths = await fetch("http://127.0.0.1:9997/v3/paths/list", {
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (resPaths.ok) {
      const json = await resPaths.json();
      diagnostics.mediaMtx.activeStreams = (json.items || []).length;
    }
  } catch {}

  // 2. Check Cameras in Database
  try {
    const cameras = await prisma.camera.findMany({
      include: { status: true, storageTarget: true },
      orderBy: { sortOrder: "asc" },
    });
    const now = new Date();
    diagnostics.cameras = cameras.map((cam) => {
      let uris: string[] = [];
      try { uris = JSON.parse(cam.streamUris); } catch {}
      return {
        id: cam.id,
        name: cam.name,
        ip: cam.ip,
        isOnline: cam.status?.isOnline ?? false,
        recordEnabled: cam.recordEnabled,
        recordMode: cam.recordMode,
        effectiveMode: effectiveRecordingMode(cam, now),
        streamCount: uris.length,
        hasMainStream: uris.some((u) => typeof u === "string" && /^rtsps?:\/\//i.test(u)),
        storageTarget: cam.storageTarget?.name || "Standard (data/recordings)",
      };
    });
  } catch (err: any) {
    diagnostics.cameraError = err?.message || String(err);
  }

  // 3. Check Storage Targets & Disks
  try {
    const defaultPath = path.resolve(process.cwd(), "data", "recordings");
    const targets = await prisma.storageTarget.findMany({ where: { enabled: true } });
    const checkTargets = [...targets];
    if (!checkTargets.some((t) => path.resolve(t.path) === defaultPath)) {
      checkTargets.unshift({
        id: "default",
        name: "Lokaler Standard-Speicher",
        path: defaultPath,
        isDefault: true,
        enabled: true,
        maxDays: 14,
        minFreeSpaceGb: 10,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    for (const target of checkTargets) {
      const resolved = path.resolve(target.path);
      let exists = false;
      let writable = false;
      let freeGb = 0;
      let filesCount = 0;
      let storageError;
      try {
        const result = await runStorageIO<{ files: StorageFile[]; freeBytes: number }>("inventory", { path: resolved, recursive: true });
        exists = true;
        filesCount = result.files.length;
        freeGb = Math.round(result.freeBytes / 1024 ** 3 * 10) / 10;
        for (const file of result.files.slice(0, Math.max(0, 25 - diagnostics.diskFiles.length))) diagnostics.diskFiles.push(path.relative(resolved, file.fullPath));
        writable = await runStorageIO("probe", { path: resolved }).then(() => true, () => false);
      } catch (error) { storageError = error instanceof Error ? error.message : String(error); }
      diagnostics.storage.push({
        name: target.name,
        path: resolved,
        exists,
        writable,
        freeGb,
        filesCount,
        error: storageError,
      });
    }
  } catch (err: any) {
    diagnostics.storageError = err?.message || String(err);
  }

  // 4. Check Motion Buffer Directory
  try {
    const motionBufferDir = path.resolve(process.cwd(), "data", "motion-buffer");
    if (fs.existsSync(motionBufferDir)) {
      const motionEntries = await fsp.readdir(motionBufferDir, { withFileTypes: true });
      diagnostics.motionBuffer = {
        exists: true,
        path: motionBufferDir,
        cameraDirs: motionEntries.filter((e) => e.isDirectory()).map((e) => e.name),
      };
    } else {
      diagnostics.motionBuffer = { exists: false, path: motionBufferDir, cameraDirs: [] };
    }
  } catch {}

  // 5. Check Recent Motion Recordings & Errors
  try {
    const recentMotionRecordings = await prisma.motionRecording.findMany({
      take: 10,
      orderBy: { createdAt: "desc" },
      include: { camera: { select: { name: true } } },
    });
    diagnostics.recentMotionRecordings = recentMotionRecordings.map((r) => ({
      id: r.id,
      cameraName: r.camera?.name || r.cameraId,
      status: r.status,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      segmentCount: r.segmentCount,
      filePath: r.filePath,
      error: r.error,
    }));
  } catch {}

  return NextResponse.json(diagnostics, {
    headers: { "cache-control": "no-store" },
  });
}
