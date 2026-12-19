export type EpisodeEventInput = {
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

/**
 * Groups chronologically close motion events (even across multiple cameras) into unified Episodes.
 * Example: Driveway car -> Front door person -> Driveway exit becomes 1 episode ("Einfahrt → Haustüre").
 */
export function groupMotionEpisodes(
  events: EpisodeEventInput[],
  maxGapMs = 150_000
): MotionEpisode[] {
  const motionOnly = events
    .filter((ev) => !ev.type || ev.type === "motion")
    .map((ev) => ({ ev, ms: Date.parse(ev.timestamp) }))
    .filter((item) => Number.isFinite(item.ms))
    .sort((a, b) => a.ms - b.ms);

  if (motionOnly.length === 0) return [];

  const clusters: Array<Array<{ ev: EpisodeEventInput; ms: number }>> = [];
  let current: Array<{ ev: EpisodeEventInput; ms: number }> = [motionOnly[0]];

  for (let i = 1; i < motionOnly.length; i += 1) {
    const prev = current[current.length - 1];
    const next = motionOnly[i];
    if (next.ms - prev.ms <= maxGapMs && next.ms - current[0].ms <= 15 * 60_000) {
      current.push(next);
    } else {
      clusters.push(current);
      current = [next];
    }
  }
  clusters.push(current);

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
  return episodes.reverse();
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
