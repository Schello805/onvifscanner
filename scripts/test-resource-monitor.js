const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { buildSync } = require('esbuild');
const { createResourceMonitor } = require('./resource-monitor');
const { RESOURCE_HISTORY_LIMIT } = require('./resource-history');

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nvr-resource-monitor-'));
  const filename = path.join(directory, 'data/resource-history.json');
  const key = Symbol.for('onvifscanner.resourceMonitor');
  const oldMonitor = globalThis[key];
  let time = Date.UTC(2026, 11, 22, 10);
  let samples = 0;
  let callback;
  let failSampling = false;
  const sample = async () => {
    samples++;
    if (failSampling) throw new Error('test sample failure');
    return { available: true, mode: 'combined', sampledAt: new Date(time).toISOString(), groups: [{ id: 'combined', cpuPercent: 20, ramPercent: 10, processes: 1 }], notes: [] };
  };
  const options = { directory, sample, now: () => time, schedule: action => { callback = action; return 1; }, cancel: () => {} };
  let monitor = createResourceMonitor(options);
  let restored;
  let denied;
  try {
    await monitor.start();
    await monitor.flush();
    assert.equal(samples, 1);
    assert.equal(monitor.read().history.length, 1);
    for (let index = 0; index < 12; index++) {
      time += 5000;
      callback();
      await monitor.collect();
    }
    assert.equal(samples, 13);
    assert.equal(monitor.read().history.length, 13);
    const source = buildSync({ entryPoints: ['src/app/api/system/resources/route.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external' });
    const route = new Module(path.join(directory, 'route.cjs'), module);
    globalThis[key] = monitor;
    route._compile(source.outputFiles[0].text, path.join(directory, 'route.cjs'));
    const report = await (await route.exports.GET()).json();
    assert.equal(report.backgroundCollection, true);
    assert.equal(report.history.length, 13);
    assert.equal(samples, 13);
    await monitor.stop();
    const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
    assert.equal(saved.history.length, 13);
    assert.equal((await fs.stat(filename)).mode & 0o777, 0o600);
    time += 5000;
    restored = createResourceMonitor(options);
    await restored.start();
    assert.equal(restored.read().history.length, 14);
    failSampling = true;
    time += 5000;
    await restored.collect();
    assert.equal(restored.read().samplingError, true);
    assert.equal(restored.read().history.length, 14);
    failSampling = false;
    for (let index = 0; index < 400; index++) { time += 5000; await restored.collect(); }
    assert.equal(restored.read().samplingError, false);
    assert.equal(restored.read().history.length, RESOURCE_HISTORY_LIMIT);
    await restored.stop();
    let writeDenied = true;
    denied = createResourceMonitor({ ...options, fileSystem: { ...fs, writeFile: (...args) => writeDenied ? Promise.reject(new Error('test permission denied')) : fs.writeFile(...args) } });
    await denied.start();
    await denied.flush();
    assert.equal(denied.read().persistenceError, true);
    assert.ok(denied.read().history.length > 0);
    writeDenied = false;
    await denied.flush();
    assert.equal(denied.read().persistenceError, false);
    await denied.stop();
    const files = await fs.readdir(path.dirname(filename));
    assert.deepEqual(files, ['resource-history.json']);
    console.log('Background resource monitor passed: browser-free sampling, bundled API reuse, atomic persistence, restart restore, bounded history and failure/recovery.');
  } finally {
    await monitor.stop(); await restored?.stop(); await denied?.stop();
    if (oldMonitor === undefined) delete globalThis[key]; else globalThis[key] = oldMonitor;
    await fs.rm(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
