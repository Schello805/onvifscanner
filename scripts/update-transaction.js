const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, fork } = require('node:child_process');

const dependencyKey = (pkg, lock) => {
  if (lock) {
    delete lock.name; delete lock.version;
    if (lock.packages?.['']) { delete lock.packages[''].name; delete lock.packages[''].version; }
  }
  return JSON.stringify([pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies, lock]);
};
function updateTransaction({ directory = process.cwd(), run = (command, args) => execFileSync(command, args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }), removeBackup = target => fs.rmSync(target, { recursive: true, force: true }) } = {}) {
  const filename = path.join(directory, 'data/.update-state/transaction.json');
  const dist = path.join(directory, '.next');
  const backup = path.join(directory, '.next-known-good');
  const read = () => JSON.parse(fs.readFileSync(filename, 'utf8'));
  const save = value => {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    const temporary = filename + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(temporary, filename);
  };
  const checkpoint = (originalCommit, observedVersion) => {
    if (fs.existsSync(filename) || fs.existsSync(backup)) throw new Error('Unabgeschlossene Aktualisierung vorhanden. Zuerst rollback oder commit ausführen.');
    let release = null;
    const metadata = path.join(dist, 'runtime-release.json');
    if (fs.existsSync(metadata)) {
      release = JSON.parse(fs.readFileSync(metadata, 'utf8'));
      if (release.dirty || !release.commit) throw new Error('Der laufende Build stammt nicht aus einem sauberen Git-Stand. Vor einem Update manuell sichern.');
    }
    const commit = String(release?.commit || originalCommit || run('git', ['rev-parse', 'HEAD'])).trim();
    if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error('Ungültiger Ausgangscommit');
    const pkg = JSON.parse(run('git', ['show', `${commit}:package.json`]));
    if ((release && release.version !== pkg.version) || (observedVersion && observedVersion !== pkg.version)) throw new Error('Aktiver Build und gesicherter Quellstand passen nicht zusammen; Update wurde vor der Aktivierung abgebrochen.');
    let lock = null;
    let schema = '';
    try { lock = JSON.parse(run('git', ['show', `${commit}:package-lock.json`])); } catch {}
    try { schema = run('git', ['show', `${commit}:prisma/schema.prisma`]); } catch {}
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    const markers = Object.fromEntries(['dependencies.sha256', 'prisma-schema.sha256'].map(name => {
      try { return [name, fs.readFileSync(path.join(path.dirname(filename), name), 'utf8')]; } catch { return [name, null]; }
    }));
    fs.writeFileSync(filename, JSON.stringify({ commit, version: pkg.version, dependencies: dependencyKey(pkg, lock), schema, markers, backupTaken: false, hadBuild: fs.existsSync(path.join(dist, 'BUILD_ID')) }), { flag: 'wx', mode: 0o600 });
  };
  const preserve = () => {
    const state = read();
    if (state.backupTaken) return;
    if (fs.existsSync(backup)) throw new Error('Ungeklärter vorheriger Build vorhanden');
    if (fs.existsSync(path.join(dist, 'BUILD_ID'))) { fs.renameSync(dist, backup); state.backupTaken = true; }
    save(state);
  };
  const activate = () => {
    const stage = path.join(directory, '.next-staging');
    if (!fs.existsSync(path.join(stage, 'BUILD_ID'))) throw new Error('Kein vollständiger Staging-Build');
    preserve();
    if (fs.existsSync(dist)) throw new Error('Aktives Build-Verzeichnis ist nicht frei');
    fs.renameSync(stage, dist);
  };
  const commit = () => {
    const state = read();
    state.verified = true;
    save(state);
    try {
      removeBackup(backup);
      fs.rmSync(filename, { force: true });
      return { cleanupPending: false };
    } catch (error) {
      state.cleanupPending = true;
      save(state);
      console.warn('[Update] Neue Version ist bestätigt; alte Sicherungen konnten nicht vollständig bereinigt werden:', error.message);
      return { cleanupPending: true };
    }
  };
  const rollback = () => {
    const state = read();
    if (state.verified) throw new Error('Neue Version ist bereits bestätigt. Offene Backup-Bereinigung mit commit abschließen, keinen ungeprüften Rollback starten.');
    if (!state.hadBuild) throw new Error('Kein vorheriger Produktionsbuild vorhanden. Dienste bleiben gestoppt; Installation manuell prüfen.');
    const current = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    if (!fs.existsSync(backup) && state.backupTaken) throw new Error('Gesicherter Build fehlt; automatischer Start wurde verweigert');
    const lockFile = path.join(directory, 'package-lock.json');
    const lock = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, 'utf8')) : null;
    run('git', ['reset', '--hard', state.commit]);
    if (dependencyKey(current, lock) !== state.dependencies) run('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund']);
    if (state.schema) run('npx', ['--no-install', 'prisma', 'generate']);
    if (fs.existsSync(backup)) {
      fs.rmSync(dist, { recursive: true, force: true });
      fs.renameSync(backup, dist);
    }
    fs.rmSync(path.join(directory, '.next-staging'), { recursive: true, force: true });
    for (const [name, value] of Object.entries(state.markers || {})) {
      const marker = path.join(path.dirname(filename), name);
      if (value === null) fs.rmSync(marker, { force: true }); else fs.writeFileSync(marker, value);
    }
    fs.rmSync(filename, { force: true });
    return state;
  };
  const assertSchema = () => {
    const current = fs.existsSync(path.join(directory, 'prisma/schema.prisma')) ? fs.readFileSync(path.join(directory, 'prisma/schema.prisma'), 'utf8') : '';
    if (current !== read().schema) throw new Error('Datenbankschema geändert. Automatisches Update wurde gestoppt; Migration muss kontrolliert vorbereitet werden.');
  };
  return { checkpoint, preserve, activate, commit, rollback, assertSchema };
}

async function waitForHealth(url, expected, { timeoutMs = 60000, request = fetch, sleep = delay => new Promise(resolve => setTimeout(resolve, delay)) } = {}) {
  const deadline = Date.now() + timeoutMs;
  let matches = 0;
  while (Date.now() < deadline) {
    try {
      const response = await request(url, { cache: 'no-store', signal: AbortSignal.timeout(2000) });
      const state = await response.json();
      if (response.ok && state.ok && state.version === expected.version && (state.buildId === expected.buildId || (expected.allowLegacy && !state.buildId))) {
        if (++matches >= 3) return;
      } else matches = 0;
    } catch { matches = 0; }
    await sleep(500);
  }
  throw new Error('Neue Version ist nicht stabil gestartet oder antwortet mit falscher Build-ID.');
}

async function preflight(directory, distName) {
  const child = fork(path.join(__dirname, 'preflight-web.js'), [distName], { cwd: directory, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Preflight-Start überschreitet Zeitlimit')), 30000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('Preflight-Prozess wurde beendet')); });
      const ready = value => {
        if (!Number.isInteger(value?.port) || value.port < 1 || value.port > 65535) return;
        clearTimeout(timer); child.off('message', ready); resolve(value.port);
      };
      child.on('message', ready);
    });
    await waitForHealth(`http://127.0.0.1:${port}/api/health`, {
      version: JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')).version,
      buildId: fs.readFileSync(path.join(directory, distName, 'BUILD_ID'), 'utf8').trim(),
    }, { timeoutMs: 10000 });
  } finally {
    if (child.exitCode === null && child.signalCode === null) await new Promise(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      if (child.connected) child.disconnect(); else child.kill('SIGTERM');
    });
  }
}

async function main() {
  const command = process.argv[2];
  const directory = process.cwd();
  const transaction = updateTransaction({ directory });
  if (command === 'backup') {
    const databaseUrl = `file:${path.join(directory, 'data/onvifscanner.db')}`;
    if (process.env.DATABASE_URL && process.env.DATABASE_URL !== databaseUrl) throw new Error('Abweichender Datenbankpfad: automatisches Update unterstützt nur die Standard-SQLite-Datei. Backup und Migration manuell prüfen.');
    return require(path.join(directory, 'scripts/backup-database')).backupDatabase({ databaseUrl });
  }
  if (command === 'assert-schema') return transaction.assertSchema();
  if (command === 'is-current') {
    const release = JSON.parse(fs.readFileSync('.next/runtime-release.json', 'utf8'));
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    if (release.dirty || release.commit !== process.argv[3] || release.version !== pkg.version) throw new Error('Aktiver Build entspricht nicht dem ausgecheckten Quellstand.');
    return waitForHealth(process.env.UPDATE_HEALTH_URL || `http://127.0.0.1:${process.env.PORT || 3000}/api/health`, { version: pkg.version, buildId: fs.readFileSync('.next/BUILD_ID', 'utf8').trim() }, { timeoutMs: 3000 });
  }
  if (command === 'assert-offline') {
    try { await fetch(process.env.UPDATE_HEALTH_URL || `http://127.0.0.1:${process.env.PORT || 3000}/api/health`, { signal: AbortSignal.timeout(1500) }); }
    catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') return;
      throw new Error('Unverwalteter Serverstatus ist nicht sicher prüfbar. Prozess vor dem Update manuell stoppen.');
    }
    throw new Error('Auf dem App-Port läuft ein nicht verwalteter Prozess. Erst manuell stoppen oder systemd/PM2 verwenden.');
  }
  if (command === 'checkpoint') {
    if (process.env.NEXT_DIST_DIR && process.env.NEXT_DIST_DIR !== '.next') throw new Error('Automatische Aktivierung unterstützt nur NEXT_DIST_DIR=.next. Abweichenden Aufbau manuell aktualisieren.');
    let observedVersion;
    try {
      const response = await fetch(process.env.UPDATE_HEALTH_URL || `http://127.0.0.1:${process.env.PORT || 3000}/api/health`, { signal: AbortSignal.timeout(1000), cache: 'no-store' });
      if (response.ok) observedVersion = (await response.json()).version;
    } catch {}
    return transaction.checkpoint(process.argv[3], observedVersion);
  }
  if (command === 'preflight') return preflight(directory, process.argv[3] || '.next-staging');
  if (command === 'health') return waitForHealth(process.env.UPDATE_HEALTH_URL || `http://127.0.0.1:${process.env.PORT || 3000}/api/health`, { version: JSON.parse(fs.readFileSync('package.json', 'utf8')).version, buildId: fs.readFileSync('.next/BUILD_ID', 'utf8').trim(), allowLegacy: process.env.UPDATE_ALLOW_LEGACY_HEALTH === 'true' });
  if (!['checkpoint', 'preserve', 'activate', 'commit', 'rollback'].includes(command)) throw new Error('Unbekannter Update-Schritt');
  transaction[command](process.argv[3]);
}
if (require.main === module) {
  let finished = false;
  process.once('beforeExit', () => { if (!finished) { console.error('[Update] Prüfung wurde nicht vollständig abgeschlossen.'); process.exitCode = 1; } });
  main().then(() => { finished = true; }).catch(error => { finished = true; console.error('[Update]', error.message); process.exitCode = 1; });
}
module.exports = { updateTransaction, waitForHealth, preflight };
