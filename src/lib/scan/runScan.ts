import type { ParsedScanRequest } from "@/lib/scan/validation";
import type { Credentials, ScanResponse, ScanResult } from "@/lib/types";
import { wsDiscoveryProbe } from "@/lib/wsdiscovery/wsDiscovery";
import { ssdpCameraDiscovery, type SsdpCameraHint } from "@/lib/wsdiscovery/ssdpDiscovery";
import { expandCidr } from "@/lib/net/ip";
import { mapLimit } from "@/lib/util/mapLimit";
import { scanTcpPorts } from "@/lib/scan/tcpScan";
import { probeRtsp } from "@/lib/rtsp/probeRtsp";
import { probeOnvifFromXaddr } from "@/lib/onvif/probeOnvif";
import { buildRtspCandidates } from "@/lib/rtsp/candidates";
import { probeVendorUrls } from "@/lib/vendor/probeVendorUrls";
import { reverseHostname } from "@/lib/net/hostname";
import { getArpTable, lookupVendorByMac } from "@/lib/net/arp";

type Phase =
  | "onvif"
  | "rtsp"
  | "cidr"
  | "discovery"
  | "vendor";

export type PhaseEvent =
  | { type: "phase"; phase: Phase; status: "start" | "done"; message?: string }
  | { type: "progress"; phase: Phase; done: number; total: number; message?: string }
  | { type: "item"; item: ScanResult };

export async function runScan(
  req: ParsedScanRequest,
  opts?: { signal?: AbortSignal; onPhase?: (ev: PhaseEvent) => void }
): Promise<ScanResponse> {
  const startedAt = new Date();

  const warnings: string[] = [];
  const results: ScanResult[] = [];
  const onPhase = opts?.onPhase;
  const signal = opts?.signal;

  function throwIfAborted() {
    if (signal?.aborted) throw new Error("Scan abgebrochen.");
  }

  const credsList: Credentials[] = [];
  if (req.credentials?.username || req.credentials?.password) {
    credsList.push(req.credentials);
  }
  if (req.credentialsList?.length) {
    for (const c of req.credentialsList) {
      if (c.username || c.password) {
        if (!credsList.some((x) => x.username === c.username && x.password === c.password)) {
          credsList.push(c);
        }
      }
    }
  }

  const runWsDiscoveryPhase = async (): Promise<ScanResult[]> => {
    onPhase?.({ type: "phase", phase: "discovery", status: "start", message: "WS-Discovery im Netzwerk…" });
    const discoveryTimeoutMs = clampInt(
      process.env.WS_DISCOVERY_TIMEOUT_MS ?? "2500",
      500,
      15000
    );
    const found = await wsDiscoveryProbe({
      discoveryTimeoutMs,
      timeoutMs: req.timeoutMs,
      deepProbe: req.deepProbe,
      credentials: req.credentials,
      credentialsList: credsList.length ? credsList : undefined,
      signal,
      onItem(item) {
        finalizeCameraResult(item);
        if (isConfirmedCamera(item)) {
          onPhase?.({ type: "item", item });
        }
      },
      onProgress(done, total) {
        onPhase?.({ type: "progress", phase: "onvif", done, total, message: `ONVIF Analyse: ${done}/${total}` });
      },
      onPhase(ev) {
        onPhase?.(ev);
      }
    });

    for (const r of found) {
      finalizeCameraResult(r);
      onPhase?.({ type: "item", item: r });
    }
    onPhase?.({ type: "phase", phase: "discovery", status: "done", message: `${found.length} Kamera(s) per WS-Discovery gefunden` });
    return found;
  };

  const runCidrPhase = async (skipOnvifIps?: Set<string>): Promise<ScanResult[]> => {
    const ips = expandCidr(req.cidr!);
    if (ips.length === 0) {
      throw new Error("CIDR enthält keine Hosts.");
    }
    onPhase?.({
      type: "phase",
      phase: "cidr",
      status: "start",
      message: `Port-Scan (${ips.length} Hosts auf Ports ${req.ports?.join(",")})…`
    });

    // Prioritize known active ARP neighbors first so live cameras appear in the first second of the scan
    let orderedIps = ips;
    let warmIpSet = new Set<string>();
    try {
      const initialArp = await getArpTable();
      if (initialArp.size > 0) {
        const warm: string[] = [];
        const cold: string[] = [];
        for (const ip of ips) {
          if (initialArp.has(ip)) {
            warm.push(ip);
            warmIpSet.add(ip);
          } else {
            cold.push(ip);
          }
        }
        orderedIps = [...warm, ...cold];
      }
    } catch {
      // ignore ARP sort error
    }

    const ports = req.ports ?? [];
    const concurrency = req.concurrency;
    const deepProbeCidr = req.deepProbe && req.preset !== "auto";
    // Respect higher user timeouts (e.g. Deep Scan for slow/older Wi-Fi cameras), while keeping fast scans snappy on dead IPs
    const baseTcpTimeoutMs =
      ips.length > 16
        ? req.timeoutMs > 1500
          ? Math.min(req.timeoutMs, 2200)
          : Math.min(req.timeoutMs, 900)
        : req.timeoutMs;
    const warmTcpTimeoutMs = Math.min(Math.max(baseTcpTimeoutMs, req.timeoutMs), 2200);
    const httpBannerTimeoutMs = Math.min(Math.max(900, Math.round(req.timeoutMs * 0.75)), 2200);

    let done = 0;
    const scanned = await mapLimit(orderedIps, concurrency, async (ip) => {
      throwIfAborted();
      const isWarm = warmIpSet.has(ip);
      let openTcpPorts = await scanTcpPorts(ip, ports, isWarm ? warmTcpTimeoutMs : baseTcpTimeoutMs);
      // 2nd-chance retry for ARP-alive hosts that dropped the first SYN packet (sleepy Wi-Fi / busy legacy camera CPUs)
      if (openTcpPorts.length === 0 && isWarm && !signal?.aborted) {
        openTcpPorts = await scanTcpPorts(ip, ports, Math.min(warmTcpTimeoutMs + 400, 2600));
      }
      const result: ScanResult = { ip, openTcpPorts };

      const rtspPort = openTcpPorts.find((p) =>
        [554, 8554, 10554, 8555, 5544, 7070, 1554].includes(p)
      );
      if (rtspPort) {
        if (deepProbeCidr) {
          const rtsp = await probeRtsp({
            ip,
            port: rtspPort,
            timeoutMs: req.timeoutMs,
            credentials: req.credentials,
            credentialsList: credsList.length ? credsList : undefined
          });
          rtsp.candidates = buildRtspCandidates({ ip, port: rtspPort });
          result.rtsp = rtsp;
        } else {
          result.rtsp = {
            ok: false,
            discoveryOnly: true,
            port: rtspPort,
            candidates: buildRtspCandidates({ ip, port: rtspPort }),
            log: ["RTSP Probe: übersprungen (wird bei Bedarf in Hersteller-Prüfung ausgeführt)."]
          };
        }
      }

      // If HTTP/ONVIF port is open, try common ONVIF device_service paths in priority order (dedicated ONVIF ports first).
      const onvifPortPriority = [8899, 8000, 2020, 19443, 5000, 88, 8080, 8888, 8081, 8008, 8090, 81, 80];
      const onvifHttpPorts = openTcpPorts
        .filter((p) => onvifPortPriority.includes(p))
        .sort((a, b) => onvifPortPriority.indexOf(a) - onvifPortPriority.indexOf(b));
      const httpsPort = openTcpPorts.find((p) => p === 443);
      const xaddrs: string[] = [];
      for (const p of onvifHttpPorts) {
        xaddrs.push(`http://${ip}:${p}/onvif/device_service`);
      }
      if (httpsPort) xaddrs.push(`https://${ip}:${httpsPort}/onvif/device_service`);

      const hasDedicatedCameraPort = openTcpPorts.some((p) =>
        [554, 8554, 10554, 8555, 5544, 7070, 1554, 8000, 8899, 2020, 5000, 19443, 88, 9000, 34567, 37777].includes(p)
      );
      const alreadyProbedByWs = Boolean(skipOnvifIps?.has(ip));
      const shouldProbeOnvifNow = !alreadyProbedByWs && req.deepProbe && (deepProbeCidr || hasDedicatedCameraPort);

      // For hosts that ONLY expose HTTP ports (e.g. legacy D-Link DCS / Foscam / Axis / Instar / Edimax cameras without RTSP/ONVIF),
      // run an HTTP root banner check across up to 2 open web ports to see if it identifies as an IP camera.
      const webCandidatePorts = openTcpPorts.filter((p) => [80, 81, 82, 88, 8001, 8008, 8080, 8081, 8090, 8888, 443].includes(p));
      const hasOnlyWebPorts = !hasDedicatedCameraPort && webCandidatePorts.length > 0;
      if (hasOnlyWebPorts && !alreadyProbedByWs) {
        for (const webPort of webCandidatePorts.slice(0, 2)) {
          const banner = await quickDetectHttpCameraBanner(ip, webPort, httpBannerTimeoutMs, signal);
          if (banner.isCamera) {
            if (banner.manufacturer) result.manufacturer ??= banner.manufacturer;
            if (banner.model) result.model ??= banner.model;
            break;
          }
        }
      }

      if (xaddrs.length) {
        if (shouldProbeOnvifNow) {
          result.onvif = await probeOnvifFromXaddr({
            ip,
            xaddrs,
            timeoutMs: req.timeoutMs,
            credentials: req.credentials,
            credentialsList: credsList.length ? credsList : undefined,
            signal
          });

          const onvifRtsp = result.onvif.rtspUris?.map((u) => u.uri) ?? [];
          if (onvifRtsp.length) {
            if (!result.rtsp) {
              result.rtsp = { ok: true, port: rtspPort ?? 554, uris: onvifRtsp };
            } else {
              result.rtsp.ok = true;
              result.rtsp.uris = Array.from(
                new Set([...(result.rtsp.uris ?? []), ...onvifRtsp])
              );
            }
          }
          finalizeCameraResult(result);
        } else if (req.preset !== "auto") {
          result.onvif = {
            ok: false,
            discoveryOnly: true,
            deviceServiceUrl: xaddrs[0],
            xaddrs,
            log: [
              deepProbeCidr
                ? "ONVIF SOAP Probe: nicht ausgeführt."
                : "ONVIF SOAP Probe: im Auto-CIDR-Schritt übersprungen; Vendor/URL-Erkennung läuft danach."
            ]
          };
        }
      }

      done += 1;
      if (isConfirmedCamera(result)) {
        onPhase?.({ type: "item", item: result });
      }
      if (done === orderedIps.length || done % 4 === 0 || openTcpPorts.length > 0) {
        onPhase?.({
          type: "progress",
          phase: "cidr",
          done,
          total: orderedIps.length,
          message: `${done} von ${orderedIps.length} Hosts geprüft`
        });
      }
      return result;
    });

    let postScanArp = new Map<string, string>();
    try {
      postScanArp = await getArpTable();
    } catch {
      // ignore
    }

    const cameraCandidates = scanned.filter((r) => {
      if (!r.mac) r.mac = postScanArp.get(r.ip);
      const ouiVendor = lookupVendorByMac(r.mac);
      if (!r.manufacturer && ouiVendor) {
        r.manufacturer = ouiVendor;
      }
      if (isConfirmedCamera(r)) return true;
      const ports = r.openTcpPorts ?? [];
      if (ports.some((p) => [554, 8554, 10554, 8555, 5544, 7070, 1554, 8000, 8899, 2020, 5000, 19443, 88, 9000, 34567, 37777].includes(p))) {
        return true;
      }
      // Keep HTTP-only hosts whose MAC OUI belongs to a known camera brand (e.g. D-Link, Foscam, Axis, SONOFF, Instar, Edimax)
      if (ports.some((p) => [80, 81, 82, 88, 8001, 8008, 8080, 8081, 8090, 8888, 443].includes(p)) && r.manufacturer) {
        const m = r.manufacturer.toLowerCase();
        if (["d-link", "dlink", "sonoff", "foscam", "axis", "hikvision", "dahua", "reolink", "instar", "mobotix", "vivotek", "hanwha", "wansview", "wanscam", "edimax", "trendnet", "panasonic", "sony", "amcrest", "annke", "safire", "tp-link", "tapo", "ubiquiti"].some((v) => m.includes(v))) {
          return true;
        }
      }
      return false;
    });
    warnings.push(
      req.preset === "auto"
        ? "Auto-Scan nutzt parallele WS-Discovery plus gezielte Kamera-Port-Prüfung im lokalen Netzwerk."
        : "Port-Scan läuft lokal im angegebenen Heimnetz/LAN."
    );
    onPhase?.({ type: "phase", phase: "cidr", status: "done", message: `Portscan abgeschlossen` });
    return cameraCandidates;
  };

  if (req.preset === "auto") {
    const wsClaimedIps = new Set<string>();
    const discoveryTimeout = clampInt(
      req.timeoutMs > 1500 ? Math.max(3500, req.timeoutMs) : (process.env.WS_DISCOVERY_TIMEOUT_MS ?? "2500"),
      500,
      15000
    );
    const [wsFound, ssdpHints, cidrFound] = await Promise.all([
      (async () => {
        const found = await wsDiscoveryProbe({
          discoveryTimeoutMs: discoveryTimeout,
          timeoutMs: req.timeoutMs,
          deepProbe: req.deepProbe,
          credentials: req.credentials,
          credentialsList: credsList.length ? credsList : undefined,
          signal,
          onItem(item) {
            wsClaimedIps.add(item.ip);
            finalizeCameraResult(item);
            if (isConfirmedCamera(item)) {
              onPhase?.({ type: "item", item });
            }
          },
          onProgress(done, total) {
            onPhase?.({ type: "progress", phase: "onvif", done, total, message: `ONVIF Analyse: ${done}/${total}` });
          },
          onPhase(ev) {
            onPhase?.(ev);
          }
        });
        for (const r of found) {
          wsClaimedIps.add(r.ip);
          finalizeCameraResult(r);
          onPhase?.({ type: "item", item: r });
        }
        onPhase?.({ type: "phase", phase: "discovery", status: "done", message: `${found.length} Kamera(s) per WS-Discovery gefunden` });
        return found;
      })(),
      ssdpCameraDiscovery(Math.min(discoveryTimeout, 3000), signal).catch(() => [] as SsdpCameraHint[]),
      runCidrPhase(wsClaimedIps)
    ]);
    results.push(...wsFound);
    mergeResults(results, cidrFound);

    // Merge legacy/UPnP cameras discovered via SSDP (e.g. older D-Link, Axis, Foscam, Instar on custom HTTP ports)
    if (ssdpHints.length > 0) {
      const ssdpItems: ScanResult[] = ssdpHints.map((hint) => ({
        ip: hint.ip,
        openTcpPorts: hint.port ? [hint.port] : [80],
        manufacturer: hint.manufacturer,
        model: hint.model,
      }));
      mergeResults(results, ssdpItems);
    }
  } else if (req.preset === "ws-discovery") {
    const found = await runWsDiscoveryPhase();
    results.push(...found);
    // Fast scan: show RTSP candidates without actively probing (keeps scans snappy).
    for (const r of results) {
      throwIfAborted();
      const port = 554;
      r.rtsp = {
        ok: false,
        discoveryOnly: true,
        port,
        candidates: buildRtspCandidates({ ip: r.ip, port }),
        log: ["RTSP Probe: übersprungen (Fast Scan)."]
      };
      onPhase?.({ type: "item", item: r });
    }
  } else if (req.preset === "cidr") {
    const cidrFound = await runCidrPhase();
    mergeResults(results, cidrFound);
  }

  // Enrich with ARP MAC table & OUI manufacturer detection
  try {
    const arpTable = await getArpTable();
    for (const r of results) {
      if (!r.mac) r.mac = arpTable.get(r.ip);
      const ouiVendor = lookupVendorByMac(r.mac);
      if (!r.manufacturer && ouiVendor) {
        r.manufacturer = ouiVendor;
      }
      if (isConfirmedCamera(r)) {
        onPhase?.({ type: "item", item: r });
      }
    }
  } catch {
    // ARP lookup failed or unneeded
  }

  if (req.deepProbe && results.length) {
    onPhase?.({ type: "phase", phase: "vendor", status: "start", message: "Hersteller-Profile & URLs werden ermittelt…" });
    let done = 0;
    const vendorLimit = clampInt(process.env.SCAN_VENDOR_MAX_DEVICES ?? String(results.length), 1, results.length);
    const vendorTargets = results.slice(0, vendorLimit);
    await mapLimit(vendorTargets, Math.min(8, vendorTargets.length), async (r) => {
      throwIfAborted();
      try {
        if (!r.onvif?.ok) {
          const onvifPortPriority = [8899, 8000, 2020, 19443, 5000, 8080, 8888, 8081, 80];
          const portXaddrs = (r.openTcpPorts ?? [])
            .filter((p) => onvifPortPriority.includes(p))
            .sort((a, b) => onvifPortPriority.indexOf(a) - onvifPortPriority.indexOf(b))
            .map((p) => `http://${r.ip}:${p}/onvif/device_service`);
          const candidateXaddrs = Array.from(new Set([...(r.onvif?.xaddrs ?? []), ...portXaddrs])).slice(0, 3);
          if (candidateXaddrs.length) {
            const onvifRes = await probeOnvifFromXaddr({
              ip: r.ip,
              xaddrs: candidateXaddrs,
              timeoutMs: Math.min(req.timeoutMs, 1800),
              credentials: req.credentials,
              credentialsList: credsList.length ? credsList : undefined,
              signal
            });
            r.onvif = preferDetailedOnvif(r.onvif, onvifRes);
            finalizeCameraResult(r);
          }
        }

        // Fast-path: if ONVIF already returned both verified stream URIs and snapshot URIs, skip slow vendor HTTP/RTSP brute-forcing
        const hasOnvifStreams = Boolean(r.onvif?.rtspUris?.length);
        const hasOnvifSnapshots = Boolean(r.onvif?.snapshotUris?.length);
        let vendor;
        if (!(hasOnvifStreams && hasOnvifSnapshots)) {
          try {
            vendor = await probeVendorUrls({
              result: r,
              timeoutMs: Math.min(req.timeoutMs, 2200),
              credentials: req.credentials,
              credentialsList: credsList.length ? credsList : undefined,
              signal
            });
          } catch (e) {
            if (signal?.aborted) throw e;
            vendor = {
              profile: "Vendor-Katalog",
              log: [`Vendor probe failed: ${e instanceof Error ? e.message : String(e)}`]
            };
          }
        }
        if (vendor) {
          r.vendor = vendor;
          if (vendor.rtspUris?.length) {
            r.rtsp = {
              ...(r.rtsp ?? { ok: true, port: 554 }),
              ok: true,
              port: r.rtsp?.port ?? 554,
              uris: Array.from(new Set([...(r.rtsp?.uris ?? []), ...vendor.rtspUris])),
              candidates: r.rtsp?.candidates,
              log: r.rtsp?.log
            };
          }
        }

        // Fallback RTSP root handshake (OPTIONS/DESCRIBE) if port 554/8554/10554 is open
        // and neither ONVIF nor vendor probing confirmed the RTSP server yet (e.g. SONOFF with unconfigured/different RTSP password)
        if (!r.rtsp?.ok && !r.rtsp?.statusLine && r.rtsp?.port) {
          try {
            const rootRtsp = await probeRtsp({
              ip: r.ip,
              port: r.rtsp.port,
              timeoutMs: Math.min(req.timeoutMs, 1500),
              credentials: req.credentials,
              credentialsList: credsList.length ? credsList : undefined,
              signal
            });
            r.rtsp = {
              ...rootRtsp,
              uris: r.rtsp.uris,
              candidates: r.rtsp.candidates ?? buildRtspCandidates({ ip: r.ip, port: r.rtsp.port })
            };
          } catch {
            // ignore
          }
        }

        finalizeCameraResult(r);
        if (isConfirmedCamera(r)) {
          onPhase?.({ type: "item", item: r });
        }
      } catch (e) {
        if (signal?.aborted) throw e;
      } finally {
        done += 1;
        onPhase?.({ type: "progress", phase: "vendor", done, total: vendorTargets.length, message: `${done}/${vendorTargets.length} analysiert` });
      }
    });
    if (vendorTargets.length < results.length) {
      warnings.push(
        `Vendor-URL-Prüfung auf ${vendorTargets.length}/${results.length} Geräte begrenzt, damit der Scan schnell antwortet.`
      );
    }
    onPhase?.({ type: "phase", phase: "vendor", status: "done", message: "Hersteller-Prüfung beendet" });
  }

  await mapLimit(results, Math.min(16, results.length || 1), async (r) => {
    r.hostname = await reverseHostname(r.ip);
    finalizeCameraResult(r);
    if (isConfirmedCamera(r)) {
      onPhase?.({ type: "item", item: r });
    }
  });
  const cameraResults = results.filter(isConfirmedCamera);

  const durationMs = Date.now() - startedAt.getTime();
  return {
    meta: {
      mode: req.preset,
      startedAt: startedAt.toISOString(),
      durationMs
    },
    results: cameraResults,
    warnings: warnings.length ? warnings : undefined
  };
}

function isConfirmedCamera(result: ScanResult): boolean {
  // 1. Validated ONVIF device service
  if (result.onvif?.ok) return true;

  // 2. Discovered via WS-Discovery specifically for ONVIF video devices
  if (
    result.onvif?.discoveryOnly &&
    (result.onvif.deviceServiceUrl ||
      result.onvif.xaddrs?.some(
        (x) =>
          x.toLowerCase().includes("/onvif") ||
          x.toLowerCase().includes("device_service")
      ) ||
      result.onvif.log?.some((line) => line.toLowerCase().includes("ws-discovery")))
  ) {
    return true;
  }

  // 3. Genuine RTSP server handshake was successful
  if (result.rtsp?.ok) return true;

  // 4. Validated stream or snapshot URIs exist
  if ((result.streamUris && result.streamUris.length > 0) || (result.snapshotUris && result.snapshotUris.length > 0)) {
    return true;
  }

  // 5. Vendor profile was matched and verified (with verified snapshot/stream)
  if (result.vendor?.profile && result.vendor.profile !== "Vendor-Katalog") {
    return true;
  }

  // 6. RTSP server responded with standard RTSP status (e.g. RTSP/1.0 401 Unauthorized), provided it is not an Apple TV / AirPlay server
  if (result.rtsp?.statusLine?.startsWith("RTSP/") && !result.rtsp.statusLine.toLowerCase().includes("airtunes")) {
    if ([554, 8554, 10554, 8555].includes(result.rtsp.port)) {
      return true;
    }
  }

  // 7. MAC vendor OUI is a known camera vendor AND has camera port (RTSP or ONVIF port) open
  if (result.manufacturer) {
    const m = result.manufacturer.toLowerCase();
    const cameraVendors = [
      "hikvision",
      "dahua",
      "reolink",
      "axis",
      "uniview",
      "geutebrueck",
      "foscam",
      "amcrest",
      "vivotek",
      "hanwha",
      "mobotix",
      "instar",
      "tapo",
      "tp-link",
      "vigi",
      "d-link",
      "dlink",
      "sonoff",
      "ewelink",
      "wansview",
      "eufy",
      "ezviz",
      "imou",
      "annke",
      "xiongmai",
      "xmeye",
      "netsurveillance",
      "hisilicon",
      "besder",
      "hiseeu",
      "ctronics",
      "srihome",
      "anran",
      "zosi"
    ];
    if (cameraVendors.some((cv) => m.includes(cv))) {
      const hasCameraPort = result.openTcpPorts?.some((p) =>
        [554, 8554, 10554, 8555, 8000, 8899, 2020, 5000, 19443].includes(p)
      );
      if (hasCameraPort) return true;
      // HTTP-only legacy cameras (e.g. D-Link DCS-930L/932L) confirmed via HTTP camera banner model or dedicated camera OUI
      if (
        result.model ||
        ["d-link", "dlink", "foscam", "axis", "instar", "mobotix", "wansview"].some((v) => m.includes(v))
      ) {
        if (result.openTcpPorts?.some((p) => [80, 8080, 8081, 443].includes(p))) {
          return true;
        }
      }
    }
  }

  return false;
}

function mergeResults(target: ScanResult[], incoming: ScanResult[]) {
  const byIp = new Map(target.map((r) => [r.ip, r]));
  for (const next of incoming) {
    const existing = byIp.get(next.ip);
    if (!existing) {
      target.push(next);
      byIp.set(next.ip, next);
      continue;
    }
    existing.mac ??= next.mac;
    existing.openTcpPorts = uniqueNumbers([
      ...(existing.openTcpPorts ?? []),
      ...(next.openTcpPorts ?? [])
    ]);
    existing.onvif = preferDetailedOnvif(existing.onvif, next.onvif);
    existing.rtsp = preferDetailedRtsp(existing.rtsp, next.rtsp);
    existing.vendor ??= next.vendor;
    existing.hostname ??= next.hostname;
    existing.manufacturer ??= next.manufacturer;
    existing.model ??= next.model;
  }
}

function preferDetailedOnvif(
  current: ScanResult["onvif"],
  next: ScanResult["onvif"]
): ScanResult["onvif"] {
  if (!current) return next;
  if (!next) return current;
  if (next.ok && !current.ok) return next;
  if (!current.ok && !current.discoveryOnly && next.discoveryOnly) return next;
  if ((next.rtspUris?.length ?? 0) > (current.rtspUris?.length ?? 0)) return next;
  if ((next.snapshotUris?.length ?? 0) > (current.snapshotUris?.length ?? 0)) return next;
  return {
    ...current,
    xaddrs: unique([...(current.xaddrs ?? []), ...(next.xaddrs ?? [])]),
    log: unique([...(current.log ?? []), ...(next.log ?? [])])
  };
}

function preferDetailedRtsp(
  current: ScanResult["rtsp"],
  next: ScanResult["rtsp"]
): ScanResult["rtsp"] {
  if (!current) return next;
  if (!next) return current;
  if (next.ok && !current.ok) return next;
  return {
    ...current,
    uris: unique([...(current.uris ?? []), ...(next.uris ?? [])]),
    candidates: unique([...(current.candidates ?? []), ...(next.candidates ?? [])]),
    log: unique([...(current.log ?? []), ...(next.log ?? [])])
  };
}

function formatResolutionLabel(width: number, height: number): string {
  if (width === 3840 && height === 2160) return "3840×2160 (4K UHD)";
  if (width === 2560 && height === 1440) return "2560×1440 (2K QHD)";
  if (width === 2688 && height === 1520) return "2688×1520 (4MP)";
  if (width === 2304 && height === 1296) return "2304×1296 (3MP)";
  if (width === 1920 && height === 1080) return "1920×1080 (1080p FHD)";
  if (width === 1280 && height === 720) return "1280×720 (720p HD)";
  if (width === 704 && (height === 576 || height === 480)) return `${width}×${height} (D1)`;
  if (width === 640 && height === 480) return "640×480 (VGA)";
  if (width === 640 && height === 360) return "640×360 (nHD)";

  const area = width * height;
  if (area >= 8000000) return `${width}×${height} (4K)`;
  if (area >= 3600000) return `${width}×${height} (QHD)`;
  if (area >= 2000000) return `${width}×${height} (FHD)`;
  if (area >= 900000) return `${width}×${height} (HD)`;
  if (area < 500000) return `${width}×${height} (Sub)`;
  return `${width}×${height}`;
}

function finalizeCameraResult(result: ScanResult) {
  const info = result.onvif?.deviceInformation;
  const vendorProfile =
    result.vendor?.profile && result.vendor.profile !== "Vendor-Katalog"
      ? result.vendor.profile
      : undefined;

  result.manufacturer =
    info?.manufacturer ??
    result.vendor?.deviceInformation?.manufacturer ??
    vendorProfile ??
    result.manufacturer;
  result.model = info?.model ?? result.vendor?.deviceInformation?.model ?? result.model;
  result.hostname = info?.hostname ?? result.vendor?.deviceInformation?.hostname ?? result.hostname;
  result.credentials =
    result.onvif?.credentials ??
    result.rtsp?.credentials ??
    result.vendor?.credentials ??
    result.credentials;
  result.ptz = Boolean(result.onvif?.ptz);
  const sortedOnvifRtspUris = [...(result.onvif?.rtspUris ?? [])].sort((a, b) => {
    // MediaMTX WebRTC doesn't support H265 natively, so we prefer H264.
    const encA = (a.encoding || "").toUpperCase();
    const encB = (b.encoding || "").toUpperCase();
    
    // Higher score means higher priority
    const scoreA = encA === "H264" ? 2 : encA === "H265" ? 0 : 1;
    const scoreB = encB === "H264" ? 2 : encB === "H265" ? 0 : 1;
    
    if (scoreA !== scoreB) {
      return scoreB - scoreA;
    }
    
    // Fallback: prefer higher resolution if same encoding
    const pixelsA = (a.width || 0) * (a.height || 0);
    const pixelsB = (b.width || 0) * (b.height || 0);
    return pixelsB - pixelsA;
  });

  result.streamUris = unique([
    ...sortedOnvifRtspUris.map((u) => u.uri),
    ...(result.vendor?.rtspUris ?? []),
    ...(result.vendor?.httpStreamUris ?? []),
    ...(result.rtsp?.uris ?? [])
  ]);
  result.snapshotUris = unique([
    ...(result.onvif?.snapshotUris?.map((u) => u.uri) ?? []),
    ...(result.vendor?.snapshotUris ?? [])
  ]);

  // Aggregate detected resolutions
  const resList: Array<{
    width: number;
    height: number;
    encoding?: string;
    fps?: number;
    label?: string;
  }> = [];
  const seenRes = new Set<string>();

  for (const u of result.onvif?.rtspUris ?? []) {
    if (u.width && u.height) {
      const key = `${u.width}x${u.height}`;
      if (!seenRes.has(key)) {
        seenRes.add(key);
        resList.push({
          width: u.width,
          height: u.height,
          encoding: u.encoding,
          fps: u.fps,
          label: formatResolutionLabel(u.width, u.height)
        });
      }
    }
  }

  for (const u of result.onvif?.snapshotUris ?? []) {
    if (u.width && u.height) {
      const key = `${u.width}x${u.height}`;
      if (!seenRes.has(key)) {
        seenRes.add(key);
        resList.push({
          width: u.width,
          height: u.height,
          encoding: u.encoding,
          fps: u.fps,
          label: formatResolutionLabel(u.width, u.height)
        });
      }
    }
  }

  resList.sort((a, b) => b.width * b.height - a.width * a.height);
  if (resList.length > 0) {
    result.resolutions = resList;
    result.primaryResolution = resList[0]?.label ?? `${resList[0]?.width}×${resList[0]?.height}`;
  }
}

function unique(values: string[]): string[] | undefined {
  const out = Array.from(new Set(values.filter(Boolean)));
  return out.length ? out : undefined;
}

function uniqueNumbers(values: number[]): number[] | undefined {
  const out = Array.from(new Set(values.filter((n) => Number.isFinite(n)))).sort((a, b) => a - b);
  return out.length ? out : undefined;
}

function clampInt(value: unknown, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return min;
  const i = Math.trunc(n);
  return Math.min(max, Math.max(min, i));
}

async function quickDetectHttpCameraBanner(
  ip: string,
  port: number,
  timeoutMs = 1100,
  outerSignal?: AbortSignal
): Promise<{ isCamera: boolean; manufacturer?: string; model?: string }> {
  const proto = port === 443 ? "https" : "http";
  const hostPort = (proto === "http" && port === 80) || (proto === "https" && port === 443) ? ip : `${ip}:${port}`;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) return { isCamera: false };
    outerSignal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${proto}://${hostPort}/`, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: { "user-agent": "ONVIFscanner/0.1", accept: "text/html,*/*;q=0.8" }
    });
    const rawWww = res.headers.get("www-authenticate") ?? "";
    const www = rawWww.toLowerCase();
    const server = (res.headers.get("server") ?? "").toLowerCase();

    // Check realm="DCS-932L" or similar D-Link / legacy IP camera WWW-Authenticate realms
    const realmMatch = /realm="([^"]+)"/i.exec(rawWww);
    const realm = realmMatch?.[1]?.trim() ?? "";
    if (/^dcs-[a-z0-9-]+/i.test(realm)) {
      return { isCamera: true, manufacturer: "D-Link", model: realm };
    }
    if (www.includes("d-link") || server.includes("d-link")) {
      return { isCamera: true, manufacturer: "D-Link" };
    }
    if (www.includes("foscam") || server.includes("foscam")) {
      return { isCamera: true, manufacturer: "Foscam" };
    }
    if (www.includes("axis") || server.includes("axis")) {
      return { isCamera: true, manufacturer: "Axis" };
    }
    if (www.includes("hikvision") || www.includes("isapi") || server.includes("hikvision") || server.includes("app-webs")) {
      return { isCamera: true, manufacturer: "Hikvision" };
    }
    if (www.includes("dahua") || server.includes("dh_web") || server.includes("dahua")) {
      return { isCamera: true, manufacturer: "Dahua" };
    }
    if (www.includes("instar") || /^in-\d{4}/i.test(realm)) {
      return { isCamera: true, manufacturer: "Instar", model: /^in-\d{4}/i.test(realm) ? realm : undefined };
    }
    if (www.includes("edimax") || /^ic-\d{4}/i.test(realm)) {
      return { isCamera: true, manufacturer: "Edimax" };
    }
    if (www.includes("vivotek") || server.includes("vivotek")) {
      return { isCamera: true, manufacturer: "Vivotek" };
    }
    if (www.includes("mobotix") || server.includes("mobotix")) {
      return { isCamera: true, manufacturer: "Mobotix" };
    }
    if (www.includes("trendnet") || /^tv-ip/i.test(realm)) {
      return { isCamera: true, manufacturer: "TRENDnet" };
    }
    if (www.includes("reolink") || server.includes("reolink")) {
      return { isCamera: true, manufacturer: "Reolink" };
    }
    if (www.includes("panasonic") || server.includes("panasonic")) {
      return { isCamera: true, manufacturer: "Panasonic" };
    }
    if (
      www.includes("ip camera") ||
      www.includes("network camera") ||
      www.includes("netcam") ||
      www.includes("ipcam") ||
      www.includes("netwave") ||
      www.includes("wanscam") ||
      www.includes("wansview") ||
      www.includes("7links") ||
      server.includes("alphapd") ||
      server.includes("uc-httpd") ||
      server.includes("ipcamera") ||
      server.includes("netwave") ||
      server.includes("goahead-webs") ||
      server.includes("boa/") ||
      server.includes("mini_httpd")
    ) {
      return { isCamera: true };
    }

    // Check small HTML title if 200 OK (e.g. unauthenticated login frameset on D-Link DCS / Foscam / Axis / Instar / Xiongmai)
    if (res.ok) {
      const cType = (res.headers.get("content-type") ?? "").toLowerCase();
      if (cType.includes("text/html")) {
        const reader = res.body?.getReader();
        if (reader) {
          const { value } = await reader.read();
          await reader.cancel().catch(() => {});
          if (value) {
            const snippet = Buffer.from(value.slice(0, 4096)).toString("utf8");
            const dcsMatch = /\b(DCS-[0-9A-Z]{3,8})\b/i.exec(snippet);
            if (dcsMatch) {
              return { isCamera: true, manufacturer: "D-Link", model: dcsMatch[1].toUpperCase() };
            }
            const lower = snippet.toLowerCase();
            if (
              lower.includes("<title>network camera") ||
              lower.includes("<title>ip camera") ||
              lower.includes("<title>ipcam") ||
              lower.includes("<title>netcam") ||
              lower.includes("<title>net surveillance") ||
              lower.includes("d-link internet camera") ||
              lower.includes("wireless internet camera") ||
              lower.includes("webviewer for") ||
              lower.includes("instar ip") ||
              lower.includes("foscam") ||
              lower.includes("reolink") ||
              lower.includes("/video/mjpg.cgi") ||
              lower.includes("/image/jpeg.cgi") ||
              lower.includes("/videostream.cgi") ||
              lower.includes("/snapshot.cgi")
            ) {
              return {
                isCamera: true,
                manufacturer: lower.includes("d-link")
                  ? "D-Link"
                  : lower.includes("foscam")
                  ? "Foscam"
                  : lower.includes("instar")
                  ? "Instar"
                  : lower.includes("reolink")
                  ? "Reolink"
                  : undefined
              };
            }
          }
        }
      } else {
        await res.body?.cancel().catch(() => {});
      }
    } else {
      await res.body?.cancel().catch(() => {});
    }
    return { isCamera: false };
  } catch {
    return { isCamera: false };
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener("abort", onAbort);
  }
}
