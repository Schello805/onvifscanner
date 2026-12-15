import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { effectiveRecordingMode, normalizeRecordingMode } from "@/lib/recordingPolicy";
import { readOperationalState } from "@/lib/operations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type NormalizedTrack = {
  type: "video" | "audio" | "other";
  codec: string;
};

type BitrateSample = { bytes: number; ts: number; bps: number };

// Persist bitrate tracker on globalThis so Next.js worker boundaries / hot reloads never reset samples
const globalForHealth = globalThis as unknown as {
  __onvifHealthTrafficSamples?: Map<string, BitrateSample>;
};
const prevTrafficSamples =
  globalForHealth.__onvifHealthTrafficSamples ??
  (globalForHealth.__onvifHealthTrafficSamples = new Map<string, BitrateSample>());

function classifyTrack(rawTrack: unknown): NormalizedTrack | null {
  let codecRaw = "";
  let explicitType = "";

  if (typeof rawTrack === "string") {
    codecRaw = rawTrack.trim();
  } else if (rawTrack && typeof rawTrack === "object") {
    const obj = rawTrack as Record<string, unknown>;
    codecRaw = String(obj.codec ?? obj.format ?? obj.name ?? "").trim();
    explicitType = String(obj.type ?? obj.kind ?? "").trim().toLowerCase();
  }

  if (!codecRaw) return null;

  const upper = codecRaw.toUpperCase();
  let codecLabel = codecRaw;
  let trackType: "video" | "audio" | "other" = "other";

  if (upper.includes("H264") || upper.includes("AVC")) {
    codecLabel = "H.264";
    trackType = "video";
  } else if (upper.includes("H265") || upper.includes("HEVC")) {
    codecLabel = "H.265";
    trackType = "video";
  } else if (upper === "AV1") {
    codecLabel = "AV1";
    trackType = "video";
  } else if (upper === "VP8" || upper === "VP9") {
    codecLabel = upper;
    trackType = "video";
  } else if (upper.includes("MJPEG") || upper === "JPEG") {
    codecLabel = "MJPEG";
    trackType = "video";
  } else if (upper.includes("MPEG-4 VIDEO") || upper.includes("MPEG4 VIDEO")) {
    codecLabel = "MPEG-4";
    trackType = "video";
  } else if (upper.includes("MPEG-4 AUDIO") || upper.includes("MPEG4-AUDIO") || upper.includes("AAC") || upper.includes("MP4A")) {
    codecLabel = "AAC";
    trackType = "audio";
  } else if (upper.includes("G711") || upper.includes("PCMA") || upper.includes("PCMU")) {
    codecLabel = "G.711";
    trackType = "audio";
  } else if (upper.includes("G726")) {
    codecLabel = "G.726";
    trackType = "audio";
  } else if (upper.includes("G722")) {
    codecLabel = "G.722";
    trackType = "audio";
  } else if (upper.includes("OPUS")) {
    codecLabel = "Opus";
    trackType = "audio";
  } else if (upper.includes("LPCM") || upper === "PCM") {
    codecLabel = "PCM";
    trackType = "audio";
  } else if (upper.includes("MP3") || upper.includes("MPEG-1 AUDIO")) {
    codecLabel = "MP3";
    trackType = "audio";
  } else if (upper.includes("AC3") || upper.includes("AC-3")) {
    codecLabel = "AC-3";
    trackType = "audio";
  } else if (upper.includes("GENERIC") || upper.includes("METADATA") || upper.includes("ONVIF")) {
    // ONVIF metadata / backchannel RTP track (e.g. "generic" in MediaMTX) – hide or label cleanly as Metadata
    codecLabel = "Meta";
    trackType = "other";
  } else if (explicitType === "video" || explicitType === "audio") {
    trackType = explicitType;
  }

  return { type: trackType, codec: codecLabel };
}

export async function GET() {
  try {
    const nowMs = Date.now();
    const operations = await readOperationalState();
    const nowDate = new Date(nowMs);
    const yesterday = new Date(nowMs - 24 * 60 * 60 * 1000);

    const [cameras, statusLogs24h] = await Promise.all([
      prisma.camera.findMany({
        include: { status: true, storageTarget: true },
        orderBy: { sortOrder: "asc" },
      }),
      prisma.cameraStatusLog.findMany({
        where: { timestamp: { gte: yesterday } },
        orderBy: { timestamp: "desc" },
      }),
    ]);

    // Query MediaMTX live paths (fetch up to 500 paths to cover main + _live + _sub + _motion)
    let mtxPaths: any[] = [];
    let mtxAlive = false;
    try {
      const res = await fetch("http://127.0.0.1:9997/v3/paths/list?itemsPerPage=500", {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        const json = await res.json();
        mtxPaths = json.items || [];
        mtxAlive = true;
      }
    } catch {
      mtxAlive = false;
    }

    const mtxMap = new Map<string, any>();
    for (const item of mtxPaths) {
      if (item && item.name) {
        mtxMap.set(item.name, item);
      }
    }

    const logsByCamera = new Map<string, typeof statusLogs24h>();
    for (const log of statusLogs24h) {
      const list = logsByCamera.get(log.cameraId) || [];
      list.push(log);
      logsByCamera.set(log.cameraId, list);
    }

    let totalBitrateBps = 0;

    const cameraHealth = cameras.map((cam) => {
      const logs = logsByCamera.get(cam.id) || [];
      const disconnects = logs.filter((l) => l.status === "offline").length;

      // Calculate approximate uptime in the last 24h
      let uptimePercent = 100;
      if (disconnects > 0) {
        uptimePercent = Math.max(10, Math.round(100 - disconnects * 4));
      }
      if (cam.status && !cam.status.isOnline) {
        uptimePercent = Math.min(uptimePercent, 50);
      }

      // Aggregate all MediaMTX paths belonging to this camera:
      // main NVR path (cam.id), live WebRTC paths (cam.id_live, cam.id_sub), and motion buffer path (cam.id_motion)
      const candidatePaths = [
        mtxMap.get(cam.id),
        mtxMap.get(`${cam.id}_live`),
        mtxMap.get(`${cam.id}_sub`),
        mtxMap.get(`${cam.id}_motion`),
      ].filter(Boolean);

      const readyPaths = candidatePaths.filter((p) => Boolean(p.ready));
      const isStreaming = readyPaths.length > 0;
      const primaryPath = readyPaths[0] ?? candidatePaths[0] ?? null;

      const bytesReceived = candidatePaths.reduce((sum, p) => sum + (Number(p.bytesReceived) || 0), 0);

      // Count external WebRTC / HLS viewers across live & main paths (exclude internal RTSP loopbacks if identifiable)
      let readers = 0;
      for (const p of candidatePaths) {
        if (Array.isArray(p.readers)) {
          for (const r of p.readers) {
            const rType = String(r?.type ?? "").toLowerCase();
            if (rType.includes("webrtc") || rType.includes("hls") || !rType) {
              readers += 1;
            }
          }
        }
      }

      // Compute smooth live bitrate (bits per second)
      let bitrateBps = 0;
      const prev = prevTrafficSamples.get(cam.id);
      if (isStreaming && bytesReceived > 0) {
        if (prev && bytesReceived >= prev.bytes) {
          const dtSec = (nowMs - prev.ts) / 1000;
          if (dtSec >= 0.8 && dtSec <= 30) {
            const instantBps = Math.round(((bytesReceived - prev.bytes) * 8) / dtSec);
            bitrateBps = prev.bps > 0 ? Math.round(prev.bps * 0.35 + instantBps * 0.65) : instantBps;
            prevTrafficSamples.set(cam.id, { bytes: bytesReceived, ts: nowMs, bps: bitrateBps });
          } else if (dtSec < 0.8) {
            bitrateBps = prev.bps;
          } else {
            prevTrafficSamples.set(cam.id, { bytes: bytesReceived, ts: nowMs, bps: 0 });
          }
        } else {
          // First sample or stream restarted: estimate average bitrate since readyTime (even for multi-hour NVR streams)
          if (primaryPath?.readyTime) {
            const ageSec = (nowMs - new Date(primaryPath.readyTime).getTime()) / 1000;
            if (ageSec > 1 && ageSec < 30 * 86400) {
              bitrateBps = Math.round((bytesReceived * 8) / ageSec);
            }
          }
          prevTrafficSamples.set(cam.id, { bytes: bytesReceived, ts: nowMs, bps: bitrateBps });
        }
      } else {
        prevTrafficSamples.delete(cam.id);
      }

      totalBitrateBps += bitrateBps;

      // Parse and deduplicate tracks (video first, then audio; hide noisy "Meta" unless no other tracks exist)
      const rawTracks = Array.isArray(primaryPath?.tracks) ? primaryPath.tracks : [];
      const parsedTracks: NormalizedTrack[] = [];
      const seenCodecs = new Set<string>();
      for (const t of rawTracks) {
        const norm = classifyTrack(t);
        if (!norm) continue;
        if (!seenCodecs.has(norm.codec)) {
          seenCodecs.add(norm.codec);
          parsedTracks.push(norm);
        }
      }
      const meaningfulTracks = parsedTracks.some((t) => t.type !== "other")
        ? parsedTracks.filter((t) => t.type !== "other")
        : parsedTracks;
      meaningfulTracks.sort((a, b) => {
        const order = { video: 0, audio: 1, other: 2 };
        return order[a.type] - order[b.type];
      });

      const normRecMode = normalizeRecordingMode(cam);
      const effRecMode = effectiveRecordingMode(cam, nowDate);
      const recordingConfigured = Boolean(cam.recordEnabled && effRecMode !== "off");
      const operation = operations.cameras[cam.id];
      const isRecording = Boolean(operation && nowMs - Date.parse(operation.checkedAt) < 60000 && operation.recording === "writing");
      const isSchedulePaused = Boolean(
        cam.recordEnabled && normRecMode === "scheduled_continuous" && effRecMode === "off"
      );
      const scheduleWindow =
        normRecMode === "scheduled_continuous"
          ? `${cam.motionScheduleStart || "22:00"}–${cam.motionScheduleEnd || "06:00"}`
          : null;
      const isOnline = cam.status?.isOnline ?? false;
      const streamBroken = Boolean(isOnline && recordingConfigured && !isStreaming);

      // Hide bogus legacy thumbnail-width resolutions ("512×...", "200×...") until auto-healed
      const cleanResolution =
        cam.resolution && !cam.resolution.startsWith("512×") && !cam.resolution.startsWith("200×")
          ? cam.resolution
          : null;

      return {
        id: cam.id,
        name: cam.name,
        ip: cam.ip,
        group: cam.group || null,
        manufacturer: cam.manufacturer || null,
        resolution: cleanResolution,
        isOnline: cam.status?.isOnline ?? false,
        lastSeen: cam.status?.lastSeen?.toISOString() || null,
        pingFailures: cam.status?.pingFailures ?? 0,
        disconnects24h: disconnects,
        uptimePercent,
        isRecording,
        recordingConfigured,
        recordingStatus: operation?.recording || "unknown",
        recordingDetail: operation?.detail || "Noch kein Schreibnachweis",
        lastFinishedClip: operation?.lastFinishedClip || null,
        isSchedulePaused,
        scheduleWindow,
        streamBroken,
        streaming: {
          active: isStreaming,
          readySince: primaryPath?.readyTime || null,
          readers,
          bytesReceived,
          bitrateBps,
          tracks: meaningfulTracks,
        },
      };
    });

    return NextResponse.json({
      ok: true,
      mediaMtxAlive: mtxAlive,
      cameras: cameraHealth,
      totalCameras: cameras.length,
      onlineCameras: cameraHealth.filter((c) => c.isOnline).length,
      totalBitrateBps,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || String(err) }, { status: 500 });
  }
}
