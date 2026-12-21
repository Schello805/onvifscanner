import type { RecordingClip, ClipSortBy, ClipSizeFilter, ClipMotionEvent, MotionEvent } from './playbackTypes';

type Filters = { clips: RecordingClip[]; searchQuery: string; timeFrom: string; timeTo: string; sortBy: ClipSortBy; filterMotionOnly: boolean; objectFilter: 'all'|'person'|'vehicle'|'animal'|'plate'; clipMotionMap: Map<string, ClipMotionEvent[]>; rawClipEventsMap: Map<string, MotionEvent[]>; storageFilter: string; sizeFilter: ClipSizeFilter };

export function selectPlaybackClips({ clips, searchQuery, timeFrom, timeTo, sortBy, filterMotionOnly, objectFilter, clipMotionMap, rawClipEventsMap, storageFilter, sizeFilter }: Filters): RecordingClip[] {
    let result = [...clips];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter((c) => {
        if (
          c.cameraName.toLowerCase().includes(q) ||
          c.filename.toLowerCase().includes(q) ||
          c.timeStr.toLowerCase().includes(q) ||
          c.dateStr.toLowerCase().includes(q) ||
          c.storageTargetName.toLowerCase().includes(q)
        ) {
          return true;
        }
        const evs = rawClipEventsMap.get(c.id);
        if (evs && evs.length > 0) {
          for (const ev of evs) {
            if (ev.message && ev.message.toLowerCase().includes(q)) return true;
            if (ev.objectClasses && ev.objectClasses.some((cls) => cls.toLowerCase().includes(q))) return true;
            if (ev.licensePlates && ev.licensePlates.some((p) => p.plate.toLowerCase().includes(q) || (p.knownName && p.knownName.toLowerCase().includes(q)))) return true;
          }
        }
        return false;
      });
    }

    if (objectFilter !== "all") {
      result = result.filter((clip) => {
        const eventsForClip = rawClipEventsMap.get(clip.id) || [];
        return eventsForClip.some((ev) => {
          if (objectFilter === "plate") {
            return (ev.licensePlates && ev.licensePlates.length > 0) || (ev.message && /kennzeichen/i.test(ev.message));
          }
          if (objectFilter === "person") {
            return (ev.objectClasses && ev.objectClasses.includes("person")) || /person/i.test(ev.message || "");
          }
          if (objectFilter === "vehicle") {
            return (ev.objectClasses && ev.objectClasses.some((c) => ["vehicle", "car", "truck", "bus", "motorcycle"].includes(c))) || /fahrzeug|auto|lkw|motorrad/i.test(ev.message || "");
          }
          if (objectFilter === "animal") {
            return (ev.objectClasses && ev.objectClasses.some((c) => ["animal", "dog", "cat", "bird"].includes(c))) || /tier|hund|katze/i.test(ev.message || "");
          }
          return false;
        });
      });
    }
    if (timeFrom) {
      const tFrom = timeFrom.length === 5 ? `${timeFrom}:00` : timeFrom;
      if (timeTo) {
        const tTo = timeTo.length === 5 ? `${timeTo}:59` : timeTo;
        if (tFrom <= tTo) {
          result = result.filter((c) => c.timeStr >= tFrom && c.timeStr <= tTo);
        } else {
          result = result.filter((c) => c.timeStr >= tFrom || c.timeStr <= tTo);
        }
      } else {
        result = result.filter((c) => c.timeStr >= tFrom);
      }
    } else if (timeTo) {
      const tTo = timeTo.length === 5 ? `${timeTo}:59` : timeTo;
      result = result.filter((c) => c.timeStr <= tTo);
    }

    if (filterMotionOnly) {
      result = result.filter((c) => (clipMotionMap.get(c.id)?.length || 0) > 0);
    }

    if (storageFilter) {
      result = result.filter((clip) => clip.storageTargetName === storageFilter);
    }

    const megabyte = 1024 * 1024;
    if (sizeFilter === "under-25") {
      result = result.filter((clip) => clip.sizeBytes < 25 * megabyte);
    } else if (sizeFilter === "25-100") {
      result = result.filter((clip) => clip.sizeBytes >= 25 * megabyte && clip.sizeBytes < 100 * megabyte);
    } else if (sizeFilter === "100-500") {
      result = result.filter((clip) => clip.sizeBytes >= 100 * megabyte && clip.sizeBytes < 500 * megabyte);
    } else if (sizeFilter === "over-500") {
      result = result.filter((clip) => clip.sizeBytes >= 500 * megabyte);
    }

    if (sortBy === "newest") {
      result.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    } else if (sortBy === "oldest") {
      result.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    } else if (sortBy === "largest") {
      result.sort((a, b) => b.sizeBytes - a.sizeBytes);
    } else if (sortBy === "smallest") {
      result.sort((a, b) => a.sizeBytes - b.sizeBytes);
    } else if (sortBy === "camera-asc" || sortBy === "camera-desc") {
      const direction = sortBy === "camera-asc" ? 1 : -1;
      result.sort((a, b) => direction * a.cameraName.localeCompare(b.cameraName, "de", { numeric: true }));
    } else if (sortBy === "motion-most" || sortBy === "motion-least") {
      const direction = sortBy === "motion-most" ? -1 : 1;
      result.sort((a, b) => direction * ((clipMotionMap.get(a.id)?.length || 0) - (clipMotionMap.get(b.id)?.length || 0)));
    } else if (sortBy === "storage-asc" || sortBy === "storage-desc") {
      const direction = sortBy === "storage-asc" ? 1 : -1;
      result.sort((a, b) => direction * a.storageTargetName.localeCompare(b.storageTargetName, "de", { numeric: true }));
    } else if (sortBy === "filename-asc" || sortBy === "filename-desc") {
      const direction = sortBy === "filename-asc" ? 1 : -1;
      result.sort((a, b) => direction * a.filename.localeCompare(b.filename, "de", { numeric: true }));
    }
    return result;

}
