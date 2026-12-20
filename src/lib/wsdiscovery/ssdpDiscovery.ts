import dgram from "node:dgram";
import os from "node:os";

const SSDP_ADDRESS = "239.255.255.250";
const SSDP_PORT = 1900;

export type SsdpCameraHint = {
  ip: string;
  port?: number;
  location?: string;
  manufacturer?: string;
  model?: string;
  server?: string;
};

const CAMERA_BRAND_PATTERNS: Array<{ re: RegExp; brand: string }> = [
  { re: /\bd-?link\b|\bdcs-[a-z0-9-]+/i, brand: "D-Link" },
  { re: /\baxis\b/i, brand: "Axis" },
  { re: /\bfoscam\b/i, brand: "Foscam" },
  { re: /\bhikvision\b|\bhik-|\bds-2cd/i, brand: "Hikvision" },
  { re: /\bdahua\b|\bdh-ipc|\bimou\b/i, brand: "Dahua" },
  { re: /\breolink\b/i, brand: "Reolink" },
  { re: /\binstar\b|\bin-\d{4}/i, brand: "Instar" },
  { re: /\btapo\b|\btp-?link\b/i, brand: "TP-Link" },
  { re: /\bvivotek\b/i, brand: "Vivotek" },
  { re: /\bmobotix\b/i, brand: "Mobotix" },
  { re: /\bamcrest\b/i, brand: "Amcrest" },
  { re: /\bpanasonic\b/i, brand: "Panasonic" },
  { re: /\bsony\b/i, brand: "Sony" },
  { re: /\bedimax\b/i, brand: "Edimax" },
  { re: /\btrendnet\b/i, brand: "TRENDnet" },
  { re: /\bhanwha\b|\bwisenet\b|\bsamsung/i, brand: "Hanwha" },
  { re: /\buniview\b|\bunv\b/i, brand: "Uniview" },
  { re: /\bubiquiti\b|\bunifi\b/i, brand: "Ubiquiti" },
  { re: /\bsonoff\b/i, brand: "SONOFF" },
  { re: /\bannke\b/i, brand: "Annke" },
  { re: /\bsafire\b/i, brand: "Safire" },
  { re: /\bnetatmo\b/i, brand: "Netatmo" },
  { re: /\bwanscam\b|\bwansview\b/i, brand: "Wansview" },
];

function isClearlyNonCamera(combined: string): boolean {
  return (
    /internetgatewaydevice|mediaserver|mediarenderer|sonos|spotify|chromecast|dial-multiscreen|roku|playstation|xbox|printer|fritz!box|avm|hue|philips|synology|qnap|plex/i.test(
      combined
    ) && !/digitalsecuritycamera|ipcam|network\s*camera|dcs-\d/i.test(combined)
  );
}

function parseSsdpPacket(text: string, remoteIp: string): SsdpCameraHint | null {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
  }
  const location = headers["location"] || "";
  const server = headers["server"] || "";
  const st = headers["st"] || "";
  const usn = headers["usn"] || "";
  const combined = `${location} ${server} ${st} ${usn}`;

  if (isClearlyNonCamera(combined)) return null;

  let manufacturer: string | undefined;
  for (const item of CAMERA_BRAND_PATTERNS) {
    if (item.re.test(combined)) {
      manufacturer = item.brand;
      break;
    }
  }

  const isExplicitCamera =
    /digitalsecuritycamera|ipcamera|ipcam|netcam|network\s*camera|onvif|dcs-\d{3,4}|ipc-|nvr/i.test(
      combined
    );

  if (!manufacturer && !isExplicitCamera) return null;

  let port: number | undefined;
  if (location) {
    try {
      const u = new URL(location);
      if (u.port) {
        const p = Number(u.port);
        if (p > 0 && p <= 65535) port = p;
      } else {
        port = u.protocol === "https:" ? 443 : 80;
      }
    } catch {}
  }

  const dcsModel = combined.match(/\b(DCS-[A-Z0-9-]+)\b/i)?.[1];

  return {
    ip: remoteIp,
    port,
    location: location || undefined,
    manufacturer,
    model: dcsModel ? dcsModel.toUpperCase() : undefined,
    server: server || undefined,
  };
}

function buildMSearch(st: string): Buffer {
  return Buffer.from(
    [
      "M-SEARCH * HTTP/1.1",
      `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
      'MAN: "ssdp:discover"',
      "MX: 2",
      `ST: ${st}`,
      "",
      "",
    ].join("\r\n"),
    "utf8"
  );
}

function getLocalIpv4Interfaces(): string[] {
  const ips: string[] = [];
  try {
    for (const arr of Object.values(os.networkInterfaces())) {
      if (!arr) continue;
      for (const info of arr) {
        if (!info.internal && info.family === "IPv4" && info.address) {
          ips.push(info.address);
        }
      }
    }
  } catch {}
  return ips;
}

/**
 * Lightweight SSDP / UPnP discovery to catch legacy & consumer IP cameras
 * (e.g. D-Link DCS, Axis, Foscam, Instar, Panasonic, Sony) that do not respond to ONVIF WS-Discovery.
 */
export async function ssdpCameraDiscovery(
  timeoutMs = 2200,
  signal?: AbortSignal
): Promise<SsdpCameraHint[]> {
  if (signal?.aborted) return [];

  const socket = dgram.createSocket("udp4");
  const foundByIp = new Map<string, SsdpCameraHint>();

  const probes = [
    buildMSearch("urn:schemas-upnp-org:device:DigitalSecurityCamera:1"),
    buildMSearch("upnp:rootdevice"),
    buildMSearch("ssdp:all"),
  ];

  await new Promise<void>((resolve) => {
    let finished = false;
    let retransmitTimer: ReturnType<typeof setTimeout> | null = null;
    const hardTimer = setTimeout(() => done(), Math.min(Math.max(timeoutMs, 1200), 4500));

    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(hardTimer);
      if (retransmitTimer) clearTimeout(retransmitTimer);
      if (signal) signal.removeEventListener("abort", done);
      try {
        socket.close();
      } catch {}
      resolve();
    };

    if (signal) {
      if (signal.aborted) return done();
      signal.addEventListener("abort", done, { once: true });
    }

    socket.once("error", () => done());
    socket.on("message", (msg, rinfo) => {
      const hint = parseSsdpPacket(msg.toString("utf8"), rinfo.address);
      if (!hint) return;
      const existing = foundByIp.get(hint.ip);
      if (!existing) {
        foundByIp.set(hint.ip, hint);
      } else {
        foundByIp.set(hint.ip, {
          ip: hint.ip,
          port: existing.port ?? hint.port,
          location: existing.location ?? hint.location,
          manufacturer: existing.manufacturer ?? hint.manufacturer,
          model: existing.model ?? hint.model,
          server: existing.server ?? hint.server,
        });
      }
    });

    const sendAll = () => {
      for (const p of probes) {
        try {
          socket.send(p, SSDP_PORT, SSDP_ADDRESS, () => {});
        } catch {}
      }
      for (const ifaceIp of getLocalIpv4Interfaces()) {
        try {
          socket.setMulticastInterface(ifaceIp);
          for (const p of probes) {
            socket.send(p, SSDP_PORT, SSDP_ADDRESS, () => {});
          }
        } catch {}
      }
    };

    socket.bind(0, () => {
      try {
        socket.setMulticastTTL(2);
      } catch {}
      sendAll();
      retransmitTimer = setTimeout(() => sendAll(), 450);
    });
  });

  return Array.from(foundByIp.values());
}
