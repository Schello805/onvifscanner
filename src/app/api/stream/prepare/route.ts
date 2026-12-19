import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { isPrivateIpv4 } from "@/lib/net/ip";
import { decryptSecret } from "@/lib/security";
import { mediaSourceConfig } from "@/lib/mediaSource";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MEDIA_MTX_API = process.env.MEDIAMTX_API_URL ?? "http://127.0.0.1:9997";
const execFileAsync = promisify(execFile);

type ProbeInfo = {
  reachable: boolean;
  codec: string | null;
  expiresAt: number;
};

const codecCache = new Map<string, ProbeInfo>();

async function probeVideoCodec(source: string, timeoutMs = 6_000): Promise<ProbeInfo> {
  const cached = codecCache.get(source);
  if (cached && cached.expiresAt > Date.now()) return cached;

  let codec: string | null = null;
  let reachable = false;
  try {
    const rwTimeoutUs = String(Math.max(2_000_000, (timeoutMs - 500) * 1000));
    const result = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-rtsp_transport",
        "tcp",
        "-rw_timeout",
        rwTimeoutUs,
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        source,
      ],
      { timeout: timeoutMs, maxBuffer: 64 * 1024 }
    );
    codec = String(result.stdout || "").trim().split(/\s+/)[0]?.toLowerCase() || null;
    reachable = Boolean(codec);
  } catch {
    reachable = false;
  }

  const entry: ProbeInfo = {
    reachable,
    codec,
    expiresAt: Date.now() + (reachable ? 30 * 60_000 : 10 * 60_000),
  };
  if (codecCache.size > 500) codecCache.clear();
  codecCache.set(source, entry);
  return entry;
}

function isLikelySubStreamUri(uri: string, storedIndex: number): boolean {
  const lower = uri.toLowerCase();
  if (
    lower.includes("subtype=1") ||
    lower.includes("/channels/102") ||
    lower.includes("/channels/2") ||
    lower.includes("/102") ||
    lower.includes("stream2") ||
    lower.includes("stream=1") ||
    lower.includes("_sub") ||
    lower.includes("/sub") ||
    lower.includes("/video2") ||
    lower.includes("/s2/live") ||
    lower.includes("/live/ch1") ||
    lower.includes("ch0_1.264")
  ) {
    return true;
  }
  return storedIndex > 0;
}

/**
 * Synthesizes vendor-specific RTSP substream URLs when only a single mainstream URL is saved on the camera.
 * Enables low-bandwidth mobile/grid sub-streaming AND rescues 4K H.265 cameras whose substream is H.264.
 */
function deriveVendorSubstreams(storedUris: string[]): string[] {
  const existing = new Set(storedUris.map((u) => u.trim()));
  const derived: string[] = [];
  const add = (candidate: string) => {
    const trimmed = candidate.trim();
    if (trimmed && !existing.has(trimmed) && !derived.includes(trimmed)) {
      derived.push(trimmed);
    }
  };

  for (const uri of storedUris) {
    // Hikvision / Safire / Annke
    if (/\/Streaming\/Channels\/101\b/i.test(uri)) {
      add(uri.replace(/\/Streaming\/Channels\/101\b/i, "/Streaming/Channels/102"));
    }
    if (/\/h26[45]\/ch1\/main\/av_stream/i.test(uri)) {
      add(uri.replace(/\/h26[45]\/ch1\/main\/av_stream/i, "/h264/ch1/sub/av_stream"));
    }
    // Dahua / Imou / Amcrest
    if (/subtype=0\b/i.test(uri)) {
      add(uri.replace(/subtype=0\b/i, "subtype=1"));
    }
    // Tapo / TP-Link / Generic ONVIF
    if (/\/stream1\b/i.test(uri)) {
      add(uri.replace(/\/stream1\b/i, "/stream2"));
    }
    // Reolink (including 4K H.265 main -> H.264 sub!)
    if (/h26[45]Preview_01_main/i.test(uri)) {
      add(uri.replace(/h26[45]Preview_01_main/i, "h264Preview_01_sub"));
    }
    // Xiongmai / Besder (.sdp)
    if (/stream=0\.sdp/i.test(uri)) {
      add(uri.replace(/stream=0\.sdp/i, "stream=1.sdp"));
    } else if (/([?&])stream=0\b/i.test(uri)) {
      add(uri.replace(/([?&])stream=0\b/i, "$1stream=1"));
    }
    // HiSilicon / SONOFF / Generic ch0
    if (/\/live\/ch0\b/i.test(uri)) {
      add(uri.replace(/\/live\/ch0\b/i, "/live/ch1"));
    }
    if (/ch0_0\.264/i.test(uri)) {
      add(uri.replace(/ch0_0\.264/i, "ch0_1.264"));
    }
    if (/\/11$/i.test(uri)) {
      add(uri.replace(/\/11$/i, "/12"));
    }
  }

  return derived.slice(0, 3);
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { cameraId?: string; quality?: "main" | "sub" };
    const cameraId = body.cameraId?.trim();
    const preferredQuality = body.quality === "sub" ? "sub" : "main";
    if (!cameraId) return NextResponse.json({ error: "Kamera-ID fehlt." }, { status: 400 });

    const camera = await prisma.camera.findUnique({ where: { id: cameraId } });
    if (!camera) return NextResponse.json({ error: "Kamera wurde nicht gefunden." }, { status: 404 });

    let streamUris: unknown = [];
    try {
      streamUris = JSON.parse(camera.streamUris);
    } catch {
      streamUris = [];
    }
    const storedCandidates = Array.isArray(streamUris)
      ? streamUris
          .map((v) => (typeof v === "string" ? v.trim() : ""))
          .filter((value) => /^rtsps?:\/\//i.test(value))
      : [];
    if (!storedCandidates.length) {
      return NextResponse.json(
        { error: "Für diese Kamera ist keine RTSP-Stream-URL gespeichert." },
        { status: 400 }
      );
    }

    const storedHasSub = storedCandidates.some((u, idx) => isLikelySubStreamUri(u, idx));
    const synthesizedSubs = storedHasSub ? [] : deriveVendorSubstreams(storedCandidates);

    type CandidateItem = {
      uri: string;
      isSub: boolean;
      synthesized: boolean;
      order: number;
    };

    const candidatePool: CandidateItem[] = [
      ...storedCandidates.map((uri, idx) => ({
        uri,
        isSub: isLikelySubStreamUri(uri, idx),
        synthesized: false,
        order: idx,
      })),
      ...synthesizedSubs.map((uri, idx) => ({
        uri,
        isSub: true,
        synthesized: true,
        order: storedCandidates.length + idx,
      })),
    ];

    const orderedCandidates = [...candidatePool].sort((a, b) => {
      const subA = a.isSub ? 1 : 0;
      const subB = b.isSub ? 1 : 0;
      if (preferredQuality === "sub" && subA !== subB) return subB - subA;
      if (preferredQuality === "main" && subA !== subB) return subA - subB;
      if (a.synthesized !== b.synthesized) return a.synthesized ? 1 : -1;
      return a.order - b.order;
    });

    const allowPublic = (process.env.ALLOW_PUBLIC_SCAN ?? "false") === "true";
    let chosenSource: URL | null = null;
    let chosenItem: CandidateItem | null = null;
    let chosenCodec: string | null = null;
    let hevcFallback: { source: URL; item: CandidateItem; codec: string } | null = null;
    let unsupportedCodecSeen: string | null = null;

    const plainPassword = decryptSecret(camera.password);
    for (const item of orderedCandidates) {
      let parsed: URL;
      try {
        parsed = new URL(item.uri);
      } catch {
        continue;
      }
      if (parsed.protocol !== "rtsp:" && parsed.protocol !== "rtsps:") continue;
      if (!allowPublic && !isPrivateIpv4(parsed.hostname)) continue;

      if (camera.username) {
        parsed.username = camera.username;
        parsed.password = plainPassword;
      }

      const probe = await probeVideoCodec(parsed.toString(), item.synthesized ? 3_200 : 6_500);
      if (item.synthesized && !probe.reachable) {
        continue;
      }
      if (probe.codec && !["h264", "vp8", "vp9", "av1"].includes(probe.codec)) {
        unsupportedCodecSeen = probe.codec;
        if ((probe.codec === "hevc" || probe.codec === "h265") && !hevcFallback) {
          hevcFallback = { source: parsed, item, codec: probe.codec };
        }
        continue;
      }

      chosenSource = parsed;
      chosenItem = item;
      chosenCodec = probe.codec;
      break;
    }

    // If only H.265/HEVC is available (no H.264 substream), serve it via MediaMTX LL-HLS (fMP4)
    let useHlsPrimary = false;
    if ((!chosenSource || !chosenItem) && hevcFallback) {
      chosenSource = hevcFallback.source;
      chosenItem = hevcFallback.item;
      chosenCodec = hevcFallback.codec;
      useHlsPrimary = true;
    }

    if (!chosenSource || !chosenItem) {
      if (unsupportedCodecSeen) {
        const codecLabel =
          unsupportedCodecSeen === "hevc" || unsupportedCodecSeen === "h265"
            ? "H.265/HEVC"
            : unsupportedCodecSeen.toUpperCase();
        return NextResponse.json(
          {
            error: `${codecLabel} kann auf diesem Gerät nicht zuverlässig als WebRTC wiedergegeben werden. Die Snapshot-Ansicht bleibt aktiv.`,
            code: "UNSUPPORTED_WEBRTC_CODEC",
            codec: unsupportedCodecSeen,
            fallback: "snapshot",
          },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: "Die gespeicherte Stream-URL ist ungültig." }, { status: 400 });
    }

    const chosenIsSub = chosenItem.isSub && candidatePool.length > 1;
    const pathName = chosenIsSub ? `${camera.id}_sub` : `${camera.id}_live`;
    const encodedPath = encodeURIComponent(pathName);
    const config = {
      ...mediaSourceConfig({ camera, uri: chosenItem.uri, source: chosenSource.toString() }),
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    try {
      const existing = await fetch(`${MEDIA_MTX_API}/v3/config/paths/get/${encodedPath}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const endpoint = existing.ok
        ? `${MEDIA_MTX_API}/v3/config/paths/patch/${encodedPath}`
        : `${MEDIA_MTX_API}/v3/config/paths/add/${encodedPath}`;
      const response = await fetch(endpoint, {
        method: existing.ok ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(config),
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        throw new Error(`MediaMTX HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
      }
    } catch (error) {
      const detail =
        error instanceof Error && error.name === "AbortError"
          ? "Zeitüberschreitung"
          : error instanceof Error
          ? error.message
          : "unbekannter Fehler";
      return NextResponse.json(
        { error: `Live-Streaming-Dienst ist nicht erreichbar (${detail}).` },
        { status: 503 }
      );
    } finally {
      clearTimeout(timeout);
    }

    return NextResponse.json({
      ok: true,
      codec: chosenCodec,
      quality: chosenIsSub ? "sub" : "main",
      transport: useHlsPrimary ? "hls" : "webrtc",
      whepUrl: useHlsPrimary ? undefined : `/api/webrtc/${encodeURIComponent(pathName)}/whep`,
      hlsUrl: `/api/hls/${encodeURIComponent(pathName)}/index.m3u8`,
      playbackUrl: `/api/webrtc/${encodeURIComponent(pathName)}/?controls=false&muted=true&autoplay=true&playsInline=true`,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Stream konnte nicht vorbereitet werden." },
      { status: 500 }
    );
  }
}
