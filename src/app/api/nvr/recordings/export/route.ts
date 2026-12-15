import { runStorageIO } from "@/lib/nvr/storageIO";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import crypto from "crypto";
import { Readable } from "stream";
import { execFile } from "child_process";
import { promisify } from "util";
import { createShareLink } from "@/lib/shareLinks";
import { recordingFile } from "@/lib/recordingFile";
import { recordingFileTime } from "@/lib/recordingTime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);
const EXPORT_DIR = path.join(process.cwd(), "data", "exports");

async function ensureExportDir() {
  if (!fs.existsSync(EXPORT_DIR)) {
    await fsp.mkdir(EXPORT_DIR, { recursive: true });
  }
}

async function cleanOldExports() {
  try {
    const entries = await fsp.readdir(EXPORT_DIR);
    for (const entry of entries) {
      if (!entry.startsWith("export_") && !entry.startsWith("trim_")) continue;
      const full = path.join(EXPORT_DIR, entry);
      const st = await fsp.stat(full).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 72 * 3600_000) {
        await fsp.rm(full, { force: true }).catch(() => undefined);
      }
    }
  } catch {}
}

async function resolveClipSource(clipId: string): Promise<{
  sourcePath: string;
  cameraName: string;
  startTimeStr: string;
}> {
  // 1. Standard base64url recording clipId
  try {
    const resolved = await recordingFile(clipId);
    const st = await runStorageIO("stat", { path: resolved }).catch(() => null);
    if (st?.isFile) {
      const camDir = path.basename(path.dirname(resolved));
      const cam = await prisma.camera
        .findUnique({ where: { id: camDir }, select: { name: true } })
        .catch(() => null);
      const timing = recordingFileTime(path.basename(resolved), st.mtimeMs);
      return {
        sourcePath: resolved,
        cameraName: cam?.name || "Kamera",
        startTimeStr: `${timing.dateStr} ${timing.timeStr}`,
      };
    }
  } catch {}

  // 2. Fallback: MotionRecording DB id
  const motionRec = await prisma.motionRecording.findUnique({
    where: { id: clipId },
    include: { camera: true },
  });
  if (
    motionRec?.filePath &&
    (await runStorageIO("stat", { path: motionRec.filePath }).then(
      () => true,
      () => false
    ))
  ) {
    return {
      sourcePath: motionRec.filePath,
      cameraName: motionRec.camera?.name || "Kamera",
      startTimeStr: motionRec.startedAt.toISOString().replace("T", " ").slice(0, 19),
    };
  }

  throw new Error("Videodatei nicht gefunden");
}

async function buildExportFile(options: {
  sourcePath: string;
  cameraName: string;
  startTimeStr: string;
  startSec?: number;
  endSec?: number;
  overlay?: boolean;
}): Promise<string> {
  const { sourcePath, cameraName, startTimeStr, overlay = false } = options;
  const hasTrim =
    typeof options.startSec === "number" &&
    typeof options.endSec === "number" &&
    Number.isFinite(options.startSec) &&
    Number.isFinite(options.endSec) &&
    options.endSec > options.startSec + 0.25;

  if (!hasTrim && !overlay) {
    return sourcePath;
  }

  await ensureExportDir();
  void cleanOldExports();

  const startSec = hasTrim ? Math.max(0, Number(options.startSec!.toFixed(2))) : 0;
  const durationSec = hasTrim
    ? Math.max(0.5, Number((options.endSec! - startSec).toFixed(2)))
    : 0;

  const sourceStat = await runStorageIO("stat", { path: sourcePath });
  const hash = crypto
    .createHash("sha256")
    .update(
      `${sourcePath}:${sourceStat.size}:${sourceStat.mtimeMs}:s=${startSec}:d=${durationSec}:ov=${
        overlay ? 1 : 0
      }`
    )
    .digest("hex")
    .slice(0, 18);

  const outPath = path.join(EXPORT_DIR, `${hasTrim ? "trim" : "export"}_${hash}.mp4`);
  if (fs.existsSync(outPath)) {
    return outPath;
  }

  const tmpPath = `${outPath}.${process.pid}.tmp.mp4`;
  const trimInputArgs = hasTrim ? ["-ss", String(startSec)] : [];
  const trimDurationArgs = hasTrim ? ["-t", String(durationSec)] : [];

  try {
    if (!overlay) {
      // Fast lossless stream-copy trim (< 0.5s, 0% video quality loss!)
      try {
        await execFileAsync(
          "ffmpeg",
          [
            "-y",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            ...trimInputArgs,
            "-i",
            sourcePath,
            ...trimDurationArgs,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            tmpPath,
          ],
          { timeout: 60_000 }
        );
        await fsp.rename(tmpPath, outPath);
        return outPath;
      } catch {
        await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
      }
    }

    // Fallback or overlay burn-in via fast libx264
    const textLabel = startTimeStr ? `${cameraName} · ${startTimeStr}` : cameraName;
    const sanitizedText = textLabel.replace(/[:\\']/g, " ");
    const vfArgs = overlay
      ? [
          "-vf",
          `drawtext=text='${sanitizedText}':fontcolor=white:fontsize=20:box=1:boxcolor=black@0.65:boxborderw=6:x=20:y=20`,
        ]
      : [];

    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        ...trimInputArgs,
        "-i",
        sourcePath,
        ...trimDurationArgs,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        ...vfArgs,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        tmpPath,
      ],
      { timeout: 120_000 }
    );
    await fsp.rename(tmpPath, outPath);
    return outPath;
  } finally {
    await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
  }
}

export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const clipId = params.get("clipId")?.trim();
    if (!clipId) {
      return new Response("clipId erforderlich", { status: 400 });
    }
    const startRaw = params.get("startSec");
    const endRaw = params.get("endSec");
    const startSec = startRaw !== null ? Number(startRaw) : undefined;
    const endSec = endRaw !== null ? Number(endRaw) : undefined;

    const resolved = await resolveClipSource(clipId);
    const exportedFile = await buildExportFile({
      ...resolved,
      startSec,
      endSec,
      overlay: false,
    });

    const st = await fsp.stat(exportedFile);
    const safeCam = resolved.cameraName.replace(/[^a-zA-Z0-9_-]+/g, "_");
    const rangeSuffix =
      typeof startSec === "number" && typeof endSec === "number"
        ? `_${Math.floor(startSec)}s-${Math.ceil(endSec)}s`
        : "";
    const downloadFilename = `${safeCam}_${resolved.startTimeStr.replace(/[:\s]+/g, "-")}${rangeSuffix}.mp4`;

    const nodeStream = fs.createReadStream(exportedFile, { highWaterMark: 1024 * 1024 });
    req.signal.addEventListener("abort", () => {
      try {
        nodeStream.destroy();
      } catch {}
    });

    return new Response(Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>, {
      status: 200,
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(st.size),
        "Content-Disposition": `attachment; filename="${downloadFilename}"`,
        "Cache-Control": "private, no-cache",
      },
    });
  } catch (error: any) {
    return new Response(error?.message || "Zuschnitt fehlgeschlagen", {
      status: error?.message === "Videodatei nicht gefunden" ? 404 : 500,
    });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const {
      clipId,
      overlay = true,
      shareHours = 48,
      startSec,
      endSec,
    } = body as {
      clipId?: string;
      overlay?: boolean;
      shareHours?: number;
      startSec?: number;
      endSec?: number;
    };

    if (!clipId || typeof clipId !== "string") {
      return NextResponse.json({ error: "clipId erforderlich" }, { status: 400 });
    }

    const resolved = await resolveClipSource(clipId);
    let finalExportPath = resolved.sourcePath;

    try {
      finalExportPath = await buildExportFile({
        ...resolved,
        startSec: typeof startSec === "number" ? startSec : undefined,
        endSec: typeof endSec === "number" ? endSec : undefined,
        overlay: Boolean(overlay),
      });
    } catch (ffmpegErr: any) {
      console.warn("Export processing fallback:", ffmpegErr?.message || ffmpegErr);
      finalExportPath = resolved.sourcePath;
    }

    let shareResult = null;
    if (Number(shareHours) > 0) {
      shareResult = await createShareLink({
        clipId,
        filePath: finalExportPath,
        cameraName: resolved.cameraName,
        expiresHours: Number(shareHours),
        hasOverlay: Boolean(overlay),
      });
    }

    return NextResponse.json({
      ok: true,
      hasOverlay: finalExportPath !== resolved.sourcePath,
      shareToken: shareResult?.token || null,
      shareUrl: shareResult ? `/share/${shareResult.token}` : null,
      expiresAt: shareResult?.expiresAt || null,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Export fehlgeschlagen" },
      { status: error?.message === "Videodatei nicht gefunden" ? 404 : 500 }
    );
  }
}
