const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

function serviceActive(directory) {
  try {
    execFileSync('systemctl', ['is-active', '--quiet', 'onvifscanner.service'], { stdio: 'ignore' });
    const workingDirectory = execFileSync('systemctl', ['show', '-p', 'WorkingDirectory', '--value', 'onvifscanner.service'], { encoding: 'utf8' }).trim();
    return fs.realpathSync(workingDirectory) === fs.realpathSync(directory);
  } catch {
    return false;
  }
}

function runNext(directory, envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [require.resolve('next/dist/bin/next'), 'build'],
      {
        cwd: directory,
        stdio: 'inherit',
        env: {
          ...process.env,
          NEXT_TELEMETRY_DISABLED: '1',
          ...envOverrides,
        },
      }
    );
    const interrupt = signal => child.kill(signal);
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    const cleanup = () => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    };
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', async code => {
      cleanup();
      if (code !== 0) { resolve(code ?? 1); return; }
      try {
        await require('./compile-capture-api').compileCaptureApi(directory, envOverrides.NEXT_DIST_DIR || process.env.NEXT_DIST_DIR || '.next');
        resolve(0);
      } catch (error) { reject(error); }
    });
  });
}

async function build({
  directory = process.cwd(),
  isServiceActive = serviceActive,
  run = runNext,
  stageOnly = process.env.BUILD_STAGE_ONLY === 'true',
} = {}) {
  const distName = process.env.NEXT_DIST_DIR || '.next';
  const dist = path.resolve(directory, distName);
  if (dist === path.resolve(directory) || !dist.startsWith(`${path.resolve(directory)}${path.sep}`)) {
    throw new Error('NEXT_DIST_DIR muss ein Unterverzeichnis des Projekts sein.');
  }

  // In stageOnly mode, build into an isolated staging directory (.next-staging) while onvifscanner.service stays online!
  if (stageOnly) {
    const stageName = `${distName}-staging`;
    const stageDist = path.resolve(directory, stageName);
    const lock = `${dist}.build-lock`;
    if (fs.existsSync(lock)) {
      const pid = Number(fs.readFileSync(lock, 'utf8'));
      let alive = Number.isInteger(pid) && pid > 0;
      if (alive) {
        try { process.kill(pid, 0); } catch (error) { alive = error.code !== 'ESRCH'; }
      }
      if (alive) throw new Error(`Ein Build läuft bereits (PID ${pid}).`);
      fs.rmSync(lock, { force: true });
    }
    const descriptor = fs.openSync(lock, 'wx');
    fs.writeFileSync(descriptor, String(process.pid));
    fs.closeSync(descriptor);
    try {
      fs.rmSync(stageDist, { recursive: true, force: true });
      // Copy previous webpack cache into staging dir so incremental compilation finishes 3x faster
      const existingCache = path.join(dist, 'cache', 'webpack');
      const stageCache = path.join(stageDist, 'cache', 'webpack');
      if (fs.existsSync(existingCache)) {
        try {
          fs.mkdirSync(path.dirname(stageCache), { recursive: true });
          fs.cpSync(existingCache, stageCache, { recursive: true });
        } catch {
          // ignore cache copy error
        }
      }
      const code = await run(directory, { NEXT_DIST_DIR: stageName });
      if (code !== 0 || !fs.existsSync(path.join(stageDist, 'BUILD_ID'))) {
        fs.rmSync(stageDist, { recursive: true, force: true });
        throw new Error(`Next.js Staging-Build fehlgeschlagen (Status ${code}); laufender Dienst bleibt unberührt.`);
      }
    } finally {
      fs.rmSync(lock, { force: true });
    }
    return;
  }

  if (isServiceActive(directory)) {
    throw new Error('Build abgebrochen: onvifscanner.service läuft noch. Zuerst systemctl stop onvifscanner ausführen; Aufnahme pausiert während des Builds.');
  }
  const lock = `${dist}.build-lock`;
  const backup = `${dist}-build-backup`;
  if (fs.existsSync(lock)) {
    const pid = Number(fs.readFileSync(lock, 'utf8'));
    let alive = Number.isInteger(pid) && pid > 0;
    if (alive) {
      try { process.kill(pid, 0); } catch (error) { alive = error.code !== 'ESRCH'; }
    }
    if (alive) throw new Error(`Ein Build läuft bereits (PID ${pid}).`);
    fs.rmSync(lock);
  }
  const descriptor = fs.openSync(lock, 'wx');
  fs.writeFileSync(descriptor, String(process.pid));
  fs.closeSync(descriptor);
  let backedUp = false;
  let buildStarted = false;
  try {
    const hasBuild = folder => fs.existsSync(path.join(folder, 'BUILD_ID'));
    if (hasBuild(backup)) {
      fs.rmSync(dist, { recursive: true, force: true });
      fs.renameSync(backup, dist);
    }
    if (hasBuild(dist)) {
      fs.rmSync(backup, { recursive: true, force: true });
      fs.renameSync(dist, backup);
      backedUp = true;
      // Preserve webpack cache so Next.js doesn't recompile unchanged modules from scratch!
      const backupCache = path.join(backup, 'cache', 'webpack');
      const newCache = path.join(dist, 'cache', 'webpack');
      if (fs.existsSync(backupCache)) {
        try {
          fs.mkdirSync(path.dirname(newCache), { recursive: true });
          fs.renameSync(backupCache, newCache);
        } catch {
          // ignore if cross-device or busy
        }
      }
    } else {
      fs.rmSync(dist, { recursive: true, force: true });
    }
    buildStarted = true;
    const code = await run(directory);
    if (code !== 0 || !hasBuild(dist)) throw new Error(`Next.js Build fehlgeschlagen (Status ${code}); kein neuer Produktionsbuild veröffentlicht.`);
    if (backedUp) fs.rmSync(backup, { recursive: true, force: true });
  } catch (error) {
    if (buildStarted) fs.rmSync(dist, { recursive: true, force: true });
    if (backedUp) {
      fs.renameSync(backup, dist);
      console.error('Vorheriger Produktionsbuild wiederhergestellt. Dienst bleibt gestoppt; Code/Abhängigkeiten vor einem Neustart prüfen.');
    }
    throw error;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

if (require.main === module) {
  build().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { build };
