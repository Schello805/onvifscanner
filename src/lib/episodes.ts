import { connection, type Pins } from "./cameraLinks";

export type EpisodeEventInput = {
  objectClasses?: string[];
  id: string;
  type?: "motion" | "online" | "offline";
  cameraId: string;
  cameraName: string;
  cameraIp?: string;
  timestamp: string;
  message?: string;
  imageUrl?: string | null;
  objectDetections?: Array<{ className?: string; group?: string; score?: number }>;
  licensePlates?: Array<string | { plate: string; knownName?: string | null; category?: string }>;
};

export type MotionEpisode = {
  id: string;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  cameraIds: string[];
  cameraNames: string[];
  routeLabel: string;
  eventCount: number;
  coverImageUrl: string | null;
  labels: string[];
  primaryCameraId: string;
  primaryCameraName: string;
  events: EpisodeEventInput[];
};

const OBJECT_LABEL_DE: Record<string, string> = {
  person: "Person",
  car: "Auto",
  vehicle: "Fahrzeug",
  truck: "Lkw",
  bus: "Bus",
  motorcycle: "Motorrad",
  bicycle: "Fahrrad",
  dog: "Hund",
  cat: "Katze",
  animal: "Tier",
  bird: "Vogel",
};

function extractEventLabels(ev: EpisodeEventInput): string[] {
  const labels: string[] = [];
  if (Array.isArray(ev.licensePlates)) {
    for (const lp of ev.licensePlates) {
      if (typeof lp === "string" && lp.trim()) {
        labels.push(lp.trim());
      } else if (lp && typeof lp === "object") {
        const text = lp.knownName ? `${lp.knownName} (${lp.plate})` : lp.plate;
        if (text) labels.push(text);
      }
    }
  }
  if (Array.isArray(ev.objectDetections)) {
    for (const det of ev.objectDetections) {
      const key = (det.className || det.group || "").toLowerCase();
      if (key && OBJECT_LABEL_DE[key]) {
        labels.push(OBJECT_LABEL_DE[key]);
      }
    }
  }
  if (labels.length === 0 && ev.message) {
    const lower = ev.message.toLowerCase();
    if (lower.includes("person")) labels.push("Person");
    else if (lower.includes("fahrzeug") || lower.includes("auto")) labels.push("Fahrzeug");
    else if (lower.includes("tier") || lower.includes("hund") || lower.includes("katze")) labels.push("Tier");
  }
  return labels;
}

function groups(event: EpisodeEventInput) {
  const classes = [...(event.objectClasses || []), ...(event.objectDetections || []).map(item=>item.group || item.className)];
  const result = new Set<string>();
  for (const name of classes) {
    if (name === "person") result.add("person");
    if (/^(vehicle|car|truck|bus|motorcycle|bicycle)$/.test(name || "")) result.add("vehicle");
    if (/^(animal|dog|cat|bird|horse|sheep|cow|bear|elephant|zebra|giraffe)$/.test(name || "")) result.add("animal");
  }
  return result;
}

export function groupMotionEpisodes(events: EpisodeEventInput[], maxGapMs = 150_000, pins: Pins = {}): MotionEpisode[] {
  const motionOnly = events.filter(event=>!event.type || event.type==="motion")
    .map(ev=>({ev,ms:Date.parse(ev.timestamp),kinds:groups(ev)}))
    .filter(item=>Number.isFinite(item.ms)).sort((first,second)=>first.ms-second.ms);
  const clusters: Array<typeof motionOnly> = [];
  for (const next of motionOnly) {
    let best: typeof motionOnly | undefined;
    let bestScore = -Infinity;
    for (const cluster of clusters) {
      const prev = cluster[cluster.length-1];
      const gap = next.ms - prev.ms;
      if (next.ms - cluster[0].ms > 900_000) continue;
      const from = prev.ev.cameraId;
      const to = next.ev.cameraId;
      const sameCamera = from === to;
      if (gap > (sameCamera ? 2 * maxGapMs : maxGapMs)) continue;
      const weight = connection(pins,from,to);
      if (!weight || (weight < 1 && gap > 60_000)) continue;
      const known = cluster.slice().reverse().find(item=>item.kinds.size)?.kinds;
      const match = known && Array.from(next.kinds).some(kind=>known.has(kind));
      if (!sameCamera && known && next.kinds.size && !match && (gap > 60_000 || weight < 3)) continue;
      const score = weight + (match ? 4 : 0) - gap / Math.max(1,maxGapMs);
      if (score > bestScore) { bestScore = score; best = cluster; }
    }
    if (best) best.push(next);
    else clusters.push([next]);
  }

  const episodes: MotionEpisode[] = clusters.map((cluster) => {
    const first = cluster[0];
    const last = cluster[cluster.length - 1];
    const camOrder: Array<{ id: string; name: string }> = [];
    const seenCams = new Set<string>();
    const labelSet = new Set<string>();
    let bestCover: string | null = null;

    for (const { ev } of cluster) {
      if (!seenCams.has(ev.cameraId)) {
        seenCams.add(ev.cameraId);
        camOrder.push({ id: ev.cameraId, name: ev.cameraName });
      }
      for (const lbl of extractEventLabels(ev)) {
        labelSet.add(lbl);
      }
      if (ev.imageUrl) {
        // Prefer an image from an event that actually has object/plate detections, otherwise latest
        if (!bestCover || (ev.objectDetections && ev.objectDetections.length > 0)) {
          bestCover = ev.imageUrl;
        }
      }
    }

    const cameraNames = camOrder.map((c) => c.name);
    const routeLabel =
      cameraNames.length <= 2
        ? cameraNames.join(" → ")
        : `${cameraNames[0]} → ${cameraNames[1]} +${cameraNames.length - 2}`;

    return {
      id: `ep:${first.ev.id}`,
      startedAt: first.ev.timestamp,
      endedAt: last.ev.timestamp,
      durationSeconds: Math.max(1, Math.round((last.ms - first.ms) / 1000)),
      cameraIds: camOrder.map((c) => c.id),
      cameraNames,
      routeLabel,
      eventCount: cluster.length,
      coverImageUrl: bestCover,
      labels: Array.from(labelSet).slice(0, 4),
      primaryCameraId: first.ev.cameraId,
      primaryCameraName: first.ev.cameraName,
      events: cluster.map((c) => c.ev).reverse(), // newest first inside details
    };
  });

  // Newest episode first
  return episodes.sort((first,second)=>Date.parse(second.endedAt)-Date.parse(first.endedAt));
}

export function buildPlaybackDeepLink(cameraId: string, timestampIso: string): string {
  const dateObj = new Date(timestampIso);
  if (Number.isNaN(dateObj.getTime())) {
    return `/wiedergabe?cameraId=${encodeURIComponent(cameraId)}`;
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(dateObj);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const dateStr = `${g("year")}-${g("month")}-${g("day")}`;
  const timeStr = `${g("hour")}:${g("minute")}:${g("second")}`;
  return `/wiedergabe?cameraId=${encodeURIComponent(cameraId)}&date=${encodeURIComponent(
    dateStr
  )}&at=${encodeURIComponent(timeStr)}`;
}
