import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { isPrivateIpv4 } from "@/lib/net/ip";
import { decryptSecret } from "@/lib/security";
import {
  ensureBackchannelSession,
  sendPcmToBackchannel,
  stopBackchannelSession,
} from "@/lib/onvif/backchannel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      cameraId?: string;
      action?: "start" | "audio" | "stop";
      pcmBase64?: string;
    };

    const cameraId = body.cameraId?.trim();
    if (!cameraId) {
      return NextResponse.json({ error: "Kamera-ID fehlt." }, { status: 400 });
    }

    if (body.action === "stop") {
      stopBackchannelSession(cameraId);
      return NextResponse.json({ ok: true, stopped: true });
    }

    const camera = await prisma.camera.findUnique({ where: { id: cameraId } });
    if (!camera) {
      return NextResponse.json({ error: "Kamera nicht gefunden." }, { status: 404 });
    }

    const allowPublic = (process.env.ALLOW_PUBLIC_SCAN ?? "false") === "true";
    if (!allowPublic && !isPrivateIpv4(camera.ip)) {
      return NextResponse.json(
        { error: "Gegensprechen ist nur für lokale Netzwerk-Kameras erlaubt." },
        { status: 400 }
      );
    }

    let parsedStreams: unknown = [];
    try {
      parsedStreams = JSON.parse(camera.streamUris || "[]");
    } catch {}
    const rtspUris = Array.isArray(parsedStreams)
      ? parsedStreams.filter(
          (u): u is string => typeof u === "string" && /^rtsp:\/\//i.test(u.trim())
        )
      : [];

    if (rtspUris.length === 0) {
      return NextResponse.json(
        { error: "Für diese Kamera ist kein RTSP-Stream für 2-Wege-Audio hinterlegt." },
        { status: 400 }
      );
    }

    const plainPassword = decryptSecret(camera.password);
    const credentials = camera.username
      ? { username: camera.username, password: plainPassword }
      : undefined;

    const session = await ensureBackchannelSession(camera.id, rtspUris, credentials);

    if (body.action === "audio" && body.pcmBase64) {
      const pcmBuf = Buffer.from(body.pcmBase64, "base64");
      if (pcmBuf.length > 256 * 1024) {
        return NextResponse.json({ error: "Audio-Paket zu groß." }, { status: 413 });
      }
      const packets = sendPcmToBackchannel(session, pcmBuf);
      return NextResponse.json({ ok: true, codec: session.codec, packets });
    }

    return NextResponse.json({
      ok: true,
      codec: session.codec,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "2-Wege-Audio wird von dieser Kamera nicht unterstützt.",
      },
      { status: 502 }
    );
  }
}
