const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const inside = (root, filename) => filename === root || filename.startsWith(`${root}${path.sep}`);
const unescapeMount = value => value.replace(/\\([0-7]{3})/g, (_, digits) => String.fromCharCode(parseInt(digits, 8)));

function verifyMount(target, expectedMount, mounts) {
  const mount = mounts.filter(root => inside(root === '/' ? '' : root, target)).sort((first, second) => second.length - first.length)[0] || '/';
  const external = /^\/(?:mnt|media|run\/media)\//.test(target);
  if ((expectedMount && !mounts.includes(expectedMount)) || (external && mount === '/')) {
    throw Object.assign(new Error('Aufnahmelaufwerk ist nicht eingehängt. Aufnahme pausiert; Livebilder bleiben verfügbar.'), { code: 'STORAGE_UNMOUNTED' });
  }
  return mount;
}

function volumeFor(target, expectedMount) {
  let existing = target;
  const missing = [];
  while (true) {
    try { target = path.join(fs.realpathSync(existing), ...missing); break; }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
  if (process.platform === 'darwin' && target.startsWith('/Volumes/') && fs.statSync(existing).dev === fs.statSync('/').dev) {
    throw Object.assign(new Error('Aufnahmelaufwerk ist nicht eingehängt.'), { code: 'STORAGE_UNMOUNTED' });
  }
  if (process.platform !== 'linux') return null;
  const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map(line => unescapeMount(line.split(' ')[4] || ''));
  return verifyMount(target, expectedMount, mounts);
}

function probe(target, write = false, expectedMount) {
  const mount = volumeFor(target, expectedMount);
  if (!fs.statSync(target).isDirectory()) throw new Error('Speicherpfad ist kein Verzeichnis.');
  fs.accessSync(target, write ? fs.constants.W_OK : fs.constants.R_OK);
  if (write) {
    const temporary = path.join(target, `.onvif_probe_${randomUUID()}`);
    try { fs.writeFileSync(temporary, 'probe', { flag: 'wx' }); }
    catch (error) {
      if (error.code === 'ENOSPC') error.message = 'Speicher voll (ENOSPC): Kein Platz für neue Dateien. Freien Speicher und Inodes prüfen, dann Bereinigungsvorschau öffnen.';
      throw error;
    }
    finally { try { fs.unlinkSync(temporary); } catch {} }
  }
  const stat = fs.statfsSync(target);
  const bsize = Number(stat.bsize) || 4096;
  return { mount, volumeId: String(fs.statSync(target).dev), totalBytes: Number(stat.blocks) * bsize, freeBytes: Number(stat.bavail) * bsize };
}

function inventory(target, options = {}) {
  const files = [];
  let monthMinMs = -Infinity;
  let monthMaxMs = Infinity;
  if (options.month && /^\d{4}-\d{2}$/.test(options.month)) {
    const [y, m] = options.month.split('-').map(Number);
    monthMinMs = Date.UTC(y, m - 1, 1) - 86400000;
    monthMaxMs = Date.UTC(y, m, 1) + 86400000;
  }
  const targetDateMs = options.date ? Date.parse(options.date) : NaN;
  const walk = (directory, depth, currentCameraId) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || /\.(?:partial|tmp)\./i.test(entry.name)) continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (depth === 0 && options.cameraId && entry.name !== options.cameraId) continue;
        if (depth < (options.recursive ? 16 : 1)) walk(fullPath, depth + 1, depth === 0 ? entry.name : currentCameraId);
      } else if (entry.isFile() && /\.(?:mp4|m4s|ts)$/i.test(entry.name)) {
        if (depth === 0 && !options.recursive) continue;
        const dateMatch = entry.name.match(/^(\d{4}-\d{2}-\d{2})(?:_(\d{2})-\d{2}-\d{2})?/);
        if (dateMatch) {
          const fileDayMs = Date.parse(dateMatch[1]);
          if (Number.isFinite(targetDateMs) && Math.abs(fileDayMs - targetDateMs) > 86400000) continue;
          if (fileDayMs < monthMinMs || fileDayMs > monthMaxMs) continue;
          // Fast-path for monthly calendar overview: hours 02..21 never cross midnight between UTC and Europe/Berlin, skipping slow NAS statSync()
          if (options.calendarOnly && dateMatch[2] !== undefined) {
            const hour = Number(dateMatch[2]);
            if (hour >= 2 && hour <= 21) {
              files.push({
                fullPath,
                name: entry.name,
                cameraId: currentCameraId || path.relative(target, fullPath).split(path.sep)[0],
                size: 0,
                mtimeMs: fileDayMs + hour * 3600000,
              });
              if (files.length > 100_000) throw new Error('Zu viele Aufnahmen für einen einzelnen Speicherdurchlauf.');
              continue;
            }
          }
        }
        let stat;
        try { stat = fs.statSync(fullPath); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        files.push({ fullPath, name: entry.name, cameraId: currentCameraId || path.relative(target, fullPath).split(path.sep)[0], size: stat.size, mtimeMs: stat.mtimeMs });
        if (files.length > 100_000) throw new Error('Zu viele Aufnahmen für einen einzelnen Speicherdurchlauf.');
      }
    }
  };
  walk(target, 0, '');
  return files;
}

function unlinkFile(filename) {
  fs.unlinkSync(filename);
  if (/\.mp4$/i.test(filename)) {
    try { fs.unlinkSync(filename + '.complete'); } catch {}
  }
}

function archiveRate(files) {
  const size = files.reduce((total, file) => total + file.size, 0);
  const oldest = files.reduce((time, file) => Math.min(time, file.mtimeMs), Infinity);
  const newest = files.reduce((time, file) => Math.max(time, file.mtimeMs), 0);
  const span = files.length ? Math.max(0.25, (newest - oldest) / 86400000) : 0;
  return { size, daily: span ? Math.round(size / span) : 0, newest };
}

function reserveGoal(args, disk) {
  const start = args.minFreeSpaceGb || 0;
  const capacity = disk.totalBytes / 1024 ** 3;
  if (!start || capacity < start + 10) return start;
  return args.continueReserve || disk.freeBytes <= start * 1024 ** 3 ? start + 10 : start;
}

function retentionPlan(files, args, freeBytes, now = Date.now()) {
  const selected = [];
  let free = freeBytes;
  for (const file of [...files].sort((first, second) => first.mtimeMs - second.mtimeMs)) {
    if (now - file.mtimeMs < 5 * 60000) continue;
    const expired = args.maxDays > 0 && now - file.mtimeMs > args.maxDays * 86400000;
    const emergency = args.minFreeSpaceGb > 0 && free < (args.goalGb ?? args.minFreeSpaceGb) * 1024 ** 3;
    if (!expired && !emergency) continue;
    selected.push({ ...file, reason: expired ? 'age' : 'reserve' });
    free += file.size;
  }
  return selected;
}

function recordingPresence(target) {
  let inspected = 0;
  const walk = (directory, depth) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (++inspected > 2000) return undefined;
      if (entry.name.startsWith('.') || /\.(?:partial|tmp)\./i.test(entry.name)) continue;
      if (entry.isFile() && /\.(?:mp4|m4s|ts)$/i.test(entry.name)) return true;
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (depth >= 16) return undefined;
        const found = walk(path.join(directory, entry.name), depth + 1);
        if (found !== false) return found;
      }
    }
    return false;
  };
  try { return walk(target, 0); } catch { return undefined; }
}

function execute(operation, args) {
  const target = args.path ? path.resolve(args.path) : '';
  if (operation === 'mkdir') {
    volumeFor(target, args.expectedMount);
    fs.mkdirSync(target, { recursive: true });
    return {};
  }
  if (operation === 'stat') {
    volumeFor(target, args.expectedMount);
    const stat = fs.statSync(target);
    return { size: stat.size, mtimeMs: stat.mtimeMs, isFile: stat.isFile() };
  }
  if (operation === 'statMany') {
    return args.paths.map(filename => {
      try { return { path: filename, ...execute('stat', { path: filename }) }; }
      catch { return { path: filename, isFile: false }; }
    });
  }
  if (operation === 'unlink') { volumeFor(target, args.expectedMount); unlinkFile(target); return {}; }
  if (operation === 'rename') { volumeFor(target, args.expectedMount); fs.renameSync(args.source, target); return {}; }
  if (operation === 'unlinkMany') {
    const deleted = [];
    for (const filename of args.paths) {
      try { volumeFor(filename); unlinkFile(filename); deleted.push(filename); } catch {}
    }
    return deleted;
  }
  if (operation === 'chmod') { volumeFor(target, args.expectedMount); fs.chmodSync(target, 0o775); return {}; }
  if (operation === 'discover') {
    const volumes = [];
    for (const root of process.platform === 'darwin' ? ['/Volumes'] : ['/mnt', '/media', '/run/media']) {
      try {
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
          const filename = path.join(root, entry.name);
          try { volumes.push({ name: entry.name, path: filename, suggestedPath: path.join(filename, 'onvif-recordings'), ...probe(filename) }); } catch {}
        }
      } catch {}
    }
    const stat = fs.statfsSync(process.cwd());
    volumes.unshift({ name: 'Interner Speicher (App-Verzeichnis)', path: path.resolve('data/recordings'), suggestedPath: path.resolve('data/recordings'), totalBytes: Number(stat.blocks) * Number(stat.bsize), freeBytes: Number(stat.bavail) * Number(stat.bsize) });
    return volumes;
  }
  let created = false;
  if (operation === 'test' && args.autoCreate) {
    volumeFor(target, args.expectedMount);
    created = !fs.existsSync(target);
    fs.mkdirSync(target, { recursive: true });
  }
  const disk = probe(target, operation === 'test' || operation === 'probe', args.expectedMount);
  if (operation === 'retention' || operation === 'retentionDelete') fs.accessSync(target, fs.constants.W_OK);
  if (operation === 'probe' || operation === 'probeRead' || operation === 'test') return { ...disk, created, ...(args.checkRecordings ? { hasRecordings: recordingPresence(target) } : {}) };
  if (operation === 'inventory') return { ...disk, files: inventory(target, args) };
  if (operation === 'recordingHealth') {
    const cameras = [];
    for (const id of args.cameraIds) {
      if (!id || id === '.' || id === '..' || path.basename(id) !== id) continue;
      const directory = path.join(target, id);
      const files = [];
      try {
        if (!fs.lstatSync(directory).isDirectory()) throw new Error('Kameraordner fehlt.');
        const names = fs.readdirSync(directory).filter(name => !name.startsWith('.') && !/\.(?:partial|tmp)\./i.test(name) && /\.mp4$/i.test(name)).sort().reverse().slice(0, 4);
        for (const name of names) {
          const fullPath = path.join(directory, name);
          try {
            const stat = fs.lstatSync(fullPath);
            if (!stat.isFile()) continue;
            let duration = null;
            try { duration = Number(fs.readFileSync(fullPath + '.complete', 'utf8')); } catch {}
            files.push({ fullPath, name, size: stat.size, mtimeMs: stat.mtimeMs, duration: duration > 0 && Number.isFinite(duration) ? duration : null });
          } catch {}
        }
      } catch {}
      cameras.push({ id, files });
    }
    return { ...disk, cameras };
  }
  if (operation === 'stats') {
    const files = inventory(target, { recursive: true });
    const {size, daily} = archiveRate(files);
    const cameras = new Map();
    for (const file of files) {
      const camera = cameras.get(file.cameraId) || { cameraId: file.cameraId, bytes: 0, files: 0, last24hBytes: 0 };
      camera.bytes += file.size; camera.files++;
      if (Date.now() - file.mtimeMs <= 86400000) camera.last24hBytes += file.size;
      cameras.set(file.cameraId, camera);
    }
    return { ...disk, archiveKnown: true, cameraUsage: [...cameras.values()].sort((first, second) => second.last24hBytes - first.last24hBytes), recordingsCount: files.length, recordingsSizeBytes: size, estimatedDailyBytes: daily, estimatedDaysRemaining: daily && disk.freeBytes ? Math.max(1, Math.floor(disk.freeBytes / daily)) : null };
  }
  if (operation === 'retentionPreview') {
    const files = inventory(target, { recursive: true });
    const selected = retentionPlan(files, { ...args, goalGb: reserveGoal(args, disk) }, disk.freeBytes);
    if (!selected.length) {
      const {daily, newest} = archiveRate(files);
      const oldest = files.sort((first, second) => first.mtimeMs - second.mtimeMs).slice(0, 3);
      return {
        device: fs.statSync(target).dev, candidates: [], freedBytes: 0,
        outlook: {
          free: disk.freeBytes, threshold: (args.minFreeSpaceGb || 0) * 1024 ** 3,
          days: args.maxDays || 0, daily: Date.now() - newest < 86400000 ? daily : 0,
          oldest: oldest.map(({name,cameraId,size,mtimeMs}) => ({name,cameraId,size,mtimeMs})),
        },
      };
    }
    if (selected.length > 5000) throw new Error('Mehr als 5000 betroffene Clips. Aufbewahrungsregeln enger wählen und erneut prüfen.');
    return { device: fs.statSync(target).dev, candidates: selected.map(file => ({ ...file, ino: fs.lstatSync(file.fullPath).ino })), freedBytes: selected.reduce((sum, file) => sum + file.size, 0) };
  }
  if (operation === 'retentionDelete') {
    if (fs.statSync(target).dev !== args.device) throw new Error('Laufwerk seit der Vorschau geändert. Erneut prüfen.');
    if (!Array.isArray(args.candidates) || args.candidates.length > 5000) throw new Error('Ungültige Bereinigungsvorschau.');
    const root = fs.realpathSync(target);
    const deletedPaths = [];
    let deleteError;
    let freedBytes = 0;
    for (const file of args.candidates) {
      try {
        const canonical = fs.realpathSync(file.fullPath);
        const stat = fs.lstatSync(file.fullPath);
        if (!inside(root, canonical) || !stat.isFile() || stat.ino !== file.ino || stat.size !== file.size || stat.mtimeMs !== file.mtimeMs || Date.now() - stat.mtimeMs < 5 * 60000) continue;
        unlinkFile(file.fullPath); deletedPaths.push(file.fullPath); freedBytes += file.size;
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        deleteError = `Löschen von ${file.name} fehlgeschlagen (${error.code || error.message}). Bereinigung gestoppt.`;
        break;
      }
    }
    const after = probe(target, false, disk.mount);
    return { deletedPaths, deletedFiles: deletedPaths.length, freeBefore: disk.freeBytes, freeAfter: after.freeBytes, error: deleteError, freedBytes: Math.max(0, after.freeBytes - disk.freeBytes), skippedFiles: args.candidates.length - deletedPaths.length };
  }
  if (operation === 'retention') {
    const goalGb = reserveGoal(args, disk);
    if (args.reserveOnly && disk.freeBytes >= goalGb * 1024 ** 3) return {deletedFiles:0, deletedPaths:[], freedBytes:0, skipped:true};
    if (args.reserveOnly && args.assigned === false && recordingPresence(target) === false) {
      return {deletedFiles:0, deletedPaths:[], freedBytes:0, skipped:true};
    }
    const files = retentionPlan(inventory(target, { recursive: true }), {...args, goalGb}, disk.freeBytes);
    const deletedPaths = [];
    let freedBytes = 0;
    for (const file of files) {
      if (deletedPaths.length >= 200 || freedBytes >= (args.retry ? 512 * 1024 ** 2 : 1024 ** 3)) break;
      try {
        const stat = fs.lstatSync(file.fullPath);
        if (!stat.isFile() || stat.size !== file.size || stat.mtimeMs !== file.mtimeMs || String(stat.dev) !== disk.volumeId) continue;
        unlinkFile(file.fullPath); deletedPaths.push(file.fullPath); freedBytes += file.size;
      } catch (error) {
        if (error.code !== 'ENOENT') {
          if (!deletedPaths.length) throw error;
          break;
        }
      }
    }
    const clean = (directory, depth = 0) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) clean(path.join(directory, entry.name), depth + 1);
      }
      if (depth > 1 && fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
    };
    if (deletedPaths.length) { try { clean(target); } catch {} }
    let after = probe(target, false, disk.mount);
    if (deletedPaths.length && after.freeBytes <= disk.freeBytes && require.main === module) {
      const wait = new Int32Array(new SharedArrayBuffer(4));
      for (let attempt = 0; attempt < 3 && after.freeBytes <= disk.freeBytes; attempt++) {
        Atomics.wait(wait, 0, 0, 2000);
        after = probe(target, false, disk.mount);
      }
    }
    const error = !deletedPaths.length && disk.freeBytes < args.minFreeSpaceGb * 1024 ** 3 && (args.assigned || files.length || recordingPresence(target))
      ? 'Puffer unterschritten, aber keine löschbaren Clips gefunden. Pfad, Alter und Schreibzugriff prüfen.' : undefined;
    const continueReserve = goalGb > args.minFreeSpaceGb && after.freeBytes < goalGb * 1024 ** 3 && deletedPaths.length > 0;
    return { deletedPaths, deletedFiles: deletedPaths.length, removedBytes: freedBytes, freeBefore: disk.freeBytes, freeAfter: after.freeBytes, goalGb, continueReserve, freedBytes: Math.max(0, after.freeBytes - disk.freeBytes), error };
  }
  throw new Error(`Unbekannter Speicherauftrag: ${operation}`);
}

if (require.main === module) {
  process.once('message', ({ operation, args }) => {
    try {
      if (operation === 'stream') {
        volumeFor(path.resolve(args.path), args.expectedMount);
        const input = fs.createReadStream(args.path, { start: args.start, end: args.end, highWaterMark: 1024 * 1024 });
        input.once('open', () => process.send({ ok: true }));
        input.once('error', error => process.send({ ok: false, error: error.message, code: error.code }, () => process.disconnect()));
        process.stdout.once('finish', () => process.disconnect());
        input.once('end', () => process.stdout.end());
        input.pipe(process.stdout, { end: false });
        return;
      }
      const result = execute(operation, args);
      process.send({ ok: true, result }, () => process.disconnect());
    } catch (error) {
      process.send({ ok: false, error: error.message, code: error.code }, () => process.disconnect());
    }
  });
  process.on('disconnect', () => process.exit());
}

module.exports = { execute, volumeFor, verifyMount, retentionPlan, reserveGoal };
