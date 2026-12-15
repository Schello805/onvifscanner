import crypto from "crypto";
import net from "net";

type Credentials = {
  username: string;
  password: string;
};

type DigestChallenge = {
  scheme: "Digest" | "Basic";
  realm?: string;
  nonce?: string;
  qop?: string;
};

type RtspResponse = {
  statusCode: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
};

type ActiveBackchannelSession = {
  cameraId: string;
  socket: net.Socket;
  codec: "pcmu" | "pcma";
  payloadType: number;
  rtpChannel: number;
  sessionId: string;
  baseUrl: string;
  cseq: number;
  authChallenge: DigestChallenge | null;
  credentials?: Credentials;
  seq: number;
  timestamp: number;
  ssrc: number;
  leftoverBytes: Buffer;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
};

const activeSessions = new Map<string, ActiveBackchannelSession>();
const SESSION_IDLE_MS = 7_000;

export function linear16ToMulaw(sample: number): number {
  const BIAS = 0x84;
  const CLIP = 32635;
  let sign = (sample >> 8) & 0x80;
  if (sign !== 0) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 0; exponent -= 1, expMask >>= 1) {
    // find segment
  }
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

export function linear16ToAlaw(sample: number): number {
  let sign = (~sample >> 8) & 0x80;
  if (sign === 0) sample = -sample;
  if (sample > 32635) sample = 32635;
  let compressed: number;
  if (sample >= 256) {
    let exponent = 7;
    for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 1; exponent -= 1, expMask >>= 1) {
      // find segment
    }
    const mantissa = (sample >> (exponent + 3)) & 0x0f;
    compressed = (exponent << 4) | mantissa;
  } else {
    compressed = sample >> 4;
  }
  return (compressed ^ (sign ^ 0x55)) & 0xff;
}

function md5Hex(input: string): string {
  return crypto.createHash("md5").update(input).digest("hex");
}

function parseWwwAuthenticate(headerVal: string | undefined): DigestChallenge | null {
  if (!headerVal) return null;
  if (/^digest\b/i.test(headerVal)) {
    const realm = headerVal.match(/realm="([^"]*)"/i)?.[1];
    const nonce = headerVal.match(/nonce="([^"]*)"/i)?.[1];
    const qop = headerVal.match(/qop="([^"]*)"/i)?.[1];
    if (realm && nonce) {
      return { scheme: "Digest", realm, nonce, qop };
    }
  }
  if (/^basic\b/i.test(headerVal)) {
    return { scheme: "Basic" };
  }
  return null;
}

function buildRtspAuthHeader(
  method: string,
  uri: string,
  creds: Credentials | undefined,
  challenge: DigestChallenge | null
): string | null {
  if (!creds || !challenge) return null;
  if (challenge.scheme === "Basic") {
    const encoded = Buffer.from(`${creds.username}:${creds.password}`).toString("base64");
    return `Basic ${encoded}`;
  }
  if (challenge.scheme === "Digest" && challenge.realm && challenge.nonce) {
    const ha1 = md5Hex(`${creds.username}:${challenge.realm}:${creds.password}`);
    const ha2 = md5Hex(`${method}:${uri}`);
    if (challenge.qop && /\bauth\b/i.test(challenge.qop)) {
      const nc = "00000001";
      const cnonce = crypto.randomBytes(6).toString("hex");
      const resp = md5Hex(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:auth:${ha2}`);
      return `Digest username="${creds.username}", realm="${challenge.realm}", nonce="${challenge.nonce}", uri="${uri}", qop=auth, nc=${nc}, cnonce="${cnonce}", response="${resp}"`;
    }
    const resp = md5Hex(`${ha1}:${challenge.nonce}:${ha2}`);
    return `Digest username="${creds.username}", realm="${challenge.realm}", nonce="${challenge.nonce}", uri="${uri}", response="${resp}"`;
  }
  return null;
}

class RtspLineReader {
  private buffer = Buffer.alloc(0);
  private waiters: Array<{
    resolve: (res: RtspResponse) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(private socket: net.Socket) {
    socket.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
    socket.on("error", (err) => this.failAll(err));
    socket.on("close", () => this.failAll(new Error("RTSP-Verbindung geschlossen")));
  }

  private failAll(err: Error) {
    while (this.waiters.length > 0) {
      const w = this.waiters.shift()!;
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  private drain() {
    while (this.waiters.length > 0 && this.buffer.length > 0) {
      // Skip interleaved RTP/RTCP frames ($ + channel + uint16 length)
      if (this.buffer[0] === 0x24) {
        if (this.buffer.length < 4) return;
        const len = this.buffer.readUInt16BE(2);
        if (this.buffer.length < 4 + len) return;
        this.buffer = this.buffer.subarray(4 + len);
        continue;
      }

      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;

      const headerText = this.buffer.subarray(0, headerEnd).toString("utf8");
      const lines = headerText.split("\r\n");
      const statusMatch = lines[0]?.match(/^RTSP\/1\.0\s+(\d{3})\s*(.*)$/i);
      if (!statusMatch) {
        // Resync up to next RTSP/1.0
        const nextRtsp = this.buffer.indexOf("RTSP/1.0", 1);
        this.buffer = nextRtsp >= 0 ? this.buffer.subarray(nextRtsp) : Buffer.alloc(0);
        continue;
      }

      const headers: Record<string, string> = {};
      for (let i = 1; i < lines.length; i += 1) {
        const idx = lines[i].indexOf(":");
        if (idx > 0) {
          const k = lines[i].slice(0, idx).trim().toLowerCase();
          const v = lines[i].slice(idx + 1).trim();
          headers[k] = headers[k] ? `${headers[k]}, ${v}` : v;
        }
      }

      const contentLen = Number(headers["content-length"] || "0") || 0;
      const totalNeeded = headerEnd + 4 + contentLen;
      if (this.buffer.length < totalNeeded) return;

      const body =
        contentLen > 0
          ? this.buffer.subarray(headerEnd + 4, totalNeeded).toString("utf8")
          : "";
      this.buffer = this.buffer.subarray(totalNeeded);

      const waiter = this.waiters.shift()!;
      clearTimeout(waiter.timer);
      waiter.resolve({
        statusCode: Number(statusMatch[1]),
        statusText: statusMatch[2] || "",
        headers,
        body,
      });
    }
  }

  nextResponse(timeoutMs = 3500): Promise<RtspResponse> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error("RTSP-Zeitüberschreitung"));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
      this.drain();
    });
  }
}

function parseBackchannelFromSdp(
  sdp: string,
  baseUrl: string
): { controlUrl: string; codec: "pcmu" | "pcma"; payloadType: number } | null {
  const sections = sdp.split(/\r?\nm=/);
  if (sections.length <= 1) return null;

  for (let i = 1; i < sections.length; i += 1) {
    const block = `m=${sections[i]}`;
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const mediaLine = lines[0];
    if (!mediaLine.toLowerCase().startsWith("m=audio ")) continue;

    // Per ONVIF Streaming Spec 5.3.2, camera backchannel in DESCRIBE SDP carries `a=sendonly`
    const hasSendOnly = lines.some((l) => /^a=sendonly\b/i.test(l));
    if (!hasSendOnly) continue;

    const mediaParts = mediaLine.split(/\s+/);
    const payloadNumbers = mediaParts.slice(3).map((n) => Number(n)).filter(Number.isFinite);

    let chosenCodec: "pcmu" | "pcma" | null = null;
    let chosenPt: number | null = null;

    for (const line of lines) {
      const rtpMatch = line.match(/^a=rtpmap:(\d+)\s+([^/\s]+)\/(\d+)/i);
      if (rtpMatch) {
        const pt = Number(rtpMatch[1]);
        const enc = rtpMatch[2].toUpperCase();
        const rate = Number(rtpMatch[3]);
        if (rate === 8000 && (enc === "PCMU" || enc === "G711U")) {
          chosenCodec = "pcmu";
          chosenPt = pt;
          break;
        }
        if (rate === 8000 && (enc === "PCMA" || enc === "G711A") && !chosenCodec) {
          chosenCodec = "pcma";
          chosenPt = pt;
        }
      }
    }

    if (!chosenCodec) {
      if (payloadNumbers.includes(0)) {
        chosenCodec = "pcmu";
        chosenPt = 0;
      } else if (payloadNumbers.includes(8)) {
        chosenCodec = "pcma";
        chosenPt = 8;
      }
    }

    if (!chosenCodec || chosenPt === null) continue;

    const controlRaw =
      lines.find((l) => /^a=control:/i.test(l))?.replace(/^a=control:\s*/i, "").trim() || "";
    let controlUrl = baseUrl;
    if (controlRaw && controlRaw !== "*") {
      if (/^rtsps?:\/\//i.test(controlRaw)) {
        controlUrl = controlRaw;
      } else {
        const sep = baseUrl.endsWith("/") || controlRaw.startsWith("/") ? "" : "/";
        controlUrl = `${baseUrl}${sep}${controlRaw}`;
      }
    }

    return {
      controlUrl,
      codec: chosenCodec,
      payloadType: chosenPt,
    };
  }

  return null;
}

function refreshSessionIdleTimer(session: ActiveBackchannelSession) {
  if (session.idleTimer) clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => {
    stopBackchannelSession(session.cameraId);
  }, SESSION_IDLE_MS);
}

export function stopBackchannelSession(cameraId: string): void {
  const session = activeSessions.get(cameraId);
  if (!session) return;
  activeSessions.delete(cameraId);
  session.closed = true;
  if (session.idleTimer) clearTimeout(session.idleTimer);
  try {
    if (!session.socket.destroyed && session.sessionId) {
      session.cseq += 1;
      const auth = buildRtspAuthHeader(
        "TEARDOWN",
        session.baseUrl,
        session.credentials,
        session.authChallenge
      );
      const teardownReq =
        `TEARDOWN ${session.baseUrl} RTSP/1.0\r\n` +
        `CSeq: ${session.cseq}\r\n` +
        `User-Agent: ONVIFscanner/Talkback\r\n` +
        `Session: ${session.sessionId}\r\n` +
        (auth ? `Authorization: ${auth}\r\n` : "") +
        `\r\n`;
      session.socket.write(teardownReq);
    }
  } catch {}
  setTimeout(() => {
    try {
      session.socket.destroy();
    } catch {}
  }, 80);
}

export async function ensureBackchannelSession(
  cameraId: string,
  rtspUris: string[],
  credentials?: Credentials
): Promise<ActiveBackchannelSession> {
  const existing = activeSessions.get(cameraId);
  if (existing && !existing.closed && !existing.socket.destroyed) {
    refreshSessionIdleTimer(existing);
    return existing;
  }
  stopBackchannelSession(cameraId);

  let lastError = "Diese Kamera unterstützt kein 2-Wege-Audio (ONVIF Backchannel).";

  for (const rawUri of rtspUris.slice(0, 3)) {
    let parsed: URL;
    try {
      parsed = new URL(rawUri);
    } catch {
      continue;
    }
    if (parsed.protocol !== "rtsp:") continue;

    const effectiveCreds: Credentials | undefined =
      credentials?.username
        ? credentials
        : parsed.username
        ? {
            username: decodeURIComponent(parsed.username),
            password: decodeURIComponent(parsed.password || ""),
          }
        : undefined;

    const host = parsed.hostname;
    const port = Number(parsed.port) || 554;
    parsed.username = "";
    parsed.password = "";
    const cleanUrl = parsed.toString();

    const socket = new net.Socket();
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.destroy();
          reject(new Error("RTSP-Verbindungs-Timeout"));
        }, 2500);
        socket.once("connect", () => {
          clearTimeout(timer);
          socket.setNoDelay(true);
          resolve();
        });
        socket.once("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
        socket.connect(port, host);
      });

      const reader = new RtspLineReader(socket);
      let cseq = 0;
      let challenge: DigestChallenge | null = null;

      const sendRtsp = async (
        method: string,
        targetUri: string,
        extraHeaders: string[]
      ): Promise<RtspResponse> => {
        cseq += 1;
        const auth = buildRtspAuthHeader(method, targetUri, effectiveCreds, challenge);
        const req =
          `${method} ${targetUri} RTSP/1.0\r\n` +
          `CSeq: ${cseq}\r\n` +
          `User-Agent: ONVIFscanner/Talkback\r\n` +
          `Require: www.onvif.org/ver20/backchannel\r\n` +
          (auth ? `Authorization: ${auth}\r\n` : "") +
          extraHeaders.map((h) => `${h}\r\n`).join("") +
          `\r\n`;
        socket.write(req);
        let res = await reader.nextResponse(3200);
        if (res.statusCode === 401 && effectiveCreds) {
          const parsedChallenge = parseWwwAuthenticate(res.headers["www-authenticate"]);
          if (parsedChallenge) {
            challenge = parsedChallenge;
            cseq += 1;
            const retryAuth = buildRtspAuthHeader(method, targetUri, effectiveCreds, challenge);
            const retryReq =
              `${method} ${targetUri} RTSP/1.0\r\n` +
              `CSeq: ${cseq}\r\n` +
              `User-Agent: ONVIFscanner/Talkback\r\n` +
              `Require: www.onvif.org/ver20/backchannel\r\n` +
              (retryAuth ? `Authorization: ${retryAuth}\r\n` : "") +
              extraHeaders.map((h) => `${h}\r\n`).join("") +
              `\r\n`;
            socket.write(retryReq);
            res = await reader.nextResponse(3200);
          }
        }
        return res;
      };

      const describeRes = await sendRtsp("DESCRIBE", cleanUrl, ["Accept: application/sdp"]);
      if (describeRes.statusCode === 401) {
        lastError = "Kamera-Zugangsdaten für 2-Wege-Audio abgelehnt (RTSP 401).";
        socket.destroy();
        continue;
      }
      if (describeRes.statusCode === 551) {
        lastError = "Diese Kamera besitzt keinen ONVIF-Audio-Rückkanal (RTSP 551).";
        socket.destroy();
        continue;
      }
      if (describeRes.statusCode !== 200 || !describeRes.body) {
        lastError = `Kamera lehnte Backchannel-DESCRIBE ab (RTSP ${describeRes.statusCode}).`;
        socket.destroy();
        continue;
      }

      const contentBase = (describeRes.headers["content-base"] || cleanUrl).replace(/\/+$/, "");
      const backchannel = parseBackchannelFromSdp(describeRes.body, contentBase);
      if (!backchannel) {
        lastError = "Kein Lautsprecher-/Rückkanal (sendonly) im Kamera-Stream gefunden.";
        socket.destroy();
        continue;
      }

      const setupRes = await sendRtsp("SETUP", backchannel.controlUrl, [
        "Transport: RTP/AVP/TCP;unicast;interleaved=0-1",
      ]);
      if (setupRes.statusCode !== 200) {
        lastError = `Backchannel-SETUP fehlgeschlagen (RTSP ${setupRes.statusCode}).`;
        socket.destroy();
        continue;
      }

      const rawSession = setupRes.headers["session"] || "";
      const sessionId = rawSession.split(";")[0]?.trim();
      if (!sessionId) {
        lastError = "Kamera lieferte keine RTSP-Session-ID.";
        socket.destroy();
        continue;
      }

      const transportHdr = setupRes.headers["transport"] || "";
      const interleavedMatch = transportHdr.match(/interleaved=(\d+)/i);
      const rtpChannel = interleavedMatch ? Number(interleavedMatch[1]) : 0;

      const playRes = await sendRtsp("PLAY", contentBase, [`Session: ${sessionId}`]);
      if (playRes.statusCode !== 200) {
        lastError = `Backchannel-PLAY fehlgeschlagen (RTSP ${playRes.statusCode}).`;
        socket.destroy();
        continue;
      }

      const session: ActiveBackchannelSession = {
        cameraId,
        socket,
        codec: backchannel.codec,
        payloadType: backchannel.payloadType,
        rtpChannel,
        sessionId,
        baseUrl: contentBase,
        cseq,
        authChallenge: challenge,
        credentials: effectiveCreds,
        seq: crypto.randomInt(0, 0xffff),
        timestamp: crypto.randomInt(0, 0x7fffffff),
        ssrc: crypto.randomInt(1, 0xffffffff),
        leftoverBytes: Buffer.alloc(0),
        idleTimer: null,
        closed: false,
      };

      socket.once("close", () => {
        session.closed = true;
        if (activeSessions.get(cameraId) === session) {
          activeSessions.delete(cameraId);
        }
      });

      activeSessions.set(cameraId, session);
      refreshSessionIdleTimer(session);
      return session;
    } catch (err) {
      try {
        socket.destroy();
      } catch {}
      if (err instanceof Error && err.message) {
        lastError = err.message;
      }
    }
  }

  throw new Error(lastError);
}

/**
 * Encodes 8000 Hz 16-bit signed little-endian mono PCM into 20ms (160-byte) G.711 RTP/RTSP interleaved packets.
 */
export function sendPcmToBackchannel(session: ActiveBackchannelSession, pcm16LeBuffer: Buffer): number {
  if (session.closed || session.socket.destroyed) {
    throw new Error("Gegensprech-Verbindung wurde getrennt.");
  }
  refreshSessionIdleTimer(session);

  const combined =
    session.leftoverBytes.length > 0
      ? Buffer.concat([session.leftoverBytes, pcm16LeBuffer])
      : pcm16LeBuffer;

  const FRAME_SAMPLES = 160; // 20ms @ 8000Hz
  const FRAME_BYTES_PCM = FRAME_SAMPLES * 2;
  let offset = 0;
  let packetsSent = 0;

  while (offset + FRAME_BYTES_PCM <= combined.length) {
    // 4-byte RTSP interleaved header + 12-byte RTP header + 160-byte G.711 payload = 176 bytes
    const packet = Buffer.allocUnsafe(4 + 12 + FRAME_SAMPLES);
    packet[0] = 0x24; // '$'
    packet[1] = session.rtpChannel & 0xff;
    packet.writeUInt16BE(12 + FRAME_SAMPLES, 2);

    // RTP header
    packet[4] = 0x80; // V=2, P=0, X=0, CC=0
    packet[5] = session.payloadType & 0x7f;
    session.seq = (session.seq + 1) & 0xffff;
    packet.writeUInt16BE(session.seq, 6);
    packet.writeUInt32BE(session.timestamp >>> 0, 8);
    session.timestamp = (session.timestamp + FRAME_SAMPLES) >>> 0;
    packet.writeUInt32BE(session.ssrc >>> 0, 12);

    // Encode 160 PCM16LE samples -> G.711
    for (let i = 0; i < FRAME_SAMPLES; i += 1) {
      const sample = combined.readInt16LE(offset + i * 2);
      packet[16 + i] =
        session.codec === "pcmu" ? linear16ToMulaw(sample) : linear16ToAlaw(sample);
    }

    session.socket.write(packet);
    offset += FRAME_BYTES_PCM;
    packetsSent += 1;
  }

  session.leftoverBytes =
    offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);

  return packetsSent;
}
