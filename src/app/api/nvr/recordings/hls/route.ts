import { promises as fs } from "fs";
import { recordingFile } from "@/lib/recordingFile";
import { getCacheBaseDir, recordingProfile, recordingManifest, recordingSegment } from "@/lib/recordingHls";
import path from "path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const started = Date.now();
  const directory = getCacheBaseDir();
  let kind = "playlist";
  let status = "Fehler";
  let bytes = 0;
  let diskMs = 0;
  let measuring = false;
  try {
    const params = new URL(request.url).searchParams;
    const clipId = params.get("clipId");
    if (!clipId) return new Response("Clip ID missing", { status: 400 });
    const source = await recordingFile(clipId);
    measuring = true;
    void fs.mkdir(directory, { recursive: true }).then(() => fs.writeFile(path.join(directory, "active"), "")).catch(() => undefined);
    const compatibility = params.get("compatibility") === "1";
    const segment = params.get("segment");
    if (segment !== null) {
      kind = "segment";
      const file = await recordingSegment(source, Number(segment), request.signal, compatibility);
      const readStart = Date.now();
      const data = await fs.readFile(file);
      diskMs = Date.now() - readStart;
      bytes = data.length;
      status = "OK";
      const totalMs = Math.max(1, Date.now() - started);
      const mbPerSec = (bytes / (1024 * 1024)) / (totalMs / 1000);
      return new Response(new Uint8Array(data), {
        headers: {
          "Content-Type": "video/mp2t",
          "Cache-Control": "private, max-age=3600",
          "X-Disk-Read-MBps": mbPerSec.toFixed(2),
          "X-Segment-Bytes": String(bytes),
          "X-Read-Ms": String(Math.round(totalMs)),
        },
      });
    }
    const profile = await recordingProfile(source, compatibility);
    status = profile.offsets ? "Direktzugriff" : profile.copyVideo ? "Kopie" : "Umwandlung";
    return new Response(recordingManifest(clipId, profile.duration, profile.boundaries, compatibility), {
      headers: { "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "private, no-cache" },
    });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    console.error("[Recording HLS]", error);
    const message = error instanceof Error ? error.message : "Videosegment konnte nicht geladen werden";
    const failure = error as { code?: string; killed?: boolean; path?: string };
    const status = message === "Access denied" || failure.code === "EACCES" ? 403
      : failure.code === "ENOENT" ? (failure.path?.includes("ffprobe") || failure.path?.includes("ffmpeg") ? 503 : 404)
      : String(failure.code || "").startsWith("STORAGE_") ? 503 : failure.killed ? 504 : message === "Ungültiges Videosegment" ? 400 : 500;
    return new Response(message, { status });
  } finally {
    if (measuring) {
      const sample = { at: Date.now(), ms: Date.now() - started, status: request.signal.aborted ? "Abgebrochen" : status, bytes, diskMs };
      void fs.writeFile(path.join(directory, kind + ".json"), JSON.stringify(sample)).catch(() => undefined);
    }
  }
}
