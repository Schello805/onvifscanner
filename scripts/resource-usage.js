const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const labels = {
  web: 'Web & API', analysis: 'Analyse & Überwachung', combined: 'Web + Analyse (gemeinsam)',
  media: 'Medienserver (Aufnahme + Live)', playback: 'Wiedergabe & Export',
  images: 'Bildverarbeitung', storage: 'Speicherprüfung', helpers: 'Weitere App-Prozesse',
};

function parseStat(value) {
  const end = value.lastIndexOf(')');
  if (end < 0) throw new Error('Invalid process stat');
  const fields = value.slice(end + 2).trim().split(/\s+/);
  const result = { ppid: Number(fields[1]), ticks: Number(fields[11]) + Number(fields[12]), birth: fields[19] };
  if (!Number.isFinite(result.ppid) || !Number.isFinite(result.ticks) || !/^\d+$/.test(result.birth || '')) throw new Error('Invalid process fields');
  return result;
}

function classify(argv, rootCategory) {
  const command = path.basename(argv[0] || '').toLowerCase();
  if (/^mediamtx(?:-v\d+\.\d+\.\d+)?$/.test(command)) return 'media';
  if (command === 'tesseract') return 'analysis';
  if (argv.some(value => /storage-io-worker\.[cm]?js$/.test(value))) return 'storage';
  if (argv.some(value => /object-detector|license-plate|face-recognizer/.test(value))) return 'analysis';
  if (/ffmpeg|ffprobe/.test(command)) {
    if (argv.some((value, index) => value === '-f' && argv[index + 1] === 'rtsp')) return 'media';
    if (argv.includes('-hls_segment_filename') || argv.some(value => /playback-cache|recording-hls|hls-cache|export/.test(value))) return 'playback';
    if (argv.includes('-frames:v') || argv.includes('-vframes') || argv.includes('image2pipe')) return 'images';
    return rootCategory === 'analysis' || rootCategory === 'combined' ? 'analysis' : 'helpers';
  }
  return rootCategory;
}

function createResourceSampler({ proc = '/proc', directory = process.cwd(), pid = process.pid, platform = process.platform, now = Date.now, capacity = os.availableParallelism?.() || os.cpus().length, memory = os.totalmem() } = {}) {
  let previous = null;
  let cached = null;
  let pending = null;
  const read = filename => fs.readFile(path.join(proc, filename), 'utf8');
  const sample = async () => {
    const sampledAt = new Date(now()).toISOString();
    const notes = ['CPU: Anteil der verfügbaren CPU-Kapazität. RAM: summierter RSS, geteilte Speicherseiten können mehrfach zählen.', 'Kurze Hilfsprozesse zwischen zwei Messungen können fehlen. Aufnahme und Live teilen MediaMTX; einzelne Node-Aufgaben sind nicht separat messbar.'];
    if (platform !== 'linux') return { available: false, sampledAt, mode: 'unknown', groups: [], notes: ['Prozessaufteilung ist auf dem Linux-NVR verfügbar, nicht auf diesem Betriebssystem.'] };
    try {
      const [cpuText, entries] = await Promise.all([read('stat'), fs.readdir(proc)]);
      const cpuFields = /^cpu\s+(.+)$/m.exec(cpuText)?.[1].trim().split(/\s+/).slice(0, 8).map(Number);
      const total = cpuFields?.reduce((sum, value) => sum + value, 0);
      if (!Number.isFinite(total)) throw new Error('CPU counters unavailable');
      const hostCpus = Math.max(1, (cpuText.match(/^cpu\d+\s/gm) || []).length);
      let effectiveCapacity = Math.min(capacity, hostCpus);
      let effectiveMemory = memory;
      try {
        const cgroup = /^0::(.+)$/m.exec(await read('self/cgroup'))?.[1];
        if (cgroup && !cgroup.split('/').includes('..')) {
          let current = path.join(proc === '/proc' ? '/sys/fs/cgroup' : path.join(proc, 'cgroup'), cgroup);
          const root = proc === '/proc' ? '/sys/fs/cgroup' : path.join(proc, 'cgroup');
          while (current.startsWith(root)) {
            try {
              const [quota, period] = (await fs.readFile(path.join(current, 'cpu.max'), 'utf8')).trim().split(/\s+/).map(Number);
              if (quota > 0 && period > 0) effectiveCapacity = Math.min(effectiveCapacity, quota / period);
            } catch {}
            try {
              const limit = Number(await fs.readFile(path.join(current, 'memory.max'), 'utf8'));
              if (limit > 0) effectiveMemory = Math.min(effectiveMemory, limit);
            } catch {}
            if (current === root) break;
            current = path.dirname(current);
          }
        }
      } catch {}
      const processIds = entries.filter(entry => /^\d+$/.test(entry));
      if (processIds.length > 4096) throw new Error('Process limit exceeded');
      const processes = new Map();
      for (let offset = 0; offset < processIds.length; offset += 16) {
        await Promise.all(processIds.slice(offset, offset + 16).map(async entry => {
          try { processes.set(Number(entry), parseStat(await read(`${entry}/stat`))); } catch {}
        }));
      }
      const appDirectory = await fs.realpath(directory);
      const ownedRoot = async rootPid => {
        if (!Number.isSafeInteger(rootPid) || rootPid <= 0 || !processes.has(rootPid)) return null;
        try {
          const cwd = await fs.realpath(path.join(proc, String(rootPid), 'cwd'));
          const argv = (await read(`${rootPid}/cmdline`)).split('\0').filter(Boolean);
          const script = path.basename(argv[1] || '');
          if (cwd !== appDirectory || !['server.js', 'capture-service.js'].includes(script)) return null;
          return script === 'capture-service.js' ? 'analysis' : 'combined';
        } catch { return null; }
      };
      let capturePid = null;
      try { capturePid = Number((await fs.readFile(path.join(directory, 'data/capture-owner.pid'), 'utf8')).trim()); } catch {}
      const captureCategory = await ownedRoot(capturePid);
      const separate = captureCategory === 'analysis' && capturePid !== pid;
      const roots = new Map([[pid, separate ? 'web' : capturePid === pid && captureCategory ? 'combined' : 'web']]);
      if (captureCategory) roots.set(capturePid, captureCategory);
      const mode = separate ? 'separate' : capturePid === pid && captureCategory ? 'combined' : 'unknown';
      if (mode === 'unknown') notes.push('Kein verifizierter Capture-Prozess gefunden. Seine Last ist möglicherweise nicht enthalten.');
      const categoryFor = processId => {
        const seen = new Set();
        let current = processId;
        while (processes.has(current) && !seen.has(current)) {
          if (roots.has(current)) return roots.get(current);
          seen.add(current);
          current = processes.get(current).ppid;
        }
        return null;
      };
      const groups = new Map();
      const counters = new Map();
      const denominator = previous && now() - previous.time <= 15000 ? total - previous.total : 0;
      for (const [processId, metadata] of processes) {
        const rootCategory = categoryFor(processId);
        if (!rootCategory) continue;
        try {
          const argv = (await read(`${processId}/cmdline`)).split('\0').filter(Boolean);
          const status = await read(`${processId}/status`);
          const after = parseStat(await read(`${processId}/stat`));
          if (after.birth !== metadata.birth) continue;
          const category = roots.has(processId) ? roots.get(processId) : classify(argv, rootCategory);
          const rss = Number(/^VmRSS:\s+(\d+)\s+kB$/m.exec(status)?.[1] || 0) * 1024;
          const old = previous?.counters.get(processId);
          const cpu = denominator > 0 && old?.birth === metadata.birth && metadata.ticks >= old.ticks
            ? Math.max(0, (metadata.ticks - old.ticks) / denominator * hostCpus / effectiveCapacity * 100) : null;
          const group = groups.get(category) || { id: category, label: labels[category], cpuPercent: null, ramBytes: 0, ramPercent: 0, processes: 0, measuring: false };
          if (cpu === null) group.measuring = true;
          else group.cpuPercent = (group.cpuPercent || 0) + cpu;
          group.ramBytes += rss;
          group.processes++;
          groups.set(category, group);
          counters.set(processId, metadata);
        } catch {}
      }
      previous = { total, counters, time: now() };
      for (const category of new Set([...roots.values(), 'media', 'playback', 'images', 'storage', 'helpers'])) {
        if (!groups.has(category)) groups.set(category, { id: category, label: labels[category], cpuPercent: 0, ramBytes: 0, ramPercent: 0, processes: 0, measuring: false });
      }
      const orderedGroups = Object.keys(labels).filter(category => groups.has(category)).map(category => groups.get(category));
      return { available: true, sampledAt, mode, capacity: effectiveCapacity, memoryBytes: effectiveMemory, groups: orderedGroups.map(group => ({ ...group, cpuPercent: group.cpuPercent === null ? null : Math.round(group.cpuPercent * 10) / 10, ramPercent: Math.round(group.ramBytes / effectiveMemory * 1000) / 10 })), notes };
    } catch {
      return { available: false, sampledAt, mode: 'unknown', groups: [], notes: ['Prozessmessung nicht verfügbar (Berechtigungen, /proc oder Prozessgrenze prüfen).'] };
    }
  };
  return () => {
    if (cached && now() - cached.time < 4000) return Promise.resolve(cached.value);
    if (pending) return pending;
    pending = sample().then(value => { cached = { time: now(), value }; return value; }).finally(() => { pending = null; });
    return pending;
  };
}

const sampleResources = createResourceSampler();
module.exports = { createResourceSampler, sampleResources, parseStat, classify };
