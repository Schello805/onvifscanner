import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { prisma } from "@/lib/db";
import { isPrivateIpv4 } from "@/lib/net/ip";
import { decryptSecret } from "@/lib/security";
import { onvifSoapCall } from "@/lib/onvif/soap";
import { extractCapabilityXAddr, extractProfiles } from "@/lib/onvif/probeOnvif";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type PtzPresetItem = {
  token: string;
  name: string;
};

type PtzSession = {
  ptzUrls: string[];
  profileToken: string;
  alternativeTokens?: string[];
  credentials?: { username: string; password: string };
  expiresAt: number;
};

const ptzSessionCache = new Map<string, PtzSession>();
const PRESETS_STORE_PATH = path.resolve(process.cwd(), "data", "ptz-presets.json");

type StoredPresetsMap = Record<string, PtzPresetItem[]>;

async function readStoredPresets(): Promise<StoredPresetsMap> {
  try {
    const raw = await fs.readFile(PRESETS_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed as StoredPresetsMap;
  } catch {}
  return {};
}

async function writeStoredPresets(store: StoredPresetsMap): Promise<void> {
  const dir = path.dirname(PRESETS_STORE_PATH);
  const tmp = `${PRESETS_STORE_PATH}.${process.pid}.tmp`;
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(store, null, 2));
    await fs.rename(tmp, PRESETS_STORE_PATH);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function parsePresetsXml(xml: string): PtzPresetItem[] {
  const presets: PtzPresetItem[] = [];
  const regex = /<(?:[\w-]+:)?Preset\b[^>]*\btoken=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:[\w-]+:)?Preset>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const token = decodeXmlEntities(match[1].trim());
    if (!token) continue;
    const inner = match[2] || "";
    const nameMatch = inner.match(/<(?:[\w-]+:)?Name\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?Name>/i);
    const rawName = nameMatch ? decodeXmlEntities(nameMatch[1].trim()) : "";
    // Skip unconfigured dummy slots (some Xiongmai firmwares return 255 empty "Preset" tokens)
    if (!rawName && presets.length >= 12) continue;
    presets.push({
      token,
      name: rawName || `Position ${token}`,
    });
  }
  return presets.slice(0, 16);
}

function clampSpeed(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(-1, Math.min(1, num));
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function isSafeCameraHttpUrl(rawUrl: string, cameraIp: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.hostname !== cameraIp) return false;
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    if (port === 9997 || port === 3000) return false;
    return true;
  } catch {
    return false;
  }
}

function extractPortFromUrl(raw: string): number | undefined {
  try {
    const u = new URL(raw);
    if (u.port) {
      const p = Number(u.port);
      if (p > 0 && p <= 65535 && p !== 9997 && p !== 3000) return p;
    }
  } catch {}
  return undefined;
}

function normalizeServiceUrl(rawUrl: string, ip: string, defaultPort: number): string | undefined {
  try {
    const u = new URL(rawUrl);
    u.hostname = ip;
    if (!u.port && defaultPort !== 80) {
      u.port = String(defaultPort);
    }
    return u.toString();
  } catch {
    return undefined;
  }
}

async function resolvePtzSession(camera: {
  id: string;
  ip: string;
  username: string | null;
  password: string | null;
  snapshotUris: string;
  streamUris?: string;
  manufacturer?: string | null;
  model?: string | null;
}): Promise<PtzSession> {
  const cached = ptzSessionCache.get(camera.id);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  const plainPassword = decryptSecret(camera.password);
  const credentials =
    camera.username || plainPassword
      ? { username: camera.username ?? "admin", password: plainPassword }
      : { username: "admin", password: "" };

  const preferredPorts: number[] = [];
  try {
    const snaps = JSON.parse(camera.snapshotUris || "[]");
    if (Array.isArray(snaps)) {
      for (const s of snaps) {
        if (typeof s === "string") {
          const p = extractPortFromUrl(s);
          if (p && !preferredPorts.includes(p)) preferredPorts.push(p);
        }
      }
    }
  } catch {}

  try {
    const streams = JSON.parse(camera.streamUris || "[]");
    if (Array.isArray(streams)) {
      for (const s of streams) {
        if (typeof s === "string") {
          const p = extractPortFromUrl(s);
          if (p && p !== 554 && !preferredPorts.includes(p)) preferredPorts.push(p);
        }
      }
    }
  } catch {}

  const mfg = `${camera.manufacturer ?? ""} ${camera.model ?? ""}`.toLowerCase();
  const vendorPorts: number[] = [];
  if (mfg.includes("hikvision") || mfg.includes("ezviz") || mfg.includes("safire") || mfg.includes("reolink")) {
    vendorPorts.push(8000, 80);
  } else if (mfg.includes("tapo") || mfg.includes("tp-link")) {
    vendorPorts.push(2020, 80);
  } else if (mfg.includes("xiongmai") || mfg.includes("xm") || mfg.includes("besder")) {
    vendorPorts.push(8899, 80);
  } else if (mfg.includes("dahua") || mfg.includes("amcrest") || mfg.includes("imou")) {
    vendorPorts.push(80, 8080);
  }

  const candidatePorts = Array.from(
    new Set([...preferredPorts, ...vendorPorts, 80, 8899, 8000, 2020, 8080, 5000])
  );

  let detectedWorkingPort: number | undefined;
  let resolvedPtzUrl: string | undefined;
  let resolvedMediaUrl: string | undefined;
  const ptzUrls: string[] = [];
  let foundTokens: string[] = [];

  for (const port of candidatePorts.slice(0, 6)) {
    const hostPort = port === 80 ? camera.ip : `${camera.ip}:${port}`;
    const deviceUrl = `http://${hostPort}/onvif/device_service`;

    try {
      const caps = await onvifSoapCall({
        url: deviceUrl,
        action: "http://www.onvif.org/ver10/device/wsdl/GetCapabilities",
        timeoutMs: 1200,
        credentials,
        body: `<tds:GetCapabilities xmlns:tds="http://www.onvif.org/ver10/device/wsdl"><tds:Category>All</tds:Category></tds:GetCapabilities>`,
      });

      if (caps.ok && caps.text) {
        detectedWorkingPort = port;
        const ptzRaw = extractCapabilityXAddr(caps.text, "PTZ");
        const mediaRaw =
          extractCapabilityXAddr(caps.text, "Media") ||
          extractCapabilityXAddr(caps.text, "Media2");

        if (ptzRaw) {
          const norm = normalizeServiceUrl(ptzRaw, camera.ip, port);
          if (norm && isSafeCameraHttpUrl(norm, camera.ip)) {
            resolvedPtzUrl = norm;
          }
        }
        if (mediaRaw) {
          resolvedMediaUrl = normalizeServiceUrl(mediaRaw, camera.ip, port);
        }
        break;
      }
    } catch {}
  }

  const workingPort = detectedWorkingPort ?? candidatePorts[0] ?? 80;
  const hostPort = workingPort === 80 ? camera.ip : `${camera.ip}:${workingPort}`;
  const profileProbeUrl = resolvedMediaUrl || `http://${hostPort}/onvif/device_service`;

  try {
    const profRes = await onvifSoapCall({
      url: profileProbeUrl,
      action: "http://www.onvif.org/ver10/media/wsdl/GetProfiles",
      timeoutMs: 1200,
      credentials,
      body: `<trt:GetProfiles xmlns:trt="http://www.onvif.org/ver10/media/wsdl" />`,
    });
    if (profRes.ok && profRes.text) {
      const parsed = extractProfiles(profRes.text);
      foundTokens = parsed.map((p) => p.token).filter(Boolean) as string[];
    }
  } catch {}

  if (resolvedPtzUrl) {
    ptzUrls.push(resolvedPtzUrl);
  }
  ptzUrls.push(`http://${hostPort}/onvif/ptz_service`);
  ptzUrls.push(`http://${hostPort}/onvif/PTZ`);
  ptzUrls.push(`http://${hostPort}/onvif/device_service`);

  for (const port of candidatePorts.filter((p) => p !== workingPort).slice(0, 3)) {
    const hp = port === 80 ? camera.ip : `${camera.ip}:${port}`;
    ptzUrls.push(`http://${hp}/onvif/ptz_service`);
    ptzUrls.push(`http://${hp}/onvif/PTZ`);
  }

  const uniqueUrls = Array.from(new Set(ptzUrls)).filter((u) => isSafeCameraHttpUrl(u, camera.ip));
  const primaryToken = foundTokens[0] || "Profile_1";
  const alternativeTokens = Array.from(
    new Set([...foundTokens.slice(1), "profile_1", "000", "01", "token1"])
  ).filter((t) => t !== primaryToken);

  const session: PtzSession = {
    ptzUrls: uniqueUrls,
    profileToken: primaryToken,
    alternativeTokens,
    credentials,
    expiresAt: Date.now() + 15 * 60_000,
  };

  ptzSessionCache.set(camera.id, session);
  return session;
}

async function runPtzSoap(
  cameraId: string,
  session: PtzSession,
  buildCall: (profileTokenXml: string) => { action: string; body: string }
): Promise<{ ok: boolean; text: string; status: number }> {
  let lastStatus = 0;
  const tokensToTry = [session.profileToken, ...(session.alternativeTokens ?? [])];

  for (const token of tokensToTry.slice(0, 3)) {
    const { action, body } = buildCall(escapeXml(token));
    for (const url of session.ptzUrls.slice(0, 4)) {
      try {
        const res = await onvifSoapCall({
          url,
          action,
          timeoutMs: 2000,
          credentials: session.credentials,
          body,
        });
        lastStatus = res.status;
        if (res.ok) {
          session.ptzUrls = [url, ...session.ptzUrls.filter((u) => u !== url)];
          session.profileToken = token;
          ptzSessionCache.set(cameraId, session);
          return { ok: true, text: res.text || "", status: res.status };
        }
      } catch {}
    }
  }
  return { ok: false, text: "", status: lastStatus };
}

function mergePresets(localPresets: PtzPresetItem[], remotePresets: PtzPresetItem[]): PtzPresetItem[] {
  const byToken = new Map<string, PtzPresetItem>();
  for (const item of localPresets) {
    byToken.set(item.token, { ...item });
  }
  // Only auto-populate remote presets that were explicitly saved locally OR have meaningful custom names
  for (const remote of remotePresets) {
    if (byToken.has(remote.token)) continue;
    const isGenericSlot = /^(?:preset\s*\d+|\d+|pos(?:ition)?\s*\d+)$/i.test(remote.name.trim());
    if (!isGenericSlot && byToken.size < 12) {
      byToken.set(remote.token, remote);
    }
  }
  return Array.from(byToken.values());
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const cameraId = searchParams.get("cameraId")?.trim();
    if (!cameraId) {
      return NextResponse.json({ error: "Kamera-ID fehlt." }, { status: 400 });
    }

    const camera = await prisma.camera.findUnique({ where: { id: cameraId } });
    if (!camera) {
      return NextResponse.json({ error: "Kamera nicht gefunden." }, { status: 404 });
    }

    const store = await readStoredPresets();
    const localPresets = store[camera.id] || [];

    const allowPublic = (process.env.ALLOW_PUBLIC_SCAN ?? "false") === "true";
    if (!allowPublic && !isPrivateIpv4(camera.ip)) {
      return NextResponse.json({ ok: true, presets: localPresets });
    }

    let remotePresets: PtzPresetItem[] = [];
    try {
      const session = await resolvePtzSession(camera);
      const res = await runPtzSoap(camera.id, session, (tokenXml) => ({
        action: "http://www.onvif.org/ver20/ptz/wsdl/GetPresets",
        body: `<tptz:GetPresets xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl">
  <tptz:ProfileToken>${tokenXml}</tptz:ProfileToken>
</tptz:GetPresets>`,
      }));
      if (res.ok && res.text) {
        remotePresets = parsePresetsXml(res.text);
      }
    } catch {}

    return NextResponse.json({
      ok: true,
      presets: mergePresets(localPresets, remotePresets),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Presets konnten nicht geladen werden." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      cameraId?: string;
      action?: "move" | "stop" | "goto_preset" | "set_preset" | "remove_preset";
      x?: number;
      y?: number;
      zoom?: number;
      presetToken?: string;
      presetName?: string;
    };

    const cameraId = body.cameraId?.trim();
    if (!cameraId) {
      return NextResponse.json({ error: "Kamera-ID fehlt." }, { status: 400 });
    }

    const camera = await prisma.camera.findUnique({ where: { id: cameraId } });
    if (!camera) {
      return NextResponse.json({ error: "Kamera nicht gefunden." }, { status: 404 });
    }

    const allowPublic = (process.env.ALLOW_PUBLIC_SCAN ?? "false") === "true";
    if (!allowPublic && !isPrivateIpv4(camera.ip)) {
      return NextResponse.json(
        { error: "PTZ ist nur für lokale Netzwerk-Kameras erlaubt." },
        { status: 400 }
      );
    }

    const session = await resolvePtzSession(camera);

    // 1. Goto Preset
    if (body.action === "goto_preset") {
      const presetToken = body.presetToken?.trim();
      if (!presetToken) {
        return NextResponse.json({ error: "Preset-Token fehlt." }, { status: 400 });
      }
      const res = await runPtzSoap(camera.id, session, (tokenXml) => ({
        action: "http://www.onvif.org/ver20/ptz/wsdl/GotoPreset",
        body: `<tptz:GotoPreset xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl">
  <tptz:ProfileToken>${tokenXml}</tptz:ProfileToken>
  <tptz:PresetToken>${escapeXml(presetToken)}</tptz:PresetToken>
</tptz:GotoPreset>`,
      }));
      if (!res.ok) {
        return NextResponse.json(
          { error: `Position konnte nicht angefahren werden (HTTP ${res.status || "Timeout"}).` },
          { status: 502 }
        );
      }
      return NextResponse.json({ ok: true, action: "goto_preset", presetToken });
    }

    // 2. Save / Set Current Position as Preset
    if (body.action === "set_preset") {
      const rawName = (body.presetName || "").trim().slice(0, 32);
      if (!rawName) {
        return NextResponse.json({ error: "Bitte einen Namen für die Position eingeben." }, { status: 400 });
      }
      const store = await readStoredPresets();
      const existingList = store[camera.id] || [];
      const sameName = existingList.find((p) => p.name.toLowerCase() === rawName.toLowerCase());
      const requestedToken = body.presetToken?.trim() || sameName?.token;
      // Pick next unused numeric token (1..16) as fallback for cameras requiring explicit PresetToken
      const usedTokens = new Set(existingList.map((p) => p.token));
      let fallbackNumericToken = "1";
      for (let i = 1; i <= 16; i += 1) {
        if (!usedTokens.has(String(i))) {
          fallbackNumericToken = String(i);
          break;
        }
      }

      const asciiSafeName = rawName.replace(/[^\w\s-]/g, "").trim() || `Preset_${fallbackNumericToken}`;

      let res = await runPtzSoap(camera.id, session, (tokenXml) => ({
        action: "http://www.onvif.org/ver20/ptz/wsdl/SetPreset",
        body: `<tptz:SetPreset xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl">
  <tptz:ProfileToken>${tokenXml}</tptz:ProfileToken>
  <tptz:PresetName>${escapeXml(asciiSafeName)}</tptz:PresetName>${
    requestedToken ? `\n  <tptz:PresetToken>${escapeXml(requestedToken)}</tptz:PresetToken>` : ""
  }
</tptz:SetPreset>`,
      }));

      // Fallback for Xiongmai/Tapo cameras that require an explicit numeric PresetToken on SetPreset
      if (!res.ok && !requestedToken) {
        res = await runPtzSoap(camera.id, session, (tokenXml) => ({
          action: "http://www.onvif.org/ver20/ptz/wsdl/SetPreset",
          body: `<tptz:SetPreset xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl">
  <tptz:ProfileToken>${tokenXml}</tptz:ProfileToken>
  <tptz:PresetName>${escapeXml(asciiSafeName)}</tptz:PresetName>
  <tptz:PresetToken>${escapeXml(fallbackNumericToken)}</tptz:PresetToken>
</tptz:SetPreset>`,
        }));
      }

      if (!res.ok) {
        return NextResponse.json(
          { error: `Position konnte auf der Kamera nicht gespeichert werden (HTTP ${res.status || "Timeout"}).` },
          { status: 502 }
        );
      }

      const tokenMatch = res.text.match(/<(?:[\w-]+:)?PresetToken\b[^>]*>([^<]+)<\/(?:[\w-]+:)?PresetToken>/i);
      const assignedToken = decodeXmlEntities(
        (tokenMatch?.[1] || requestedToken || fallbackNumericToken).trim()
      );

      const updatedList = [
        ...existingList.filter((p) => p.token !== assignedToken),
        { token: assignedToken, name: rawName },
      ];
      store[camera.id] = updatedList;
      await writeStoredPresets(store);

      return NextResponse.json({
        ok: true,
        action: "set_preset",
        preset: { token: assignedToken, name: rawName },
        presets: updatedList,
      });
    }

    // 3. Remove Preset
    if (body.action === "remove_preset") {
      const presetToken = body.presetToken?.trim();
      if (!presetToken) {
        return NextResponse.json({ error: "Preset-Token fehlt." }, { status: 400 });
      }

      await runPtzSoap(camera.id, session, (tokenXml) => ({
        action: "http://www.onvif.org/ver20/ptz/wsdl/RemovePreset",
        body: `<tptz:RemovePreset xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl">
  <tptz:ProfileToken>${tokenXml}</tptz:ProfileToken>
  <tptz:PresetToken>${escapeXml(presetToken)}</tptz:PresetToken>
</tptz:RemovePreset>`,
      })).catch(() => undefined);

      const store = await readStoredPresets();
      const updatedList = (store[camera.id] || []).filter((p) => p.token !== presetToken);
      store[camera.id] = updatedList;
      await writeStoredPresets(store);

      return NextResponse.json({
        ok: true,
        action: "remove_preset",
        presets: updatedList,
      });
    }

    // 4. ContinuousMove / Stop
    const actionType = body.action === "stop" ? "stop" : "move";
    const x = clampSpeed(body.x);
    const y = clampSpeed(body.y);
    const zoom = clampSpeed(body.zoom);

    const res = await runPtzSoap(camera.id, session, (tokenXml) => {
      if (actionType === "stop") {
        return {
          action: "http://www.onvif.org/ver20/ptz/wsdl/Stop",
          body: `<tptz:Stop xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl">
  <tptz:ProfileToken>${tokenXml}</tptz:ProfileToken>
  <tptz:PanTilt>true</tptz:PanTilt>
  <tptz:Zoom>true</tptz:Zoom>
</tptz:Stop>`,
        };
      }
      const panTiltXml =
        x !== 0 || y !== 0
          ? `<tt:PanTilt x="${x.toFixed(2)}" y="${y.toFixed(2)}" xmlns:tt="http://www.onvif.org/ver10/schema" />`
          : "";
      const zoomXml =
        zoom !== 0
          ? `<tt:Zoom x="${zoom.toFixed(2)}" xmlns:tt="http://www.onvif.org/ver10/schema" />`
          : "";
      return {
        action: "http://www.onvif.org/ver20/ptz/wsdl/ContinuousMove",
        body: `<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl">
  <tptz:ProfileToken>${tokenXml}</tptz:ProfileToken>
  <tptz:Velocity>
    ${panTiltXml}
    ${zoomXml}
  </tptz:Velocity>
</tptz:ContinuousMove>`,
      };
    });

    if (res.ok) {
      return NextResponse.json({ ok: true, action: actionType });
    }

    ptzSessionCache.delete(camera.id);

    return NextResponse.json(
      {
        error: `PTZ-Befehl wurde von der Kamera nicht unterstützt (HTTP ${
          res.status || "Timeout"
        }).`,
      },
      { status: 502 }
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "PTZ-Steuerung fehlgeschlagen." },
      { status: 500 }
    );
  }
}
