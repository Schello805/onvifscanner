const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { internalRtspEnvironment } = require('./legacy-rtsp-source');

function createMediaRuntime({ directory = process.cwd(), spawnProcess = spawn, environment = internalRtspEnvironment, schedule = setTimeout, cancel = clearTimeout } = {}) {
  let child = null;
  let timer = null;
  let starting = false;
  let stopped = false;
  const start = async () => {
    if (stopped || child || starting) return;
    const binary = [path.join(directory, 'mediamtx-v1.23.0'), path.join(directory, 'mediamtx'), '/usr/local/bin/mediamtx', '/usr/bin/mediamtx'].find(filename => fs.existsSync(filename));
    if (!binary) throw new Error('MediaMTX nicht gefunden. Aufnahme und Live-Streams sind nicht verfügbar.');
    starting = true;
    try {
      const env = await environment();
      if (stopped) return;
      const config = path.join(directory, 'mediamtx.yml');
      const processChild = spawnProcess(binary, fs.existsSync(config) ? [config] : [], {
        cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, MTX_HLS: process.env.MTX_HLS ?? 'yes', MTX_HLSADDRESS: process.env.MTX_HLSADDRESS ?? '127.0.0.1:8888', MTX_HLSVARIANT: process.env.MTX_HLSVARIANT ?? 'lowLatency', MTX_HLSSEGMENTCOUNT: String(Math.max(7, Number(process.env.MTX_HLSSEGMENTCOUNT) || 7)), MTX_HLSSEGMENTDURATION: process.env.MTX_HLSSEGMENTDURATION ?? '1s', MTX_HLSPARTDURATION: process.env.MTX_HLSPARTDURATION ?? '250ms' },
      });
      child = processChild;
      require('./recording-pressure').monitorQueues(child, directory, env.MTX_WRITEQUEUESIZE);
      processChild.once('error', error => console.error('[MediaMTX]', error.message));
      processChild.once('close', () => {
        if (child !== processChild) return;
        child = null;
        if (!stopped) timer = schedule(() => { timer = null; void start().catch(error => console.error('[MediaMTX]', error.message)); }, 2000);
      });
    } catch (error) {
      if (!stopped && !timer) timer = schedule(() => { timer = null; void start().catch(failure => console.error('[MediaMTX]', failure.message)); }, 2000);
      throw error;
    } finally { starting = false; }
  };
  const stop = async () => {
    stopped = true;
    if (timer) cancel(timer);
    timer = null;
    const current = child;
    if (!current) return;
    await new Promise(resolve => {
      const deadline = setTimeout(() => { current.kill('SIGKILL'); resolve(); }, 5000);
      current.once('close', () => { clearTimeout(deadline); resolve(); });
      current.kill('SIGTERM');
    });
  };
  return { start, stop, get child() { return child; } };
}
module.exports = { createMediaRuntime };
