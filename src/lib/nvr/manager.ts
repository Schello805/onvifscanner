import { prisma } from "@/lib/db";
import { isPrivateIpv4 } from "@/lib/net/ip";
import { decryptSecret } from "@/lib/security";
import { mediaSourceConfig } from "@/lib/mediaSource";
import path from "path";
import { runStorageIO } from "./storageIO";
import { ensureDefaultStorageTarget } from "./storage";
import { effectiveRecordingMode, type RecordingMode } from "@/lib/recordingPolicy";

const MEDIA_MTX_API = process.env.MEDIAMTX_API_URL ?? "http://127.0.0.1:9997";
const { RECORDING_COMPLETE_COMMAND } = require("../../../scripts/recording-completion");
const { motionBufferRecordPattern, BUFFER_SEGMENT_SECONDS } = require("../../../scripts/motion-paths");

export type CameraNvrConfig = {
  recordEnabled: boolean;
  recordMode: RecordingMode;
  recordSegmentMinutes: number;
  motionPreRollSeconds: number;
  motionPostRollSeconds: number;
  storageTargetId?: string | null;
};

const MOTION_BUFFER_SEGMENT_SECONDS = Math.max(3, Number(process.env.MOTION_BUFFER_SEGMENT_SECONDS) || 5);

export function selectMainStreamUri(streamUris: string): string | null {
  try {
    let parsedUris: unknown = [];
    try {
      parsedUris = JSON.parse(streamUris);
    } catch {
      parsedUris = [];
    }

    const streams = Array.isArray(parsedUris)
      ? parsedUris.filter((v): v is string => typeof v === "string" && /^rtsps?:\/\//i.test(v.trim()))
      : [];
    if (!streams.length) return null;

    // Prefer ONVIF-discovered Xiongmai/Sofia `.sdp` URLs over generic vendor fallback paths
    const sdpStreams = streams.filter((u) => /\.sdp(\?|$)/i.test(u));
    if (sdpStreams.length > 0 && streams.indexOf(sdpStreams[0]) === 0) {
      const sdpMain = sdpStreams.find((u) => /stream=0\.sdp/i.test(u));
      return sdpMain || sdpStreams[0];
    }

    const main = streams.find((u) =>
      /main(stream|_|\/)?|101|subtype=0|stream1|profile_?1|channel=?1|\/11(\?|$)|\/ch00_0|\/av_stream\/ch0|first/i.test(u)
    );
    return main || streams[0] || null;
  } catch {
    return null;
  }
}

/**
 * Builds the MediaMTX RTSP source URL with credentials for a camera.
 */
export function getCameraSourceUrl(camera: {
  streamUris: string;
  username?: string | null;
  password?: string | null;
}): string | null {
  try {
    const streamUri = selectMainStreamUri(camera.streamUris);
    if (!streamUri) return null;

    const source = new URL(streamUri);
    if (source.protocol !== "rtsp:" && source.protocol !== "rtsps:") return null;

    if ((process.env.ALLOW_PUBLIC_SCAN ?? "false") !== "true" && !isPrivateIpv4(source.hostname)) {
      return null;
    }

    if (camera.username) {
      source.username = camera.username;
      const dec = decryptSecret(camera.password);
      if (dec) source.password = dec;
    }

    return source.toString();
  } catch {
    return null;
  }
}

/**
 * Synchronizes a single camera's recording setup with MediaMTX.
 */
export async function syncCameraWithMediaMtx(cameraId: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const camera = await prisma.camera.findUnique({
      where: { id: cameraId },
      include: { storageTarget: true },
    });

    if (!camera) {
      return { ok: false, message: "Kamera nicht gefunden." };
    }

    const rawStreamUri = selectMainStreamUri(camera.streamUris);
    const sourceUrl = getCameraSourceUrl(camera);
    if (!rawStreamUri || !sourceUrl) {
      return { ok: false, message: "Keine gültige RTSP-Stream-URL vorhanden." };
    }

    const pathName = camera.id;
    const encodedPath = encodeURIComponent(pathName);

    // Determine storage directory
    let targetPath: string;
    if (camera.storageTarget && camera.storageTarget.enabled) {
      targetPath = camera.storageTarget.path;
    } else {
      const defaultTarget = await ensureDefaultStorageTarget();
      targetPath = defaultTarget ? defaultTarget.path : path.join(process.cwd(), "data", "recordings");
    }

    const cameraRecordDir = path.join(targetPath, camera.id);
    const recordingRequested = effectiveRecordingMode(camera) !== "off";
    let recordingActive = recordingRequested;
    let storageWarning: string | undefined;
    if (recordingRequested) {
      try { await runStorageIO("probe", { path: targetPath }); }
      catch (error) {
        recordingActive = false;
        storageWarning = `Aufnahme pausiert; Livebilder bleiben verfügbar. ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    const motion = effectiveRecordingMode(camera) === "motion";
    const segmentDuration = motion ? `${BUFFER_SEGMENT_SECONDS}s` : `${Math.max(1, camera.recordSegmentMinutes || 15)}m`;
    const recordPattern = motion ? motionBufferRecordPattern(camera.id) : path.join(cameraRecordDir, "%Y-%m-%d_%H-%M-%S-%f");

    const mtxConfig: Record<string, any> = {
      ...mediaSourceConfig({ camera, uri: rawStreamUri, source: sourceUrl, alwaysOn: recordingRequested }),
      record: recordingActive,
      runOnRecordSegmentComplete: RECORDING_COMPLETE_COMMAND,
      ...(recordingActive
        ? {
            recordPath: recordPattern,
            recordFormat: "fmp4",
            recordPartDuration: "1s",
            recordSegmentDuration: segmentDuration,
            recordDeleteAfter: "0s",
          }
        : {}),
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);

    try {
      const existing = await fetch(`${MEDIA_MTX_API}/v3/config/paths/get/${encodedPath}`, {
        cache: "no-store",
        signal: controller.signal,
      });

      const endpoint = existing.ok
        ? `${MEDIA_MTX_API}/v3/config/paths/patch/${encodedPath}`
        : `${MEDIA_MTX_API}/v3/config/paths/add/${encodedPath}`;

      const res = await fetch(endpoint, {
        method: existing.ok ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(mtxConfig),
        signal: controller.signal,
      });

      if (!res.ok) {
        const detail = (await res.text()).slice(0, 200);
        return { ok: false, message: `MediaMTX HTTP ${res.status}: ${detail}` };
      }

      return { ok: true, message: storageWarning };
    } finally {
      clearTimeout(timeout);
    }
  } catch (err: any) {
    return { ok: false, message: err?.message || String(err) };
  }
}

/**
 * Synchronizes all cameras marked with recordEnabled = true with MediaMTX.
 */
export async function syncAllRecordingCameras(): Promise<{ synced: number; errors: string[] }> {
  const recordingCameras = await prisma.camera.findMany({
    where: { recordEnabled: true },
  });

  let synced = 0;
  const errors: string[] = [];

  for (const cam of recordingCameras) {
    const res = await syncCameraWithMediaMtx(cam.id);
    if (res.ok) {
      synced++;
    } else {
      errors.push(`Kamera ${cam.name} (${cam.id}): ${res.message}`);
    }
  }

  return { synced, errors };
}
