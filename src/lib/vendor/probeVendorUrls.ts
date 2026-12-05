import type { ScanResult, VendorUrlResult } from "@/lib/types";
import { fetchWithDigestAuth } from "@/lib/http/digestFetch";
import { probeRtsp } from "@/lib/rtsp/probeRtsp";
import { VENDOR_CAMERA_PROFILES, orderedProfiles } from "@/lib/vendor/cameraProfiles";

export async function probeVendorUrls(args: {
  result: ScanResult;
  timeoutMs: number;
  credentials?: { username: string; password: string };
  credentialsList?: Array<{ username: string; password: string }>;
  signal?: AbortSignal;
}): Promise<VendorUrlResult | undefined> {
  const manufacturer = args.result.onvif?.deviceInformation?.manufacturer ?? args.result.manufacturer;
  const model = args.result.onvif?.deviceInformation?.model ?? args.result.model;
  const hasVendorHint = Boolean(manufacturer || model);
  const profiles = chooseProfiles(args.result, manufacturer, model, hasVendorHint);
  const httpBases = buildHttpBases(args.result);
  const httpBase = httpBases[0];
  const rtspPort = args.result.rtsp?.port ?? 554;
  const log: string[] = [];
  const rtspUris: string[] = [];
  const httpStreamUris: string[] = [];
  const snapshotUris: string[] = [];
  let deviceInformation: VendorUrlResult["deviceInformation"];
  const deadlineAt = Date.now() + clampInt(process.env.VENDOR_PROBE_CAMERA_BUDGET_MS ?? "3800", 900, 8000);
  let matchedProfile = "Vendor-Katalog";

  const credCandidates: Array<{ username: string; password: string } | undefined> = [];
  if (args.credentials?.username || args.credentials?.password) {
    credCandidates.push(args.credentials);
  }
  if (args.credentialsList?.length) {
    for (const c of args.credentialsList) {
      if (!credCandidates.some((x) => x?.username === c.username && x?.password === c.password)) {
        credCandidates.push(c);
      }
    }
  }
  if (credCandidates.length === 0) {
    credCandidates.push(undefined);
  }
  let workingCred: { username: string; password: string } | undefined = credCandidates[0];

  for (const profile of profiles) {
    if (args.signal?.aborted) throw new Error("Scan abgebrochen.");
    if (Date.now() >= deadlineAt) {
      log.push("Vendor probe: Zeitbudget erreicht.");
      break;
    }
    log.push(`Vendor profile: ${profile.label}`);
    let profileHit = false;

    if (profile.id === "hikvision") {
      for (const cred of credCandidates) {
        const isapiInfo = await probeHikvisionDeviceInfo({
          httpBase,
          timeoutMs: args.timeoutMs,
          credentials: cred,
          signal: args.signal,
          log
        });
        if (isapiInfo.exists) {
          profileHit = true;
          matchedProfile = profile.label;
          if (cred) workingCred = cred;
          deviceInformation = {
            manufacturer: "Hikvision",
            model: isapiInfo.model,
            hostname: isapiInfo.hostname
          };
          break;
        }
      }
      if (!profileHit) {
        log.push("Hikvision: DeviceInfo nicht erkannt, bekannte ISAPI Stream/Snapshot-Pfade werden trotzdem geprüft.");
      }
    }

    if (profile.id === "dlink") {
      for (const cred of credCandidates) {
        const dlinkInfo = await probeDlinkCommonInfo({
          httpBase,
          timeoutMs: args.timeoutMs,
          credentials: cred,
          signal: args.signal,
          log
        });
        if (dlinkInfo.exists) {
          profileHit = true;
          matchedProfile = profile.label;
          if (cred) workingCred = cred;
          deviceInformation = {
            manufacturer: "D-Link",
            model: dlinkInfo.model,
            hostname: dlinkInfo.hostname
          };
          break;
        }
      }
    }

    for (const candidate of profile.snapshot.slice(0, 2)) {
      if (snapshotUris.length >= 1 || Date.now() >= deadlineAt) break;
      for (const base of httpBases) {
        if (snapshotUris.length >= 1 || Date.now() >= deadlineAt) break;
        const url = `${base}${candidate.path}`;
        log.push(`Snapshot probe: ${candidate.label} ${url}`);
        for (const cred of credCandidates) {
          const finalUrl = withVendorQueryCredentials(url, cred);
          const probe = await probeHttpUrl({
            url: finalUrl,
            purpose: "snapshot",
            timeoutMs: args.timeoutMs,
            credentials: cred,
            signal: args.signal,
            log
          });
          const isMatched =
            probe.ok ||
            (profile.id !== "generic" && probe.exists && (hasVendorHint || probe.vendorVerified));
          if (isMatched) {
            snapshotUris.push(finalUrl);
            profileHit = true;
            if (probe.ok && cred) workingCred = cred;
            log.push(`${probe.ok ? "Snapshot OK" : "Snapshot-Endpunkt erkannt (Login nötig)"}: ${url}`);
            break;
          }
        }
      }
    }

    for (const candidate of profile.httpStream.slice(0, 1)) {
      if (httpStreamUris.length >= 1 || Date.now() >= deadlineAt) break;
      for (const base of httpBases) {
        if (httpStreamUris.length >= 1 || Date.now() >= deadlineAt) break;
        const url = `${base}${candidate.path}`;
        log.push(`HTTP stream probe: ${candidate.label} ${url}`);
        for (const cred of credCandidates) {
          const finalUrl = withVendorQueryCredentials(url, cred);
          const probe = await probeHttpUrl({
            url: finalUrl,
            purpose: "stream",
            timeoutMs: args.timeoutMs,
            credentials: cred,
            signal: args.signal,
            log
          });
          const isMatchedStream =
            probe.ok ||
            (profile.id !== "generic" && probe.exists && (hasVendorHint || probe.vendorVerified));
          if (isMatchedStream) {
            httpStreamUris.push(finalUrl);
            profileHit = true;
            if (probe.ok && cred) workingCred = cred;
            log.push(`${probe.ok ? "HTTP stream OK" : "HTTP-Stream-Endpunkt erkannt (Login nötig)"}: ${url}`);
            break;
          }
        }
      }
    }

    const hasRtspOrOnvifPort = Boolean(
      args.result.rtsp?.port ||
        args.result.openTcpPorts?.some((p) => [554, 8554, 10554, 8555, 8899, 19443].includes(p))
    );
    const shouldProbeRtsp = profileHit || hasVendorHint || args.result.rtsp?.ok || hasRtspOrOnvifPort;
    for (const candidate of shouldProbeRtsp ? profile.rtsp.slice(0, 2) : []) {
      if (rtspUris.length >= 2 || Date.now() >= deadlineAt) break;
      const url = `rtsp://${args.result.ip}:${rtspPort}${candidate.path}`;
      log.push(`RTSP probe: ${candidate.label} ${url}`);
      const rtsp = await probeRtsp({
        ip: args.result.ip,
        port: rtspPort,
        uri: url,
        timeoutMs: args.timeoutMs,
        credentials: workingCred ?? args.credentials,
        credentialsList: args.credentialsList,
        signal: args.signal
      });
      log.push(...(rtsp.log ?? []).slice(0, 8));
      const rtspAuthDetected =
        !rtsp.ok &&
        rtsp.statusLine?.startsWith("RTSP/") &&
        (rtsp.statusLine.includes(" 401 ") || rtsp.statusLine.includes(" 403 ")) &&
        !rtsp.statusLine.toLowerCase().includes("airtunes") &&
        profile.id !== "generic";
      if (rtsp.ok || rtspAuthDetected) {
        rtspUris.push(rtsp.uriTried ?? url);
        profileHit = true;
        if (rtsp.ok && rtsp.credentials) workingCred = rtsp.credentials;
        log.push(`${rtsp.ok ? "RTSP OK" : "RTSP Stream erkannt (Zugangsdaten nötig)"}: ${rtsp.uriTried ?? url}`);
        if (rtspAuthDetected) break;
      }
    }

    if (profileHit && !rtspUris.length && profile.rtsp.length) {
      rtspUris.push(...profile.rtsp.slice(0, 2).map((candidate) => `rtsp://${args.result.ip}:${rtspPort}${candidate.path}`));
      log.push(`RTSP: Standardpfade für ${profile.label} anhand erkannter HTTP/ISAPI-Endpunkte übernommen.`);
    }

    if (profileHit) {
      matchedProfile = profile.label;
      deviceInformation ??= { manufacturer: vendorManufacturer(profile.label) };
      if (snapshotUris.length && (rtspUris.length || httpStreamUris.length)) break;
    }
  }

  if (!snapshotUris.length && !rtspUris.length && !httpStreamUris.length) {
    log.push("Vendor probe: keine passende URL gefunden.");
    return { profile: matchedProfile, log: limitLog(log) };
  }

  return {
    profile: matchedProfile,
    deviceInformation,
    rtspUris: rtspUris.length ? unique(rtspUris) : undefined,
    httpStreamUris: httpStreamUris.length ? unique(httpStreamUris) : undefined,
    snapshotUris: snapshotUris.length ? unique(snapshotUris) : undefined,
    credentials: workingCred,
    log: limitLog(log)
  };
}

function chooseProfiles(
  result: ScanResult,
  manufacturer?: string,
  model?: string,
  hasVendorHint?: boolean
) {
  const ordered = orderedProfiles(manufacturer, model);
  if (hasVendorHint) return ordered.slice(0, 2);

  const xaddrText = [
    result.onvif?.deviceServiceUrl,
    ...(result.onvif?.xaddrs ?? [])
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (xaddrText.includes(":8899/") || result.openTcpPorts?.includes(8899)) {
    return byIds(["xiongmai", "hisilicon", "wansview", "hikvision", "dahua", "reolink", "tapo", "generic"]);
  }

  if (xaddrText.includes(":2020/") || result.openTcpPorts?.includes(2020)) {
    return byIds(["tapo", "sonoff", "wansview", "hikvision", "reolink", "generic"]);
  }

  if (xaddrText.includes(":19443/") || result.openTcpPorts?.includes(19443)) {
    return byIds(["sonoff", "tapo", "xiongmai", "hisilicon", "generic"]);
  }

  // Pure HTTP camera (e.g. legacy D-Link DCS-930L/932L/5020L with port 80/8080 open and no RTSP/ONVIF port)
  const hasRtspPort = Boolean(
    result.rtsp?.port || result.openTcpPorts?.some((p) => [554, 8554, 10554, 8555].includes(p))
  );
  if (!hasRtspPort) {
    return byIds(["dlink", "foscam", "axis", "hisilicon", "wansview", "dahua", "hikvision", "reolink", "generic"]);
  }

  if (xaddrText.includes(":8000/")) {
    return byIds(["reolink", "hikvision", "dahua", "axis", "uniview", "geutebrueck", "generic"]);
  }

  return byIds(["hikvision", "reolink", "dahua", "dlink", "sonoff", "xiongmai", "hisilicon", "tapo", "wansview", "axis", "uniview", "geutebrueck", "foscam", "generic"]);
}

function byIds(ids: string[]) {
  return ids
    .map((id) => VENDOR_CAMERA_PROFILES.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
}

function withVendorQueryCredentials(
  url: string,
  credentials?: { username: string; password: string }
): string {
  if (!credentials?.username) return url;
  if (!url.includes("/cgi-bin/api.cgi") && !url.includes("/flv?") && !url.includes("/webcapture.jpg")) return url;
  try {
    const u = new URL(url);
    if (!u.searchParams.has("user")) u.searchParams.set("user", credentials.username);
    if (!u.searchParams.has("password")) u.searchParams.set("password", credentials.password);
    return u.toString();
  } catch {
    return url;
  }
}

async function probeHttpUrl(args: {
  url: string;
  purpose: "snapshot" | "stream";
  timeoutMs: number;
  credentials?: { username: string; password: string };
  signal?: AbortSignal;
  log: string[];
}): Promise<{ ok: boolean; exists: boolean; vendorVerified?: boolean; status?: number }> {
  let res: Response;
  try {
    res = await fetchWithDigestAuth({
      url: args.url,
      method: "GET",
      timeoutMs: Math.min(Math.max(args.timeoutMs, 500), 800),
      credentials: args.credentials,
      signal: args.signal,
      fastMode: false,
      debugLog: args.log,
      headers: {
        accept: args.purpose === "snapshot" ? "image/*,*/*;q=0.8" : "multipart/x-mixed-replace,image/*,*/*;q=0.8",
        "user-agent": "ONVIFscanner/0.1"
      }
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    args.log.push(`HTTP failed: ${args.url} (${message})`);
    return { ok: false, exists: false };
  }

  args.log.push(`HTTP ${res.status}: ${args.url}`);
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  const server = (res.headers.get("server") ?? "").toLowerCase();
  const www = (res.headers.get("www-authenticate") ?? "").toLowerCase();

  // Signature check: does the HTTP response show evidence of being an IP camera daemon?
  const vendorVerified =
    server.includes("webs") ||
    server.includes("alphapd") ||
    server.includes("boa") ||
    server.includes("goahead") ||
    server.includes("d-link") ||
    server.includes("dcs-") ||
    server.includes("hikvision") ||
    server.includes("dh_web") ||
    server.includes("dahua") ||
    server.includes("reolink") ||
    server.includes("axis") ||
    server.includes("foscam") ||
    server.includes("ipc") ||
    server.includes("uc-httpd") ||
    www.includes("ip camera") ||
    www.includes("dcs-") ||
    www.includes("d-link") ||
    www.includes("netcam") ||
    www.includes("network camera") ||
    www.includes("isapi") ||
    www.includes("dahua") ||
    www.includes("axis");

  try {
    await res.body?.cancel();
  } catch {
    // ignore
  }

  const isImage = contentType.startsWith("image/") || contentType.includes("jpeg");
  const isStream =
    contentType.startsWith("image/") ||
    contentType.includes("multipart") ||
    contentType.includes("mjpeg") ||
    contentType.includes("octet-stream");

  const mediaOk = args.purpose === "snapshot" ? isImage : isStream;
  if (res.ok && mediaOk) {
    return { ok: true, exists: true, vendorVerified: true, status: res.status };
  }

  const exists = res.status === 401 || res.status === 403;
  return { ok: false, exists, vendorVerified, status: res.status };
}

function vendorManufacturer(label: string): string {
  return label.split("/")[0]?.trim() || label;
}

async function probeDlinkCommonInfo(args: {
  httpBase: string;
  timeoutMs: number;
  credentials?: { username: string; password: string };
  signal?: AbortSignal;
  log: string[];
}): Promise<{ exists: boolean; model?: string; hostname?: string }> {
  const url = `${args.httpBase}/common/info.cgi`;
  args.log.push(`D-Link info probe: ${url}`);
  try {
    const res = await fetchWithDigestAuth({
      url,
      method: "GET",
      timeoutMs: Math.min(Math.max(args.timeoutMs, 600), 1200),
      credentials: args.credentials,
      signal: args.signal,
      fastMode: false,
      headers: {
        accept: "text/plain,*/*;q=0.8",
        "user-agent": "ONVIFscanner/0.1"
      }
    });
    args.log.push(`D-Link info HTTP ${res.status}: ${url}`);
    const www = (res.headers.get("www-authenticate") ?? "").toLowerCase();
    const server = (res.headers.get("server") ?? "").toLowerCase();
    const realmMatch = /realm="([^"]+)"/i.exec(res.headers.get("www-authenticate") ?? "");
    const realm = realmMatch?.[1]?.trim();

    if (res.ok) {
      const text = await res.text();
      if (text.includes("model=") || text.includes("brand=D-Link") || text.includes("DCS-")) {
        const model = /^model=(.+)$/m.exec(text)?.[1]?.trim();
        const name = /^name=(.+)$/m.exec(text)?.[1]?.trim();
        return { exists: true, model, hostname: name };
      }
    }

    if ((res.status === 401 || res.status === 403) && (www.includes("dcs-") || www.includes("d-link") || server.includes("alphapd"))) {
      return {
        exists: true,
        model: realm && realm.toUpperCase().startsWith("DCS-") ? realm : undefined
      };
    }
    return { exists: false };
  } catch {
    return { exists: false };
  }
}

async function probeHikvisionDeviceInfo(args: {
  httpBase: string;
  timeoutMs: number;
  credentials?: { username: string; password: string };
  signal?: AbortSignal;
  log: string[];
}): Promise<{ exists: boolean; model?: string; hostname?: string }> {
  const url = `${args.httpBase}/ISAPI/System/deviceInfo`;
  args.log.push(`DeviceInfo probe: ${url}`);
  try {
    const res = await fetchWithDigestAuth({
      url,
      method: "GET",
      timeoutMs: Math.min(Math.max(args.timeoutMs, 700), 1400),
      credentials: args.credentials,
      signal: args.signal,
      fastMode: false,
      headers: {
        accept: "application/xml,text/xml,*/*;q=0.8",
        "user-agent": "ONVIFscanner/0.1"
      }
    });
    args.log.push(`DeviceInfo HTTP ${res.status}: ${url}`);
    const server = (res.headers.get("server") ?? "").toLowerCase();
    const www = (res.headers.get("www-authenticate") ?? "").toLowerCase();
    const isHikSignature =
      server.includes("webs") ||
      server.includes("hikvision") ||
      server.includes("app-webs") ||
      www.includes("ip camera") ||
      www.includes("hikvision") ||
      www.includes("isapi");

    if (res.ok) {
      const text = await res.text();
      const hasXml =
        text.includes("<DeviceInfo") ||
        text.includes("<model") ||
        text.includes("<deviceModel") ||
        text.includes("<serialNumber");
      if (hasXml) {
        return {
          exists: true,
          model: extractXmlText(text, "model") ?? extractXmlText(text, "deviceModel"),
          hostname: extractXmlText(text, "deviceName") ?? extractXmlText(text, "hostName")
        };
      }
      return { exists: isHikSignature };
    }

    if (res.status === 401 || res.status === 403) {
      if (isHikSignature) {
        return { exists: true };
      }
      try {
        const text = await res.text();
        if (text.includes("ResponseStatus") || text.includes("subStatusCode")) {
          return { exists: true };
        }
      } catch {
        // ignore
      }
    }
    return { exists: false };
  } catch (e) {
    args.log.push(`DeviceInfo failed: ${e instanceof Error ? e.message : String(e)}`);
    return { exists: false };
  }
}

function extractXmlText(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<(?:[A-Za-z0-9_]+:)?${tag}[^>]*>([^<]+)</(?:[A-Za-z0-9_]+:)?${tag}>`, "i");
  const value = re.exec(xml)?.[1]?.trim();
  return value || undefined;
}

function buildHttpBases(result: ScanResult): string[] {
  const bases: string[] = [];
  const addBase = (b: string) => {
    if (!bases.includes(b)) bases.push(b);
  };

  // Prefer actual HTTP web ports (80, 8080, 8081, 443) over dedicated ONVIF SOAP ports (8899, 2020, 8000)
  // because cameras like Xiongmai/Tapo run SOAP on 8899/2020 while snapshots live on port 80.
  const openPorts = result.openTcpPorts ?? [];
  for (const p of [80, 8080, 8081]) {
    if (openPorts.includes(p)) {
      addBase(p === 80 ? `http://${result.ip}` : `http://${result.ip}:${p}`);
    }
  }

  const xaddr = result.onvif?.deviceServiceUrl ?? result.onvif?.xaddrs?.[0];
  if (xaddr) {
    try {
      const u = new URL(xaddr);
      const xPort = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
      // If ONVIF is on a dedicated SOAP-only port (8899/2020), always ensure port 80 is tried first for HTTP snapshots
      if (xPort === 8899 || xPort === 2020) {
        addBase(`http://${result.ip}`);
      }
      addBase(xPort === 80 && u.protocol === "http:" ? `http://${result.ip}` : `${u.protocol}//${u.host}`);
    } catch {
      // fallback below
    }
  }

  if (openPorts.includes(8000)) addBase(`http://${result.ip}:8000`);
  if (openPorts.includes(443)) addBase(`https://${result.ip}`);
  if (bases.length === 0) addBase(`http://${result.ip}`);

  return bases.slice(0, 2);
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}

function limitLog(lines: string[]): string[] {
  const max = 100;
  if (lines.length <= max) return lines;
  return [...lines.slice(0, 35), `... (${lines.length - 70} more) ...`, ...lines.slice(-34)];
}

function clampInt(value: unknown, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return min;
  const i = Math.trunc(n);
  return Math.min(max, Math.max(min, i));
}
