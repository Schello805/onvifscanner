const { PrismaClient } = require('@prisma/client');
const net = require('net');
const { OnvifEventManager } = require('./onvif-events');
const { MotionRecorder, BUFFER_SEGMENT_SECONDS, RECORDING_COMPLETE_COMMAND, motionBufferDirectory, motionBufferRecordPattern } = require('./motion-recorder');
const { sendCameraNotification } = require('./ntfy');
const { ObjectDetector } = require('./object-detector');
const { mediaSourceConfig } = require('./legacy-rtsp-source');
const { runStorageIO } = require('./storage-io');
const { sampleLoad, getLoadState } = require('./load-governor');
const { recordMotionDecision } = require('./operational-state');
const { motionDetectionGeometry } = require('./event-geometry');
const { createRecordingWatchdog } = require('./recording-watchdog');
const recordingWatchdog = createRecordingWatchdog();
const storageObserver = require('./storage-observer').createStorageObserver();
const lastAnalysisAt = new Map();
let analysisCursor = 0;
const { readLicensePlates } = require('./license-plate-reader');
const { findKnownEntity, touchKnownEntity } = require('./known-entities');
const { matchKnownPersons } = require('./face-recognizer');
const { isMotionScheduleActive } = require('./motion-schedule');
const { effectiveRecordingMode } = require('./recording-policy');
const {
  confirmMotionAlert,
} = require('./object-detection-policy');
const {
  annotateDetectedObjects,
  extractMotionBoundingBox,
  saveSnapshotFile,
  deleteSnapshotFile,
} = require('./image-annotator');
const {
  motionMonitoringRequested,
  requiresServerMotionValidation,
  motionCooldownSeconds,
  shouldAcceptExternalMotion,
} = require('./motion-policy');
const { decryptSecret, getInternalWorkerToken } = require('./security');
const { clampCameraSensitivities } = require('./reset-sensitivity');

const prisma = new PrismaClient();
const onvifEvents = new OnvifEventManager(prisma);
const motionRecorder = new MotionRecorder(prisma);
const objectDetector = new ObjectDetector();
const appPort = process.env.PORT || '3000';
const appBaseUrl = `http://127.0.0.1:${appPort}`;
const thumbnailBaseUrl = process.env.MONITOR_THUMBNAIL_BASE_URL || appBaseUrl;
const motionDetectionEnabled = process.env.ENABLE_MOTION_DETECTION !== 'false';
const motionDetectionIntervalMs = Math.max(3_000, Number(process.env.MOTION_DETECTION_INTERVAL_MS) || 5_000);
const motionDetectionConcurrency = Math.max(1, Math.min(4, Number(process.env.MOTION_DETECTION_CONCURRENCY) || 2));
const motionPixelThreshold = Math.max(8, Math.min(80, Number(process.env.MOTION_PIXEL_THRESHOLD) || 18));
const motionAreaThreshold = Math.max(0.002, Math.min(0.5, Number(process.env.MOTION_AREA_THRESHOLD) || 0.01));
const motionMeanThreshold = Math.max(0.5, Math.min(30, Number(process.env.MOTION_MEAN_THRESHOLD) || 1));
const motionConfirmationFrames = Math.max(1, Math.min(4, Number(process.env.MOTION_CONFIRMATION_FRAMES) || 2));
const motionSourceWidth = Math.max(256, Math.min(1280, Number(process.env.MOTION_SOURCE_WIDTH) || 768));
const motionAnalysisWidth = Math.max(160, Math.min(512, Number(process.env.MOTION_ANALYSIS_WIDTH) || 192));
const motionAnalysisHeight = Math.round(motionAnalysisWidth * 9 / 16);
const autoDiscoveryEnabled = process.env.ENABLE_AUTO_DISCOVERY === 'true';
const monitorIntervalMs = Math.max(30_000, Number(process.env.MONITOR_INTERVAL_MS) || 60_000);
let isMonitoring = false;
let cycleRunning = false;
const motionFrames = new Map();
const motionFailureLogTimes = new Map();
const cameraMotionSessions = new Map();
const cameraMotionConsecutiveErrors = new Map();
const cameraSnapshotBackoffUntil = new Map();
let motionDetectionCycleRunning = false;
const monitorTimers = [];
let legacyRecordingModesMigrated = false;
let motionSensitivityDefaultsMigrated = false;
const lastEventCleanupTimes = new Map();

async function pruneOldCameraEvents(prismaClient, cameraId, maxKeep = 500) {
  const now = Date.now();
  const lastRun = lastEventCleanupTimes.get(cameraId) || 0;
  if (now - lastRun < 10 * 60_000) return;
  lastEventCleanupTimes.set(cameraId, now);
  try {
    const oldEvents = await prismaClient.alarmLog.findMany({
      where: { cameraId },
      orderBy: { timestamp: 'desc' },
      skip: maxKeep,
      select: { id: true, imageUrl: true },
    });
    if (oldEvents.length) {
      for (const oldEv of oldEvents) {
        if (oldEv.imageUrl) {
          void deleteSnapshotFile(oldEv.imageUrl);
        }
      }
      await prismaClient.alarmLog.deleteMany({ where: { id: { in: oldEvents.map((event) => event.id) } } });
    }
  } catch (err) {
    console.warn(`[Event Cleanup] Warning for camera ${cameraId}:`, err?.message || err);
  }
}

function selectMainstreamForRecording(streamUris) {
  const streams = (streamUris || []).filter((u) => typeof u === 'string' && /^rtsps?:\/\//i.test(u));
  if (!streams.length) return null;
  // If the first stream is an ONVIF-discovered Xiongmai/Sofia `.sdp` URL (e.g. /user=..._channel=0_stream=0.sdp),
  // prefer the stream=0 (main) or first `.sdp` entry instead of letting generic Reolink fallback paths (/h264Preview_01_main) hijack it!
  const sdpStreams = streams.filter((u) => /\.sdp(\?|$)/i.test(u));
  if (sdpStreams.length > 0 && streams.indexOf(sdpStreams[0]) === 0) {
    const sdpMain = sdpStreams.find((u) => /stream=0\.sdp/i.test(u));
    return sdpMain || sdpStreams[0];
  }
  const main = streams.find((u) => /main(stream|_|\/)?|101|subtype=0|stream1|profile_?1|channel=?1|\/11(\?|$)|\/ch00_0|\/av_stream\/ch0|first/i.test(u));
  return main || streams[0];
}

function prioritizeUrisForAnalysis(snapshotUris, streamUris) {
  const snapshots = (snapshotUris || []).filter((u) => typeof u === 'string' && u);
  const streams = (streamUris || []).filter((u) => typeof u === 'string' && u);

  // Substream has top priority for video analysis to save CPU
  const sub = streams.find((u) => /sub(stream|_|\/)?|102|subtype=1|stream2|profile2|channel=?2|second/i.test(u))
    || (streams.length > 1 ? streams[1] : null);
  const main = streams.find((u) => /main(stream|_|\/)?|101|subtype=0|stream1|profile1|channel=?1|first/i.test(u))
    || streams[0];

  const orderedStreams = [sub, main, ...streams].filter(Boolean);
  const uniqueStreams = Array.from(new Set(orderedStreams));
  return [...snapshots, ...uniqueStreams];
}

function parseMotionIgnoreRegions(value) {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((region) => region
      && Number.isFinite(Number(region.x))
      && Number.isFinite(Number(region.y))
      && Number(region.width) > 0
      && Number(region.height) > 0
    ).map((region) => ({
      x: Math.min(1, Math.max(0, Number(region.x))),
      y: Math.min(1, Math.max(0, Number(region.y))),
      width: Math.min(1, Math.max(0, Number(region.width))),
      height: Math.min(1, Math.max(0, Number(region.height))),
    }));
  } catch {
    return [];
  }
}

function buildActivePixelMask(width, height, ignoreRegions) {
  const pixelCount = width * height;
  if (!ignoreRegions.length) return { activeMask: null, activePixelCount: pixelCount };
  const activeMask = new Uint8Array(pixelCount);
  activeMask.fill(1);
  let activePixelCount = pixelCount;
  for (const region of ignoreRegions) {
    const startX = Math.max(0, Math.floor(region.x * width));
    const endX = Math.min(width, Math.ceil((region.x + region.width) * width));
    const startY = Math.max(0, Math.floor(region.y * height));
    const endY = Math.min(height, Math.ceil((region.y + region.height) * height));
    for (let y = startY; y < endY; y += 1) {
      for (let x = startX; x < endX; x += 1) {
        const index = y * width + x;
        if (activeMask[index]) {
          activeMask[index] = 0;
          activePixelCount -= 1;
        }
      }
    }
  }
  return { activeMask, activePixelCount };
}

async function mapWithConcurrency(items, concurrency, task) {
  let nextIndex = 0;
  const results = new Array(items.length);
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await task(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function extractCandidatePorts(cam) {
  const ports = [];
  const addPort = (p) => {
    const num = Number(p);
    if (Number.isInteger(num) && num > 0 && num <= 65535 && num !== 9997 && num !== 3000 && !ports.includes(num)) {
      ports.push(num);
    }
  };
  for (const field of [cam.streamUris, cam.snapshotUris]) {
    if (!field) continue;
    try {
      const list = JSON.parse(field);
      if (Array.isArray(list)) {
        for (const raw of list) {
          if (typeof raw !== 'string') continue;
          try {
            const u = new URL(raw);
            if (u.port) {
              addPort(u.port);
            } else if (u.protocol === 'rtsp:' || u.protocol === 'rtsps:') {
              addPort(554);
            } else if (u.protocol === 'https:') {
              addPort(443);
            } else if (u.protocol === 'http:') {
              addPort(80);
            }
          } catch {
            // ignore invalid URL entries
          }
        }
      }
    } catch {
      // ignore invalid JSON
    }
  }
  for (const fallback of [554, 80, 2020, 8000, 8080, 8899, 8554]) {
    addPort(fallback);
  }
  return ports;
}

async function pingCamera(ip, port = 554, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => {
      resolve(false);
    });
    socket.connect(port, ip);
  });
}

async function checkCameraReachable(cam) {
  const ports = extractCandidatePorts(cam);
  // Check primary configured ports first (fast path)
  for (const port of ports.slice(0, 2)) {
    if (await pingCamera(cam.ip, port, 2000)) return true;
  }
  // Probe remaining candidate/ONVIF ports in parallel so unreachable cameras don't stall the cycle
  const remaining = ports.slice(2, 7);
  if (!remaining.length) return false;
  const results = await Promise.all(remaining.map((port) => pingCamera(cam.ip, port, 1500)));
  return results.some(Boolean);
}

async function runMonitorCycle() {
  if (cycleRunning) {
    console.warn('Monitor cycle skipped because the previous cycle is still running.');
    return;
  }
  cycleRunning = true;
  try {
    if (!legacyRecordingModesMigrated) {
      await prisma.camera.updateMany({
        where: { recordEnabled: true, recordMode: { in: ['off', 'motion', 'scheduled_motion'] } },
        data: { recordMode: 'continuous' },
      });
      await prisma.camera.updateMany({
        where: { recordMode: 'motion' },
        data: { recordMode: 'continuous' },
      });
      legacyRecordingModesMigrated = true;
    }
    if (!motionSensitivityDefaultsMigrated) {
      motionSensitivityDefaultsMigrated = true;
      try {
        await clampCameraSensitivities(prisma);
      } catch (err) {
        console.warn('[Safety Clamp] Fehler beim Clampen:', err?.message || err);
      }
    }
    const cameras = await prisma.camera.findMany({
      include: { status: true, storageTarget: true },
    });
    const cameraChecks = await mapWithConcurrency(cameras, 8, async (cam) => {
      const isOnline = await checkCameraReachable(cam);
      return { cam, isOnline };
    });

    for (const { cam, isOnline } of cameraChecks) {
      const status = cam.status;
      
      let failures = status ? status.pingFailures : 0;
      if (isOnline) {
        failures = 0;
      } else {
        failures += 1;
      }
      
      const newStatus = isOnline || failures < 3; // Consider offline after 3 consecutive failures

      const statusChanged = Boolean(status && status.isOnline !== newStatus);
      const initialOnlineStatus = !status && isOnline;
      const statusTimestamp = new Date();
      const operations = [
        prisma.deviceStatus.upsert({
          where: { cameraId: cam.id },
          update: {
            isOnline: newStatus,
            lastSeen: isOnline ? statusTimestamp : undefined,
            pingFailures: failures,
          },
          create: {
            cameraId: cam.id,
            isOnline: newStatus,
            lastSeen: isOnline ? statusTimestamp : new Date(0),
            pingFailures: failures,
          }
        }),
      ];
      if (statusChanged || initialOnlineStatus) {
        operations.push(prisma.cameraStatusLog.create({
          data: {
            cameraId: cam.id,
            status: newStatus ? 'online' : 'offline',
            timestamp: statusTimestamp,
          },
        }));
      }
      await prisma.$transaction(operations);

      if (statusChanged) {
        console.log(`[Camera Status] ${cam.name}: ${newStatus ? 'wieder online' : 'offline'}.`);
        void sendCameraNotification(
          prisma,
          cam,
          newStatus ? 'Kamera ist wieder online' : 'Kamera ist offline',
          {
            force: true,
            statusNotification: true,
            includeImage: false,
            title: newStatus ? 'ONVIFscanner: Kamera online' : 'ONVIFscanner: Kamera offline',
            priority: newStatus ? 'default' : 'high',
            tags: newStatus ? 'white_check_mark,video_camera' : 'warning,video_camera',
          },
        );
      }
      if (statusChanged || initialOnlineStatus) {
        const oldStatusLogs = await prisma.cameraStatusLog.findMany({
          where: { cameraId: cam.id },
          orderBy: { timestamp: 'desc' },
          skip: 500,
          select: { id: true },
        });
        if (oldStatusLogs.length) {
          await prisma.cameraStatusLog.deleteMany({ where: { id: { in: oldStatusLogs.map((entry) => entry.id) } } });
        }
      }
    }

    // Phase 3: Sync to MediaMTX
    await syncMediaMtxPaths(cameras);

    // Phase 4: Sync ONVIF Event Pull workers (low resource, event-driven)
    try {
      void onvifEvents.syncCameras(cameras.filter((camera) =>
        Boolean(camera.ip)
        && motionMonitoringRequested(camera)
        && !requiresServerMotionValidation(camera)
      ));
    } catch (e) {
      // quiet
    }

  } catch (e) {
    console.error("Monitor Cycle Error:", e);
  } finally {
    cycleRunning = false;
  }
}

async function runMotionDetection() {
  if (!motionDetectionEnabled || motionDetectionCycleRunning) return;
  motionDetectionCycleRunning = true;
  try {
    const cameras = await prisma.camera.findMany({
      where: {
        OR: [
          { recordEnabled: true },
          { notificationsEnabled: true },
        ],
      },
      include: { status: true },
      orderBy: { sortOrder: 'asc' },
    });

    const load = await sampleLoad();
    const now = Date.now();
    const rotated = cameras.slice(analysisCursor).concat(cameras.slice(0, analysisCursor));
    analysisCursor = cameras.length ? (analysisCursor + 1) % cameras.length : 0;
    const due = rotated.filter(camera => now - (lastAnalysisAt.get(camera.id) || 0) >= motionDetectionIntervalMs * load.analysisFactor);
    await mapWithConcurrency(due, load.optionalWork && !require('./recording-pressure').underPressure() ? motionDetectionConcurrency : 1, async camera => {
      if (now - (lastAnalysisAt.get(camera.id) || now) > 30000) motionFrames.delete(camera.id);
      lastAnalysisAt.set(camera.id, now);
      await detectCameraMotion(camera);
    });
    const activeIds = new Set(cameras.map((camera) => camera.id));
    for (const cameraId of motionFrames.keys()) {
      if (!activeIds.has(cameraId)) motionFrames.delete(cameraId);
    }
    for (const cameraId of lastAnalysisAt.keys()) if (!activeIds.has(cameraId)) lastAnalysisAt.delete(cameraId);
  } catch (error) {
    console.error('[Motion Detection] Zyklus fehlgeschlagen:', error);
  } finally {
    motionDetectionCycleRunning = false;
  }
}

async function fetchMotionEventImage(cam, uris, options = {}) {
  const highRes = Boolean(options.highRes);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), highRes ? 8_000 : 6_000);
  try {
    const size = highRes ? Math.max(1600, Math.min(2560, motionSourceWidth * 2)) : motionSourceWidth;
    const quality = highRes ? 90 : 82;
    const timeoutMs = highRes ? 5_000 : 3_500;
    const response = await fetch(`${thumbnailBaseUrl}/api/thumbnail`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-worker': 'true',
        'x-internal-worker-token': getInternalWorkerToken(),
      },
      body: JSON.stringify({
        urls: uris,
        size,
        quality,
        timeoutMs,
        fastAuth: true,
        fresh: highRes,
        preferCaptured: !highRes,
        cameraId: cam.id,
        credentials: cam.username ? { username: cam.username, password: decryptSecret(cam.password) } : undefined,
      }),
      signal: controller.signal,
    });
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !contentType.toLowerCase().startsWith('image/')) return null;
    return Buffer.from(await response.arrayBuffer());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let cachedGlobalSettings = null;
let lastSettingsFetchAt = 0;

async function getCachedGlobalSettings() {
  const now = Date.now();
  if (!cachedGlobalSettings || now - lastSettingsFetchAt > 10_000) {
    try {
      cachedGlobalSettings = await prisma.settings.findUnique({ where: { id: 'default' } });
      lastSettingsFetchAt = now;
    } catch {
      // quiet
    }
  }
  return cachedGlobalSettings;
}

async function notifyConfirmedMotion(cam, alarmId, image, ignoreRegions, evidence) {
  const alert = await confirmMotionAlert(objectDetector, image, cam, ignoreRegions, evidence);
  if (!alert) return;
  const current = await prisma.camera.findUnique({ where: { id: cam.id } });
  if (!current?.notificationsEnabled || !current.objectDetectionEnabled ||
      current.objectDetectionClasses !== cam.objectDetectionClasses ||
      current.objectMinConfidence !== cam.objectMinConfidence ||
      current.motionIgnoreRegions !== cam.motionIgnoreRegions) return;
  await prisma.alarmLog.update({
    where: { id: alarmId },
    data: { message: alert.message, objectClasses: JSON.stringify(alert.classes) },
  });
  const annotated = await annotateDetectedObjects(image, alert.detections, {
    sourceWidth: alert.sourceWidth, sourceHeight: alert.sourceHeight, ignoreRegions,
  });
  await sendCameraNotification(prisma, current, alert.message, { imageBuffer: annotated, contentType: 'image/jpeg' });
}

async function detectCameraMotion(cam) {
  const decision = (outcome, reason, detail, metrics = {}) => recordMotionDecision(cam, { outcome, reason, detail, ...metrics });
  if (cam.status && !cam.status.isOnline) {
    decision('skipped', 'offline', 'Kamera ist offline; keine Bildanalyse.');
    motionFrames.delete(cam.id);
    return;
  }
  if (!motionMonitoringRequested(cam)) {
    decision('skipped', 'policy', 'Analyse ist ausgeschaltet oder außerhalb des Aufnahme-/Benachrichtigungszeitfensters.');
    motionFrames.delete(cam.id);
    return;
  }

  // If native ONVIF motion events are healthy and active and no server-side validation is required,
  // we do not need to burn CPU running software pixel comparison.
  if (effectiveRecordingMode(cam) !== 'motion' && cam.motionEventSource === 'onvif' && cam.motionEventState === 'active' && shouldAcceptExternalMotion(cam)) {
    decision('skipped', 'native_source', 'Kamera liefert native Ereignisse; kein zusätzlicher Pixelvergleich erforderlich.');
    motionFrames.delete(cam.id);
    return;
  }

  // Backoff check: if this camera repeatedly failed snapshot/ffmpeg extraction, pause requests to save CPU
  const backoffUntil = cameraSnapshotBackoffUntil.get(cam.id) || 0;
  if (Date.now() < backoffUntil) {
    decision('skipped', 'backoff', 'Bildquelle wiederholt fehlgeschlagen; erneute Prüfung nach Abkühlzeit.');
    return;
  }

  const globalSettings = await getCachedGlobalSettings();
  const globalMinAreaPercent = globalSettings?.motionMinAreaPercent != null ? Number(globalSettings.motionMinAreaPercent) : 1.5;
  const cameraMinAreaPercent = cam.motionMinAreaPercent != null ? Number(cam.motionMinAreaPercent) : globalMinAreaPercent;
  const configuredAreaThreshold = Math.max(0.002, Math.min(0.5, cameraMinAreaPercent / 100));

  const globalPixelThreshold = globalSettings?.motionPixelThreshold != null ? Number(globalSettings.motionPixelThreshold) : motionPixelThreshold;

  const ignoreRegions = parseMotionIgnoreRegions(cam.motionIgnoreRegions);
  const maskKey = JSON.stringify(ignoreRegions);

  let snapshotUris = [];
  let streamUris = [];
  try { snapshotUris = JSON.parse(cam.snapshotUris); } catch {}
  try { streamUris = JSON.parse(cam.streamUris); } catch {}
  const uris = prioritizeUrisForAnalysis(snapshotUris, streamUris);
  if (!uris.length) { decision('skipped', 'no_source', 'Keine Bild- oder Stream-URL konfiguriert.'); return; }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    const response = await fetch(`${thumbnailBaseUrl}/api/thumbnail`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-worker': 'true',
        'x-internal-worker-token': getInternalWorkerToken(),
      },
      body: JSON.stringify({
        urls: uris,
        size: motionAnalysisWidth,
        height: motionAnalysisHeight,
        output: 'gray',
        timeoutMs: 2_500,
        fastAuth: true,
        fresh: true,
        cameraId: cam.id,
        credentials: cam.username ? { username: cam.username, password: decryptSecret(cam.password) } : undefined,
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || contentType.includes('application/json')) {
      const errJson = await response.json().catch(() => null);
      throw new Error(errJson?.error || `Snapshot HTTP ${response.status}`);
    }

    const pixels = Buffer.from(await response.arrayBuffer());
    const info = {
      width: Number(response.headers.get('x-image-width')) || motionAnalysisWidth,
      height: Number(response.headers.get('x-image-height')) || motionAnalysisHeight,
      channels: 1,
    };
    if (pixels.length !== info.width * info.height) {
      throw new Error(`Ungültiges Analysebild (${pixels.length} statt ${info.width * info.height} Bytes)`);
    }

    const previous = motionFrames.get(cam.id);
    if (!previous || previous.pixels.length !== pixels.length || previous.maskKey !== maskKey) {
      const mask = buildActivePixelMask(info.width, info.height, ignoreRegions);
      motionFrames.set(cam.id, { pixels, noiseArea: 0, noiseMean: 0, maskKey, ...mask });
      return;
    }

    let signedDifferenceSum = 0;
    const channels = Math.max(1, info.channels || 1);
    const activePixelCount = previous.activePixelCount ?? Math.floor(pixels.length / channels);
    const isSingleChannel = channels === 1;
    const prevPixels = previous.pixels;
    const activeMask = previous.activeMask;

    for (let index = 0; index < pixels.length; index += channels) {
      const pixelIndex = isSingleChannel ? index : Math.floor(index / channels);
      if (activeMask && !activeMask[pixelIndex]) continue;
      signedDifferenceSum += pixels[index] - prevPixels[index];
    }
    const globalBrightnessShift = activePixelCount > 0 ? signedDifferenceSum / activePixelCount : 0;

    // Reject sudden scene-wide lighting or camera auto-exposure changes
    if (Math.abs(globalBrightnessShift) >= 16) {
      decision('rejected', 'lighting', 'Szenenweite Helligkeitsänderung statt lokaler Bewegung.', { brightnessShift: globalBrightnessShift });
      motionFrames.set(cam.id, {
        pixels,
        noiseArea: previous.noiseArea * 0.7 + 0.05,
        noiseMean: previous.noiseMean * 0.7 + 1.0,
        maskKey,
        activeMask: previous.activeMask,
        activePixelCount,
        confirmationCount: 0,
      });
      return;
    }

    let changedPixels = 0;
    let differenceSum = 0;
    const changedPixelMap = new Uint8Array(info.width * info.height);
    const configuredSensitivity = cam.motionScheduleEnabled && isMotionScheduleActive(cam)
      ? cam.motionScheduleSensitivity
      : cam.motionSensitivity;
    const sensitivity = Math.min(90, Math.max(1, Number(configuredSensitivity) || 75));
    const sensitivityFactor = Math.max(0.6, 1.5 - sensitivity / 100);
    const effectivePixelThreshold = Math.max(10, Math.round(globalPixelThreshold * sensitivityFactor));
    for (let index = 0; index < pixels.length; index += channels) {
      const pixelIndex = isSingleChannel ? index : Math.floor(index / channels);
      if (activeMask && !activeMask[pixelIndex]) continue;
      const difference = Math.abs((pixels[index] - prevPixels[index]) - globalBrightnessShift);
      differenceSum += difference;
      if (difference >= effectivePixelThreshold) {
        changedPixels += 1;
        changedPixelMap[pixelIndex] = 1;
      }
    }
    if (activePixelCount === 0) {
      decision('rejected', 'masked', 'Alle Bildbereiche sind maskiert; keine aktive Analysefläche.', { maskedPercent: 100 });
      motionFrames.set(cam.id, {
        pixels,
        noiseArea: 0,
        noiseMean: 0,
        maskKey,
        activeMask: previous.activeMask,
        activePixelCount,
        confirmationCount: 0,
      });
      return;
    }
    const changedArea = changedPixels / activePixelCount;
    const meanDifference = differenceSum / activePixelCount;
    const requiredArea = Math.max(
      configuredAreaThreshold * 0.75,
      Math.max(configuredAreaThreshold, previous.noiseArea * 3 + 0.005) * sensitivityFactor
    );
    const requiredMean = Math.max(0.8, Math.max(motionMeanThreshold, previous.noiseMean * 2.5 + 0.5) * sensitivityFactor);
    const movementDetected = changedArea >= requiredArea && meanDifference >= requiredMean;
    const metrics = { changedArea, requiredArea, meanDifference, requiredMean, sensitivity, maskedPercent: Math.round(100 * (1 - activePixelCount / (info.width * info.height))) };

    const checkedAt = new Date();
    const now = checkedAt.getTime();
    const cooldownSeconds = motionCooldownSeconds(cam);
    const cooldownMs = cooldownSeconds * 1000;
    const existingSession = cameraMotionSessions.get(cam.id);

    if (!movementDetected) {
      decision('rejected', 'below_threshold', changedArea < requiredArea ? 'Veränderte Fläche liegt unter der erforderlichen Schwelle.' : 'Durchschnittliche Bildänderung liegt unter der Schwelle.', metrics);
      if (existingSession && (now - existingSession.lastMotionSeenAt >= cooldownMs)) {
        // Quiet duration has elapsed; conclude and reset motion session
        cameraMotionSessions.delete(cam.id);
      }
      motionFrames.set(cam.id, {
        pixels,
        noiseArea: previous.noiseArea * 0.85 + changedArea * 0.15,
        noiseMean: previous.noiseMean * 0.85 + meanDifference * 0.15,
        maskKey,
        activeMask: previous.activeMask,
        activePixelCount,
        confirmationCount: 0,
      });
      const healthUpdateDue = cam.motionEventSource !== 'snapshot'
        || cam.motionEventState !== 'active'
        || !cam.motionEventCheckedAt
        || checkedAt.getTime() - cam.motionEventCheckedAt.getTime() >= 60_000;
      if (healthUpdateDue) {
        await prisma.camera.update({
          where: { id: cam.id },
          data: {
            motionEventState: 'active',
            motionEventSource: 'snapshot',
            motionEventCheckedAt: checkedAt,
            motionEventLastError: null,
          },
        });
      }
      return;
    }

    const confirmationCount = (previous.confirmationCount || 0) + 1;
    const isDistinctMotion = (changedArea >= requiredArea * 1.3 && meanDifference >= Math.max(1.2, requiredMean * 1.2))
      || (changedArea >= configuredAreaThreshold * 2.5);
    const requiredConfirmations = isDistinctMotion ? 1 : Math.max(2, motionConfirmationFrames);
    if (confirmationCount < requiredConfirmations) {
      decision('waiting', 'confirmation', 'Bewegungskandidat wartet auf weitere Bestätigung.', { ...metrics, confirmations: confirmationCount, requiredConfirmations });
      motionFrames.set(cam.id, {
        pixels,
        noiseArea: previous.noiseArea,
        noiseMean: previous.noiseMean,
        maskKey,
        activeMask: previous.activeMask,
        activePixelCount,
        confirmationCount,
      });
      return;
    }
    motionFrames.set(cam.id, {
      pixels,
      noiseArea: previous.noiseArea,
      noiseMean: previous.noiseMean,
      maskKey,
      activeMask: previous.activeMask,
      activePixelCount,
      confirmationCount: 0,
    });

    if (effectiveRecordingMode(cam, checkedAt) === 'motion') {
      await prisma.camera.updateMany({
        where: { id: cam.id, OR: [{motionEventLastSeen:null}, {motionEventLastSeen:{lt:checkedAt}}] },
        data: { motionEventLastSeen: checkedAt },
      });
    }
    const maxSessionDurationMs = 10 * 60 * 1000;
    if (existingSession) {
      const isWithinCooldown = (now - existingSession.lastMotionSeenAt) < cooldownMs;
      const isWithinMaxSession = (now - existingSession.lastNotifiedAt) < maxSessionDurationMs;
      if (isWithinCooldown && isWithinMaxSession) {
        decision('rejected', 'cooldown', 'Fortsetzung eines bereits gemeldeten Ereignisses; keine zusätzliche Benachrichtigung.', metrics);
        // Continuous motion within cooldown: extend lastMotionSeenAt, do not spam notifications
        existingSession.lastMotionSeenAt = now;
        motionFrames.set(cam.id, {
          pixels,
          noiseArea: previous.noiseArea * 0.9 + changedArea * 0.1,
          noiseMean: previous.noiseMean * 0.9 + meanDifference * 0.1,
          maskKey,
          activeMask: previous.activeMask,
          activePixelCount,
          confirmationCount: 0,
        });
        return;
      }
    }

    const recentEvent = await prisma.alarmLog.findFirst({
      where: {
        cameraId: cam.id,
        timestamp: { gte: new Date(now - cooldownMs) },
      },
      select: { id: true, timestamp: true },
    });
    if (recentEvent) {
      decision('rejected', 'cooldown', 'Ein Ereignis im gleichen Cooldown wurde bereits gespeichert.', metrics);
      cameraMotionSessions.set(cam.id, {
        lastNotifiedAt: recentEvent.timestamp ? recentEvent.timestamp.getTime() : now,
        lastMotionSeenAt: now,
      });
      motionFrames.set(cam.id, {
        pixels,
        noiseArea: previous.noiseArea * 0.9 + changedArea * 0.1,
        noiseMean: previous.noiseMean * 0.9 + meanDifference * 0.1,
        maskKey,
        activeMask: previous.activeMask,
        activePixelCount,
        confirmationCount: 0,
      });
      return;
    }

    const eventMessage = ignoreRegions.length > 0
      ? 'Bewegung erkannt (mit Maske)'
      : 'Bewegung erkannt';
    let eventImage = null;
    if (getLoadState().optionalWork) {
      try {
        eventImage = await fetchMotionEventImage(cam, uris, { highRes: false });
      } catch {
        // quiet
      }
    }

    let snapshotUrl = null;
    const alarmId = `alm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    cameraMotionSessions.set(cam.id, {
      lastNotifiedAt: checkedAt.getTime(),
      lastMotionSeenAt: checkedAt.getTime(),
    });

    const motionBbox = extractMotionBoundingBox(changedPixelMap, info.width, info.height);
    const motionGeometry = motionBbox ? motionDetectionGeometry(motionBbox, info.width, info.height) : null;
    let finalNotificationImage = eventImage;
    if (eventImage && (motionBbox || ignoreRegions.length)) {
      try {
        finalNotificationImage = await annotateDetectedObjects(
          eventImage,
          motionBbox ? [{ className: 'Bewegung', score: null, bbox: motionBbox }] : [],
          { sourceWidth: info.width, sourceHeight: info.height, ignoreRegions }
        );
      } catch (err) {
        console.warn(`[Image Annotator] ${cam.name}: ${err?.message || err}`);
      }
    }

    if (finalNotificationImage) {
      try {
        snapshotUrl = await saveSnapshotFile(finalNotificationImage, alarmId);
      } catch {
        // quiet
      }
    }

    await prisma.alarmLog.create({
      data: {
        id: alarmId,
        cameraId: cam.id,
        message: eventMessage,
        timestamp: checkedAt,
        imageUrl: snapshotUrl,
        objectClasses: null,
        objectDetections: motionGeometry ? JSON.stringify([motionGeometry]) : null,
        licensePlates: null,
      },
    });
    decision('accepted', 'confirmed', 'Schwellen und Bestätigungsregel erfüllt; Ereignis gespeichert.', { ...metrics, confirmations: confirmationCount, requiredConfirmations, imageUrl: snapshotUrl || undefined, bbox: motionBbox, maskCount: ignoreRegions.length });
    if (cam.notificationsEnabled && cam.objectDetectionEnabled) {
      if (eventImage) {
        void notifyConfirmedMotion(cam, alarmId, eventImage, ignoreRegions, {
          width: info.width, height: info.height, changedPixels: changedPixelMap,
        }).catch(error => console.warn('[Objektfilter]', cam.name, error.message));
      } else {
        console.warn('[Objektfilter]', cam.name, 'Kein Analysebild verfügbar; keine Push-Meldung.');
      }
    } else if (cam.notificationsEnabled) {
      await sendCameraNotification(
        prisma,
        cam,
        eventMessage,
        finalNotificationImage ? { imageBuffer: finalNotificationImage, contentType: 'image/jpeg' } : { includeImage: false },
      );
    }
    console.log(`[Motion Detection] ${cam.name}: ${eventMessage} (Fläche ${(changedArea * 100).toFixed(1)}% / Min ${(requiredArea * 100).toFixed(1)}%, Differenz ${meanDifference.toFixed(1)}).`);
    void pruneOldCameraEvents(prisma, cam.id);
    await prisma.camera.update({
      where: { id: cam.id },
      data: {
        motionEventState: 'active',
        motionEventSource: 'snapshot',
        motionEventLastSeen: effectiveRecordingMode(cam, checkedAt) === 'motion' ? undefined : checkedAt,
        motionEventCheckedAt: checkedAt,
        motionEventLastError: null,
      },
    });
    cameraMotionConsecutiveErrors.delete(cam.id);
    cameraSnapshotBackoffUntil.delete(cam.id);
  } catch (error) {
    decision('skipped', 'analysis_error', String(error?.message || error).slice(0, 240));
    const errorCount = (cameraMotionConsecutiveErrors.get(cam.id) || 0) + 1;
    cameraMotionConsecutiveErrors.set(cam.id, errorCount);
    // Exponential backoff to avoid hammering the camera / spawning ffmpeg on every cycle (10s, 20s, 40s, 60s)
    const backoffSeconds = Math.min(60, 10 * Math.pow(2, Math.min(errorCount - 1, 3)));
    cameraSnapshotBackoffUntil.set(cam.id, Date.now() + backoffSeconds * 1000);
    // Only wipe baseline frame after multiple consecutive errors to tolerate transient network drops
    if (errorCount >= 3) {
      motionFrames.delete(cam.id);
    }
    const now = Date.now();
    const lastLogged = motionFailureLogTimes.get(cam.id) || 0;
    if (now - lastLogged > 60_000) {
      console.warn(`[Motion Detection] ${cam.name}: ${error?.message || error}`);
      motionFailureLogTimes.set(cam.id, now);
    }
    const errorMessage = String(error?.message || error).slice(0, 500);
    const errorUpdateDue = cam.motionEventState !== 'error'
      || cam.motionEventLastError !== errorMessage
      || !cam.motionEventCheckedAt
      || now - cam.motionEventCheckedAt.getTime() >= 60_000;
    if (errorUpdateDue) {
      await prisma.camera.update({
        where: { id: cam.id },
        data: {
          motionEventState: 'error',
          motionEventSource: 'snapshot',
          motionEventCheckedAt: new Date(),
          motionEventLastError: errorMessage,
        },
      }).catch(() => undefined);
    }
  }
}

async function runAutoDiscovery() {
  console.log("🔍 Running silent background auto-discovery...");
  try {
     const res = await fetch(`${appBaseUrl}/api/scan`, {
       method: 'POST',
       headers: {
         'Content-Type': 'application/json',
         'x-internal-worker': 'true',
         'x-internal-worker-token': getInternalWorkerToken(),
       },
       body: JSON.stringify({ preset: 'ws-discovery', acknowledgeAuthorizedNetwork: true, timeoutMs: 3000, fast: true })
     });
     const data = await res.json();
     if (!data.results) return;
     
     const existingCameras = await prisma.camera.findMany({ select: { id: true, ip: true } });
     const existingIds = new Set(existingCameras.map(c => c.id));
     const existingIps = new Set(existingCameras.map(c => c.ip));
     
     for (const dev of data.results) {
        const deviceId = dev.id || dev.ip;
        if (!deviceId || !dev.ip) continue;
        // ignore if already in our wall
        if (existingIds.has(deviceId) || existingIps.has(dev.ip)) continue;

        const deviceName = dev.hostname || [dev.manufacturer, dev.model].filter(Boolean).join(' ') || "Unbekannte Kamera";
        const snapshotUris = Array.isArray(dev.snapshotUris) ? dev.snapshotUris.filter(Boolean) : [];
        const streamUris = Array.isArray(dev.streamUris) ? dev.streamUris.filter(Boolean) : [];
        
        await prisma.discoveredDevice.upsert({
           where: { id: deviceId },
           update: {
              ip: dev.ip,
              name: deviceName,
              hostname: dev.hostname,
              manufacturer: dev.manufacturer,
              model: dev.model,
              snapshotUris: JSON.stringify(snapshotUris),
              streamUris: JSON.stringify(streamUris)
           },
           create: {
              id: deviceId,
              ip: dev.ip,
              name: deviceName,
              hostname: dev.hostname,
              manufacturer: dev.manufacturer,
              model: dev.model,
              snapshotUris: JSON.stringify(snapshotUris),
              streamUris: JSON.stringify(streamUris)
           }
        });
     }
  } catch(e) {
    console.error("Auto-Discovery error:", e);
  }
}

function normalizeDurationToSeconds(val) {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  const str = String(val).trim();
  let total = 0;
  const matches = [...str.matchAll(/(\d+(?:\.\d+)?)\s*(h|m|s|ms)/g)];
  if (matches.length > 0) {
    for (const m of matches) {
      const n = parseFloat(m[1]);
      const unit = m[2];
      if (unit === 'h') total += n * 3600;
      else if (unit === 'm') total += n * 60;
      else if (unit === 's') total += n;
      else if (unit === 'ms') total += n / 1000;
    }
    return Math.round(total);
  }
  const n = parseFloat(str);
  return isNaN(n) ? 0 : Math.round(n);
}

function normalizeRecordPath(p) {
  return p ? require('path').resolve(String(p).trim()).replace(/\/+$/, '') : '';
}

async function syncMediaMtxPaths(cameras) {
  const mediaFetch = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(3000) });
  try {
    const listRes = await mediaFetch('http://127.0.0.1:9997/v3/config/paths/list');
    if (!listRes.ok) {
      console.warn(`[MediaMTX Sync] MediaMTX API antwortete mit HTTP ${listRes.status}`);
      return;
    }
    const currentPaths = (await listRes.json()).items || [];
    
    // Fetch default storage target if any
    const defaultStorage = await prisma.storageTarget.findFirst({
      where: { isDefault: true, enabled: true }
    });
    const defaultStoragePath = defaultStorage?.path || require('path').join(process.cwd(), 'data', 'recordings');

    const desiredPaths = {};
    const storageChecks = new Map();
    for (const cam of cameras) {
      let uris = Array.isArray(cam.streamUris) ? cam.streamUris : [];
      if (!Array.isArray(cam.streamUris) && typeof cam.streamUris === 'string') {
        try { uris = JSON.parse(cam.streamUris); } catch(e) {}
      }
      
      if (uris && uris.length > 0) {
        const originalUri = selectMainstreamForRecording(uris);
        let uri = originalUri;
        if (!uri) continue;
        if (cam.username) {
           try {
              let parsed = new URL(uri);
              parsed.username = cam.username;
              const decrypted = decryptSecret(cam.password);
              if (decrypted) parsed.password = decrypted;
              uri = parsed.toString();
           } catch(e) {}
        }

        const recordMode = effectiveRecordingMode(cam);
        const recordingRequested = recordMode !== 'off';
        let recordingActive = recordingRequested;
        let recordPath = null;
        let segmentDuration = "15m";
        if (recordingActive) {
          const path = require('path');
          let targetDir = defaultStoragePath;
          if (cam.storageTarget && cam.storageTarget.enabled) {
            targetDir = cam.storageTarget.path;
          } else if (cam.storageTargetId) {
            const target = await prisma.storageTarget.findUnique({ where: { id: cam.storageTargetId } });
            if (target && target.enabled) targetDir = target.path;
          }
          if (!storageChecks.has(targetDir)) {
            storageChecks.set(targetDir, (async () => {
              try {
                if (targetDir === path.join(process.cwd(), 'data', 'recordings')) await runStorageIO('mkdir', { path: targetDir });
                await runStorageIO('probe', { path: targetDir });
                return true;
              } catch (error) {
                console.warn('[Storage] Aufnahme pausiert; Livebilder bleiben aktiv:', targetDir, error.message);
                return false;
              }
            })());
          }
          recordingActive = await storageChecks.get(targetDir);
          recordPath = path.join(targetDir, '%path', '%Y-%m-%d_%H-%M-%S-%f');
          segmentDuration = `${Math.max(1, cam.recordSegmentMinutes || 15)}m`;
          if (recordMode === 'motion') {
            recordPath = motionBufferRecordPattern(cam.id);
            segmentDuration = `${BUFFER_SEGMENT_SECONDS}s`;
          }
        }

        desiredPaths[cam.id] = {
          ...mediaSourceConfig({ camera: cam, uri: originalUri, source: uri, alwaysOn: recordingRequested }),
          record: recordingActive,
          runOnRecordSegmentComplete: recordingActive ? RECORDING_COMPLETE_COMMAND : '',
          ...(recordingActive ? {
            recordPath,
            recordFormat: "fmp4",
            recordPartDuration: "1s",
            recordSegmentDuration: segmentDuration,
            recordDeleteAfter: "0s"
          } : {})
        };
      }
    }

    const activeRecorders = Object.values(desiredPaths).filter((p) => p.record).length;
    console.log(`[MediaMTX Sync] ${Object.keys(desiredPaths).length} Kameras synchronisiert (${activeRecorders} mit aktiver Aufnahme).`);

    for (const [id, config] of Object.entries(desiredPaths)) {
      const existing = currentPaths.find(p => p.name === id);
      if (!existing) {
        const addRes = await mediaFetch(`http://127.0.0.1:9997/v3/config/paths/add/${encodeURIComponent(id)}`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(config)
        }).catch((err) => ({ ok: false, error: err }));
        if (!addRes.ok) {
          const text = addRes.text ? await addRes.text().catch(() => "") : String(addRes.error);
          console.warn(`[MediaMTX Sync] Fehler beim Hinzufügen von Pfad "${id}" in MediaMTX: ${text}`);
        } else {
          console.log(`[MediaMTX Sync] Pfad "${id}" in MediaMTX angelegt (Aufnahme=${Boolean(config.record)}).`);
        }
      } else {
        const segDurChanged = config.record && (
          normalizeDurationToSeconds(existing.recordSegmentDuration) !== normalizeDurationToSeconds(config.recordSegmentDuration)
        );
        const recPathChanged = config.record && (
          normalizeRecordPath(existing.recordPath) !== normalizeRecordPath(config.recordPath)
        );
        const needsPatch = (
          existing.source !== config.source ||
          Boolean(existing.record) !== Boolean(config.record) ||
          Boolean(existing.sourceOnDemand) !== Boolean(config.sourceOnDemand) ||
          (existing.runOnRecordSegmentComplete || '') !== config.runOnRecordSegmentComplete ||
          (existing.runOnInit || '') !== config.runOnInit ||
          Boolean(existing.runOnInitRestart) !== config.runOnInitRestart ||
          (existing.runOnDemand || '') !== config.runOnDemand ||
          Boolean(existing.runOnDemandRestart) !== config.runOnDemandRestart ||
          (config.rtspTransport && existing.rtspTransport !== config.rtspTransport) ||
          recPathChanged ||
          segDurChanged
        );

        if (needsPatch) {
          console.log(`[MediaMTX Sync] Pfad ${id} wird aktualisiert (Aufnahme=${Boolean(config.record)}, Segment=${config.recordSegmentDuration}).`);
          const patchRes = await mediaFetch(`http://127.0.0.1:9997/v3/config/paths/patch/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(config)
          }).catch((err) => ({ ok: false, error: err }));
          if (!patchRes.ok) {
            const text = patchRes.text ? await patchRes.text().catch(() => "") : String(patchRes.error);
            console.warn(`[MediaMTX Sync] Fehler beim Aktualisieren von Pfad "${id}": ${text}`);
          }
        }
      }
    }
    
    for (const p of currentPaths) {
       // Never delete MediaMTX internal default paths
       if (p.name === 'all_others' || p.name === '~^.*$') continue;

       // Never delete active WebRTC live / sub stream paths for existing cameras
       if (p.name.endsWith('_live') || p.name.endsWith('_sub')) {
          const baseId = p.name.replace(/_(live|sub)$/, '');
          const cameraExists = cameras.some(c => c.id === baseId);
          if (cameraExists) continue;
       }

       if (!desiredPaths[p.name]) {
          await mediaFetch(`http://127.0.0.1:9997/v3/config/paths/delete/${encodeURIComponent(p.name)}`, { method: 'DELETE' }).catch(()=>null);
       }
    }
  } catch (e) {
    console.warn(`[MediaMTX Sync] MediaMTX API (127.0.0.1:9997) nicht erreichbar:`, e?.message || e);
  }
}

let retentionRunning = false;
let nextAgeCheck = 0;
const guardedCleanup = require('./storage-guard').createStorageGuard(runStorageIO);
async function runRetentionJob() {
  if (retentionRunning) return;
  retentionRunning = true;
  try {
    const settings = await prisma.settings.findUnique({ where: { id: 'default' } });
    if (settings?.autoCleanup === false) return;
    const targets = await prisma.storageTarget.findMany({ where: { enabled: true }, include: { _count: { select: { cameras: true } } } });
    const reserveOnly = Date.now() < nextAgeCheck;
    if (!reserveOnly) nextAgeCheck = Date.now() + 15 * 60000;
    const results = [];
    for (const target of targets) {
      try {
        const result = await guardedCleanup(target, reserveOnly);
        if (result.skipped) continue;
        if (result.deletedFiles) console.log('[Storage]', target.name, result.deletedFiles, 'Clips gelöscht, Dateigröße (MiB):', (result.removedBytes / 1024 ** 2).toFixed(1), 'frei (GiB):', (result.freeBefore / 1024 ** 3).toFixed(2), '→', (result.freeAfter / 1024 ** 3).toFixed(2), 'Pufferziel:', result.goalGb);
        if (result.error) console.warn('[Storage]', target.name, result.error);
        if (result.deletedPaths.length) await prisma.motionRecording.updateMany({ where: { filePath: { in: result.deletedPaths } }, data: { status: 'deleted', filePath: null } });
        results.push({ targetId: target.id, name: target.name, deletedFiles: result.deletedFiles, freedBytes: result.freedBytes, error: result.error });
      } catch (error) {
        results.push({ targetId: target.id, name: target.name, deletedFiles: 0, freedBytes: 0, error: error.message });
        console.warn('[Storage] Bereinigung übersprungen:', target.name, error.message);
      }
    }
    if (!results.length) return;
    const status = { lastRun: new Date().toISOString(), totalDeletedFiles: results.reduce((sum, item) => sum + item.deletedFiles, 0), totalFreedBytes: results.reduce((sum, item) => sum + item.freedBytes, 0), results };
    await require('node:fs/promises').writeFile(require('node:path').join(process.cwd(), 'data', 'retention_status.json'), JSON.stringify(status), 'utf8').catch(() => undefined);
  } catch (error) { console.warn('[Storage] Bereinigung fehlgeschlagen:', error.message); }
  finally { retentionRunning = false; }
}

function startMonitor() {
  if (isMonitoring) return;
  isMonitoring = true;
  
  console.log(`🚀 Starting background liveness monitor (${monitorIntervalMs}ms interval)...`);
  onvifEvents.start();
  motionRecorder.start();
  const checkRecordingHealth = async () => {
    try {
      const cameras = await prisma.camera.findMany({ include: { storageTarget: true } });
      const target = await prisma.storageTarget.findFirst({ where: { isDefault: true, enabled: true } });
      await recordingWatchdog.check(cameras, target?.path || require('node:path').join(process.cwd(), 'data', 'recordings'), prisma);
    } catch (error) { console.warn('[Recording health]', error.message); }
  };
  void sampleLoad();
  void storageObserver.check(prisma);
  monitorTimers.push(setInterval(() => void storageObserver.check(prisma), 60000));
  monitorTimers.push(setInterval(() => void sampleLoad().catch(() => undefined), 5000));
  monitorTimers.push(setInterval(() => void checkRecordingHealth(), 15000));
  monitorTimers.push(setTimeout(() => void checkRecordingHealth(), 10000));

  // Run immediately, then every 60 seconds
  void runMonitorCycle();
  monitorTimers.push(setInterval(() => void runMonitorCycle(), monitorIntervalMs));

  if (motionDetectionEnabled) {
    console.log(`⚡ Lightweight motion detection enabled (${motionDetectionIntervalMs}ms interval, concurrency=${motionDetectionConcurrency}).`);
    monitorTimers.push(setInterval(() => void runMotionDetection(), motionDetectionIntervalMs));
    monitorTimers.push(setTimeout(() => void runMotionDetection(), 10_000));
  } else {
    console.log('Motion detection disabled.');
  }

  monitorTimers.push(setInterval(() => void runRetentionJob(), 60000));
  monitorTimers.push(setTimeout(() => void runRetentionJob(), 30_000));
  
  if (autoDiscoveryEnabled) {
    monitorTimers.push(setInterval(() => void runAutoDiscovery(), 4 * 60 * 60 * 1000));
    monitorTimers.push(setTimeout(() => void runAutoDiscovery(), 15_000));
  }
}

async function stopMonitor() {
  for (const timer of monitorTimers) clearTimeout(timer);
  monitorTimers.length = 0;
  isMonitoring = false;
  onvifEvents.stop();
  motionRecorder.stop();
  await Promise.all([objectDetector.stop(), storageObserver.stop()]);
  await prisma.$disconnect().catch(() => undefined);
}

module.exports = {
  startMonitor,
  stopMonitor
};
