import dgram from "node:dgram";
import crypto from "node:crypto";
import os from "node:os";
import type { ScanResult } from "@/lib/types";
import { mapLimit } from "@/lib/util/mapLimit";
import { probeOnvifFromXaddr } from "@/lib/onvif/probeOnvif";

const WS_DISCOVERY_ADDRESS = "239.255.255.250";
const WS_DISCOVERY_PORT = 3702;

export async function wsDiscoveryProbe(args: {
  timeoutMs: number;
  discoveryTimeoutMs?: number;
  deepProbe: boolean;
  credentials?: { username: string; password: string };
  credentialsList?: Array<{ username: string; password: string }>;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  onItem?: (item: ScanResult) => void;
  onPhase?: (ev: { type: "phase"; phase: "discovery" | "onvif"; status: "start" | "done"; message?: string }) => void;
}): Promise<ScanResult[]> {
  args.onPhase?.({ type: "phase", phase: "discovery", status: "start" });
  const emittedQuickIps = new Set<string>();
  const discovered = await wsDiscoveryRaw(
    args.discoveryTimeoutMs ?? args.timeoutMs,
    args.signal,
    (found) => {
      if (!emittedQuickIps.has(found.ip)) {
        emittedQuickIps.add(found.ip);
        args.onItem?.({
          ip: found.ip,
          onvif: {
            ok: false,
            discoveryOnly: true,
            deviceServiceUrl: found.xaddrs[0],
            xaddrs: found.xaddrs,
            log: [`WS-Discovery: ${found.xaddrs.length} XAddr(s) gefunden.`]
          }
        });
      }
    }
  );
  args.onPhase?.({
    type: "phase",
    phase: "discovery",
    status: "done",
    message: `${discovered.length} Antwort(en)`
  });

  // Unique by IP.
  const byIp = new Map<string, { ip: string; xaddrs: string[] }>();
  for (const d of discovered) {
    const existing = byIp.get(d.ip);
    if (!existing) {
      byIp.set(d.ip, { ip: d.ip, xaddrs: d.xaddrs });
    } else {
      const merged = Array.from(new Set([...existing.xaddrs, ...d.xaddrs]));
      byIp.set(d.ip, { ip: d.ip, xaddrs: merged });
    }
  }

  const items = Array.from(byIp.values());
  if (!args.deepProbe) {
    return items.map((item) => ({
      ip: item.ip,
      onvif: {
        ok: false,
        discoveryOnly: true,
        deviceServiceUrl: item.xaddrs[0],
        xaddrs: item.xaddrs,
        log: [
          `WS-Discovery: ${item.xaddrs.length} XAddr(s) gefunden.`,
          "ONVIF SOAP Probe: übersprungen (Fast Scan)."
        ]
      }
    }));
  }

  args.onPhase?.({ type: "phase", phase: "onvif", status: "start" });
  let done = 0;
  const probed = await mapLimit(items, Math.min(32, items.length || 1), async (item) => {
    if (args.signal?.aborted) throw new Error("Scan abgebrochen.");
    try {
      const onvif = await probeOnvifFromXaddr({
        ip: item.ip,
        xaddrs: item.xaddrs,
        timeoutMs: args.timeoutMs,
        credentials: args.credentials,
        credentialsList: args.credentialsList,
        signal: args.signal
      });
      const resItem: ScanResult = { ip: item.ip, onvif };
      args.onItem?.(resItem);
      return resItem;
    } finally {
      done += 1;
      args.onProgress?.(done, items.length);
    }
  });
  args.onPhase?.({ type: "phase", phase: "onvif", status: "done" });

  return probed;
}

async function wsDiscoveryRaw(
  timeoutMs: number,
  signal?: AbortSignal,
  onFound?: (d: { ip: string; xaddrs: string[] }) => void
): Promise<Array<{ ip: string; xaddrs: string[] }>> {
  const probe = buildProbeMessage();
  const probeGeneric = buildGenericProbeMessage();
  const socket = dgram.createSocket("udp4");

  const results: Array<{ ip: string; xaddrs: string[] }> = [];
  const seen = new Set<string>();

  await new Promise<void>((resolve, reject) => {
    const startAt = Date.now();
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let retransmitTimer1: ReturnType<typeof setTimeout> | null = null;
    let retransmitTimer2: ReturnType<typeof setTimeout> | null = null;
    const hardTimer = setTimeout(() => finish(), timeoutMs);

    const finish = () => {
      clearTimeout(hardTimer);
      if (idleTimer) clearTimeout(idleTimer);
      if (retransmitTimer1) clearTimeout(retransmitTimer1);
      if (retransmitTimer2) clearTimeout(retransmitTimer2);
      resolve();
    };

    const scheduleIdleCheck = () => {
      if (idleTimer) clearTimeout(idleTimer);
      const elapsed = Date.now() - startAt;
      // Give slower Wi-Fi / older ONVIF 1.0 cameras at least 1500ms total and 650ms of silence
      const minTotal = Math.min(timeoutMs, 1500);
      const waitMs = Math.max(650, minTotal - elapsed);
      idleTimer = setTimeout(() => finish(), waitMs);
    };

    const onAbort = () => {
      clearTimeout(hardTimer);
      if (idleTimer) clearTimeout(idleTimer);
      if (retransmitTimer1) clearTimeout(retransmitTimer1);
      if (retransmitTimer2) clearTimeout(retransmitTimer2);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve();
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
    }

    socket.once("error", (e) => {
      clearTimeout(hardTimer);
      if (idleTimer) clearTimeout(idleTimer);
      if (retransmitTimer1) clearTimeout(retransmitTimer1);
      if (retransmitTimer2) clearTimeout(retransmitTimer2);
      socket.close();
      reject(e);
    });

    socket.on("message", (msg, rinfo) => {
      const xml = msg.toString("utf8");
      const xaddrs = extractXAddrs(xml);
      if (!xaddrs.length) return;

      const key = `${rinfo.address}|${xaddrs.join(" ")}`;
      if (seen.has(key)) return;
      seen.add(key);
      results.push({ ip: rinfo.address, xaddrs });
      onFound?.({ ip: rinfo.address, xaddrs });
      scheduleIdleCheck();
    });

    const sendAllProbes = () => {
      try {
        socket.send(probe, WS_DISCOVERY_PORT, WS_DISCOVERY_ADDRESS, () => {});
        socket.send(probeGeneric, WS_DISCOVERY_PORT, WS_DISCOVERY_ADDRESS, () => {});
        socket.send(probe, WS_DISCOVERY_PORT, "255.255.255.255", () => {});
      } catch {
        // ignore
      }
      const ifaces = getLocalIpv4Interfaces();
      for (const iface of ifaces) {
        try {
          socket.setMulticastInterface(iface.address);
          socket.send(probe, WS_DISCOVERY_PORT, WS_DISCOVERY_ADDRESS, () => {});
          socket.send(probeGeneric, WS_DISCOVERY_PORT, WS_DISCOVERY_ADDRESS, () => {});
        } catch {
          // ignore interfaces that do not support multicast
        }
      }
    };

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        socket.setMulticastTTL(2);
      } catch {
        // ignore
      }

      const ifaces = getLocalIpv4Interfaces();
      for (const iface of ifaces) {
        try {
          socket.addMembership(WS_DISCOVERY_ADDRESS, iface.address);
        } catch {
          // ignore
        }
      }

      sendAllProbes();
      // Retransmit twice (350ms and 950ms) to reliably wake slow Wi-Fi / legacy ONVIF 1.0 cameras
      if (timeoutMs >= 900) {
        retransmitTimer1 = setTimeout(() => sendAllProbes(), 350);
      }
      if (timeoutMs >= 1800) {
        retransmitTimer2 = setTimeout(() => sendAllProbes(), 950);
      }
      idleTimer = setTimeout(() => finish(), Math.min(timeoutMs, 2200));
    });
  });

  if (signal) {
    try {
      // removeEventListener requires the same fn; we used {once:true} so nothing to clean up.
    } catch {
      // ignore
    }
  }
  socket.close();
  return results;
}

export async function wsDiscoveryRawLive(args: {
  timeoutMs: number;
  signal?: AbortSignal;
  onFound: (d: { ip: string; xaddrs: string[] }) => void;
}): Promise<Array<{ ip: string; xaddrs: string[] }>> {
  return await wsDiscoveryRaw(args.timeoutMs, args.signal, args.onFound);
}

function buildProbeMessage(): Buffer {
  // WS-Discovery Probe for NetworkVideoTransmitter.
  const messageId = `uuid:${cryptoRandomUuid()}`;
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
  xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
  xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
  xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <e:Header>
    <w:MessageID>${messageId}</w:MessageID>
    <w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
    <w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>
  </e:Header>
  <e:Body>
    <d:Probe>
      <d:Types>dn:NetworkVideoTransmitter</d:Types>
    </d:Probe>
  </e:Body>
</e:Envelope>`;
  return Buffer.from(xml, "utf8");
}

function buildGenericProbeMessage(): Buffer {
  // Broader WS-Discovery Probe fortds:Device (catches Tapo, Sonoff, XMeye, and older ONVIF stacks that ignore dn:NetworkVideoTransmitter)
  const messageId = `uuid:${cryptoRandomUuid()}`;
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
  xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
  xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
  xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
  <e:Header>
    <w:MessageID>${messageId}</w:MessageID>
    <w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
    <w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>
  </e:Header>
  <e:Body>
    <d:Probe>
      <d:Types>tds:Device</d:Types>
    </d:Probe>
  </e:Body>
</e:Envelope>`;
  return Buffer.from(xml, "utf8");
}

function extractXAddrs(xml: string): string[] {
  const match = /<[^>]*XAddrs[^>]*>([^<]+)<\/[^>]*XAddrs>/i.exec(xml);
  if (!match?.[1]) return [];
  // Filter out UPnP / WSD printer / router endpoints that are clearly non-ONVIF when using tds:Device probe
  const lowerXml = xml.toLowerCase();
  const isLikelyPrinterOrRouter =
    lowerXml.includes("printer") ||
    lowerXml.includes("scanner") ||
    lowerXml.includes("internetgatewaydevice");
  if (isLikelyPrinterOrRouter && !lowerXml.includes("onvif")) return [];

  return match[1]
    .trim()
    .split(/\s+/g)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);
}

function cryptoRandomUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20
  )}-${hex.slice(20)}`;
}

function getLocalIpv4Interfaces(): Array<{ address: string }> {
  const list: Array<{ address: string }> = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const arr of Object.values(ifaces)) {
      if (!arr) continue;
      for (const info of arr) {
        if (!info.internal && info.family === "IPv4" && info.address) {
          list.push({ address: info.address });
        }
      }
    }
  } catch {
    // fallback
  }
  return list;
}
