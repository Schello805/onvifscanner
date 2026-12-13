import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import path from "path";
import { Readable } from "stream";
import { compatiblePlaybackVideo } from "@/lib/playbackVideo";
import { runStorageIO, openStorageReadStream } from "@/lib/nvr/storageIO";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let cachedAllowedDirs: string[] | null = null;
let cachedAllowedDirsAt = 0;

async function getAllowedDirs(): Promise<string[]> {
  const now = Date.now();
  if (cachedAllowedDirs && now - cachedAllowedDirsAt < 30_000) {
    return cachedAllowedDirs;
  }
  const targets = await prisma.storageTarget.findMany();
  cachedAllowedDirs = [
    ...targets.map((target) => path.resolve(target.path)),
    path.resolve(process.cwd(), "data", "recordings"),
    path.resolve(process.cwd(), "data", "motion-buffer"),
    path.resolve(process.cwd(), "data", "motion-staging"),
    path.resolve(process.env.PLAYBACK_CACHE_DIR || path.join(process.cwd(), "data", "playback-cache")),
  ];
  cachedAllowedDirsAt = now;
  return cachedAllowedDirs;
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const clipId = searchParams.get("clipId");
    const download = searchParams.get("download") === "1";
    const liveTranscode = searchParams.get("transcode") === "1";

    if (!clipId) {
      return new Response("Clip ID missing", { status: 400 });
    }

    let decodedPath = "";
    try {
      decodedPath = Buffer.from(clipId, "base64url").toString("utf-8");
    } catch {
      return new Response("Invalid clip ID", { status: 400 });
    }

    let resolved = path.resolve(decodedPath);

    // Verify file is within an approved storage target or system recording directories
    const allowedDirs = await getAllowedDirs();

    let isAllowed = allowedDirs.some((dir) => {
      const relative = path.relative(dir, resolved);
      return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
    });

    if (!isAllowed) {
      const dbRecording = await prisma.motionRecording.findFirst({
        where: { filePath: resolved },
        select: { id: true },
      });
      if (dbRecording) {
        isAllowed = true;
      }
    }

    if (!isAllowed) {
      return new Response("Access denied", { status: 403 });
    }

    let stat = await runStorageIO("stat", { path: resolved });

    if (liveTranscode && !download) {
      resolved = await compatiblePlaybackVideo(resolved);
      stat = await runStorageIO("stat", { path: resolved });
    }

    // 2. Direct native streaming (default): 0 ms latency, 0% CPU, instant YouTube-style seeking
    const fileSize = stat.size;
    const filename = path.basename(resolved);
    const rangeHeader = req.headers.get("range");

    if (rangeHeader && !download) {
      const match = rangeHeader.match(/^bytes=(\d*)-(\d*)/i);
      if (!match || (!match[1] && !match[2])) {
        return new Response("Requested range not satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${fileSize}` },
        });
      }

      const suffixLength = match[1] ? 0 : Number(match[2]);
      const start = match[1]
        ? Number(match[1])
        : Math.max(0, fileSize - Math.min(fileSize, suffixLength));

      const requestedEnd = match[2] && match[1] ? Number(match[2]) : fileSize - 1;
      const end = Math.min(requestedEnd, fileSize - 1);

      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
        return new Response("Requested range not satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${fileSize}` },
        });
      }

      const chunkSize = end - start + 1;
      const nodeStream = await openStorageReadStream(resolved, { start, end, signal: req.signal });
      nodeStream.on("error", () => {});
      req.signal.addEventListener("abort", () => {
        try { nodeStream.destroy(); } catch {}
      });
      const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

      return new Response(webStream, {
        status: 206,
        headers: {
          "Content-Range": `bytes ${start}-${end}/${fileSize}`,
          "Accept-Ranges": "bytes",
          "Content-Length": chunkSize.toString(),
          "Content-Type": "video/mp4",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    // Full file streaming
    const nodeStream = await openStorageReadStream(resolved, { signal: req.signal });
    req.signal.addEventListener("abort", () => {
      try { nodeStream.destroy(); } catch {}
    });
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

    const headers: Record<string, string> = {
      "Content-Length": fileSize.toString(),
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=86400",
    };

    if (download) {
      headers["Content-Disposition"] = `attachment; filename="${filename}"`;
    }

    return new Response(webStream, {
      status: 200,
      headers,
    });
  } catch (error: any) {
    console.error("GET /api/nvr/recordings/stream error:", error);
    return new Response(error?.message || "Stream error", { status: error?.code === "ENOENT" ? 404 : String(error?.code || "").startsWith("STORAGE_") ? 503 : 500 });
  }
}
