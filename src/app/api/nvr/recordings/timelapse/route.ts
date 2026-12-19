import { NextResponse } from "next/server";
import crypto from "crypto";
import fs from "fs";
import fsp from "fs/promises";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { execFile } from "child_process";
import { promisify } from "util";
import { prisma } from "@/lib/db";
import { runStorageIO, type StorageFile } from "@/lib/nvr/storageIO";
import { recordingFileTime } from "@/lib/recordingTime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);
const TIMELAPSE_DIR = path.join(process.cwd(), "data", "exports", "timelapses");

type TimelapseJob = {
  id: string;
  cameraId: string;
  cameraName: string;
  date: string;
  fromTime: string;
  toTime: string;
  durationSeconds: number;
  status: "running" | "encoding" | "ready" | "error" | "canceled";
  percent: number;
  message: string;
  extractedFrames: number;
  totalFrames: number;
  filePath?: string;
  sizeBytes?: number;
  error?: string;
  createdAt: number;
  controller: AbortController;
};

const globalForTimelapse = globalThis as unknown as {
  __onvifTimelapseJobs?: Map<string, TimelapseJob>;
};
const jobs =
  globalForTimelapse.__onvifTimelapseJobs ??
  (globalForTimelapse.__onvifTimelapseJobs = new Map<string, TimelapseJob>());

function parseTimeToSec(hhmm: string): number {
  const parts = hhmm.split(":").map(Number);
  return Math.max(
    0,
    Math.min(86399, (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0))
  );
}

async function cleanupOldTimelapses() {
  try {
    if (!fs.existsSync(TIMELAPSE_DIR)) return;
    const entries = await fsp.readdir(TIMELAPSE_DIR);
    for (const entry of entries) {
      const full = path.join(TIMELAPSE_DIR, entry);
      const st = await fsp.stat(full).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 12 * 3600_000) {
        await fsp.rm(full, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  } catch {}
}

type FrameTask = {
  filePath: string;
  offsetSec: number;
  orderIndex: number;
};

async function runTimelapseWorker(
  job: TimelapseJob,
  tasks: FrameTask[],
  fps: number,
  targetWidth: number
) {
  const tmpDir = path.join(TIMELAPSE_DIR, `tmp_${job.id}`);
  const outPath = path.join(TIMELAPSE_DIR, `timelapse_${job.id}.mp4`);

  try {
    await fsp.mkdir(tmpDir, { recursive: true });
    void cleanupOldTimelapses();

    const concurrency = Math.max(2, Math.min(4, os.cpus()?.length || 2));
    let cursor = 0;
    let completed = 0;

    const worker = async () => {
      while (!job.controller.signal.aborted) {
        const idx = cursor++;
        if (idx >= tasks.length) return;
        const task = tasks[idx];
        const jpgPath = path.join(tmpDir, `raw_${String(task.orderIndex).padStart(5, "0")}.jpg`);
        try {
          await execFileAsync(
            "ffmpeg",
            [
              "-y",
              "-nostdin",
              "-hide_banner",
              "-loglevel",
              "error",
              "-threads",
              "1",
              "-skip_frame",
              "nokey",
              "-ss",
              task.offsetSec.toFixed(2),
              "-i",
              task.filePath,
              "-frames:v",
              "1",
              "-vf",
              `scale=${targetWidth}:-2:force_original_aspect_ratio=decrease:force_divisible_by=2`,
              "-q:v",
              "4",
              jpgPath,
            ],
            { timeout: 15_000, signal: job.controller.signal }
          );
        } catch {
          // Skip individual unreadable frames gracefully
        } finally {
          completed += 1;
          job.extractedFrames = completed;
          job.percent = Math.min(82, Math.max(4, Math.round((completed / tasks.length) * 80) + 2));
          job.message = `Extrahiere Keyframes (${completed} / ${tasks.length})…`;
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    if (job.controller.signal.aborted) {
      job.status = "canceled";
      job.message = "Abgebrochen";
      return;
    }

    // Renumber valid extracted frames contiguously (frame_00001.jpg .. frame_NNNNN.jpg)
    const rawEntries = (await fsp.readdir(tmpDir))
      .filter((f) => f.startsWith("raw_") && f.endsWith(".jpg"))
      .sort();

    let seq = 0;
    for (const file of rawEntries) {
      const full = path.join(tmpDir, file);
      const st = await fsp.stat(full).catch(() => null);
      if (!st || st.size < 256) continue;
      seq += 1;
      await fsp.rename(full, path.join(tmpDir, `frame_${String(seq).padStart(5, "0")}.jpg`));
    }

    if (seq < 5) {
      throw new Error("Zu wenige gültige Videoframes im gewählten Zeitraum gefunden.");
    }

    job.status = "encoding";
    job.percent = 86;
    job.message = `Erstelle MP4-Zeitraffer (${seq} Bilder)…`;

    const effectiveFps = Math.max(10, Math.min(30, Math.round(seq / job.durationSeconds) || fps));
    const encodeThreads = String(Math.max(1, Math.min(4, os.cpus()?.length || 2)));

    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-framerate",
        String(effectiveFps),
        "-i",
        path.join(tmpDir, "frame_%05d.jpg"),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "21",
        "-pix_fmt",
        "yuv420p",
        "-threads",
        encodeThreads,
        "-movflags",
        "+faststart",
        outPath,
      ],
      { timeout: 180_000, signal: job.controller.signal }
    );

    const outStat = await fsp.stat(outPath);
    job.filePath = outPath;
    job.sizeBytes = outStat.size;
    job.percent = 100;
    job.status = "ready";
    job.message = "Zeitraffer ist fertig!";
  } catch (err) {
    if (job.controller.signal.aborted) {
      job.status = "canceled";
      job.message = "Abgebrochen";
    } else {
      job.status = "error";
      job.error = err instanceof Error ? err.message : "Zeitraffer konnte nicht erstellt werden.";
      job.message = job.error;
    }
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      cameraId?: string;
      date?: string;
      fromTime?: string;
      toTime?: string;
      durationSeconds?: number;
      width?: number;
    };

    const cameraId = body.cameraId?.trim();
    const date = body.date?.trim();
    const fromTime = body.fromTime?.trim() || "06:00";
    const toTime = body.toTime?.trim() || "20:00";
    const durationSeconds = Math.max(10, Math.min(90, Number(body.durationSeconds) || 30));
    const targetWidth = body.width === 1920 ? 1920 : 1280;
    const fps = 20;

    if (!cameraId || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json({ error: "Kamera und gültiges Datum erforderlich." }, { status: 400 });
    }

    const fromSec = parseTimeToSec(fromTime);
    const toSec = parseTimeToSec(toTime);
    if (toSec <= fromSec + 60) {
      return NextResponse.json(
        { error: "Der Zeitraum muss mindestens 1 Minute lang sein." },
        { status: 400 }
      );
    }

    const camera = await prisma.camera.findUnique({
      where: { id: cameraId },
      include: { storageTarget: true },
    });
    if (!camera) {
      return NextResponse.json({ error: "Kamera nicht gefunden." }, { status: 404 });
    }

    const storageTargets = await prisma.storageTarget.findMany({ where: { enabled: true } });
    const defaultDir = path.resolve(process.cwd(), "data", "recordings");
    const dirsToScan = Array.from(
      new Set([
        ...(camera.storageTarget?.enabled ? [path.resolve(camera.storageTarget.path)] : []),
        ...storageTargets.map((t) => path.resolve(t.path)),
        defaultDir,
      ])
    );

    const allFiles: StorageFile[] = [];
    const seenPaths = new Set<string>();
    for (const dir of dirsToScan) {
      try {
        const res = await runStorageIO<{ files: StorageFile[] }>("inventory", {
          path: dir,
          cameraId: camera.id,
          date,
        });
        for (const f of res.files) {
          if (!seenPaths.has(f.fullPath)) {
            seenPaths.add(f.fullPath);
            allFiles.push(f);
          }
        }
      } catch {}
    }

    const segSec = Math.max(60, (camera.recordSegmentMinutes || 15) * 60);
    type ClipSpan = { fullPath: string; startSec: number; endSec: number };
    const spans: ClipSpan[] = [];

    for (const file of allFiles) {
      const timing = recordingFileTime(file.name, file.mtimeMs);
      if (timing.dateStr !== date) continue;
      const startSec = parseTimeToSec(timing.timeStr);
      spans.push({
        fullPath: file.fullPath,
        startSec,
        endSec: startSec + segSec,
      });
    }

    spans.sort((a, b) => a.startSec - b.startSec);
    // Tighten segment endSec against next clip startSec
    for (let i = 0; i < spans.length - 1; i += 1) {
      if (spans[i + 1].startSec > spans[i].startSec) {
        spans[i].endSec = Math.min(spans[i].endSec, spans[i + 1].startSec);
      }
    }

    const overlapping = spans
      .map((s) => ({
        fullPath: s.fullPath,
        clipStart: s.startSec,
        winStart: Math.max(s.startSec, fromSec),
        winEnd: Math.min(s.endSec, toSec),
      }))
      .filter((s) => s.winEnd > s.winStart + 1);

    if (overlapping.length === 0) {
      return NextResponse.json(
        { error: `Keine Aufnahmen für ${camera.name} am ${date} zwischen ${fromTime} und ${toTime} Uhr gefunden.` },
        { status: 404 }
      );
    }

    const totalCoveredSec = overlapping.reduce((acc, s) => acc + (s.winEnd - s.winStart), 0);
    const totalFrames = Math.min(1800, Math.max(120, durationSeconds * fps));

    // Distribute sample timestamps evenly across all recorded coverage in the selected window
    const tasks: FrameTask[] = [];
    for (let i = 0; i < totalFrames; i += 1) {
      const targetPos = (i / Math.max(1, totalFrames - 1)) * totalCoveredSec;
      let acc = 0;
      let chosen = overlapping[overlapping.length - 1];
      let offsetInWin = chosen.winEnd - chosen.winStart;

      for (const seg of overlapping) {
        const len = seg.winEnd - seg.winStart;
        if (targetPos <= acc + len) {
          chosen = seg;
          offsetInWin = targetPos - acc;
          break;
        }
        acc += len;
      }

      const offsetInClip = Math.max(0, chosen.winStart - chosen.clipStart + offsetInWin);
      tasks.push({
        filePath: chosen.fullPath,
        offsetSec: offsetInClip,
        orderIndex: i,
      });
    }

    // Prune old completed jobs from memory map
    if (jobs.size > 30) {
      for (const [k, v] of jobs.entries()) {
        if (v.status !== "running" && v.status !== "encoding" && Date.now() - v.createdAt > 3600_000) {
          jobs.delete(k);
        }
      }
    }

    const jobId = crypto.randomBytes(8).toString("hex");
    const job: TimelapseJob = {
      id: jobId,
      cameraId: camera.id,
      cameraName: camera.name,
      date,
      fromTime,
      toTime,
      durationSeconds,
      status: "running",
      percent: 2,
      message: `Starte Zeitraffer (${tasks.length} Keyframes aus ${overlapping.length} Aufnahmen)…`,
      extractedFrames: 0,
      totalFrames: tasks.length,
      createdAt: Date.now(),
      controller: new AbortController(),
    };
    jobs.set(jobId, job);

    void runTimelapseWorker(job, tasks, fps, targetWidth);

    return NextResponse.json({
      ok: true,
      jobId,
      totalFrames: tasks.length,
      clipCount: overlapping.length,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Zeitraffer konnte nicht gestartet werden." },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const jobId = params.get("jobId")?.trim();
  const download = params.get("download") === "1";

  if (!jobId) {
    return NextResponse.json({ error: "jobId fehlt." }, { status: 400 });
  }

  const job = jobs.get(jobId);
  if (!job) {
    return NextResponse.json({ error: "Zeitraffer-Auftrag nicht gefunden." }, { status: 404 });
  }

  if (download) {
    if (job.status !== "ready" || !job.filePath || !fs.existsSync(job.filePath)) {
      return new Response("Zeitraffer ist noch nicht bereit.", { status: 409 });
    }
    const stat = await fsp.stat(job.filePath);
    const safeCam = job.cameraName.replace(/[^a-zA-Z0-9_-]+/g, "_");
    const filename = `Zeitraffer_${safeCam}_${job.date}_${job.fromTime.replace(":", "-")}-${job.toTime.replace(":", "-")}.mp4`;
    const rangeHeader = request.headers.get("range");

    if (rangeHeader) {
      const match = rangeHeader.match(/^bytes=(\d*)-(\d*)/i);
      const start = match?.[1] ? Number(match[1]) : 0;
      const end = match?.[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      const nodeStream = fs.createReadStream(job.filePath, { start, end, highWaterMark: 1024 * 1024 });
      request.signal.addEventListener("abort", () => {
        try { nodeStream.destroy(); } catch {}
      });
      return new Response(Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>, {
        status: 206,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Content-Length": String(end - start + 1),
          "Accept-Ranges": "bytes",
        },
      });
    }

    const nodeStream = fs.createReadStream(job.filePath, { highWaterMark: 1024 * 1024 });
    request.signal.addEventListener("abort", () => {
      try { nodeStream.destroy(); } catch {}
    });

    return new Response(Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>, {
      status: 200,
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(stat.size),
        "Accept-Ranges": "bytes",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  return NextResponse.json(
    {
      ok: true,
      jobId: job.id,
      status: job.status,
      percent: job.percent,
      message: job.message,
      extractedFrames: job.extractedFrames,
      totalFrames: job.totalFrames,
      sizeBytes: job.sizeBytes,
      error: job.error,
      downloadUrl:
        job.status === "ready"
          ? `/api/nvr/recordings/timelapse?jobId=${encodeURIComponent(job.id)}&download=1`
          : null,
    },
    { headers: { "cache-control": "no-store" } }
  );
}

export async function DELETE(request: Request) {
  const jobId = new URL(request.url).searchParams.get("jobId")?.trim();
  if (!jobId) {
    return NextResponse.json({ error: "jobId fehlt." }, { status: 400 });
  }
  const job = jobs.get(jobId);
  if (job) {
    job.controller.abort();
    job.status = "canceled";
    job.message = "Abgebrochen";
  }
  return NextResponse.json({ ok: true });
}
