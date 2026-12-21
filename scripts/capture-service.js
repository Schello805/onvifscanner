process.env.TZ = process.env.TZ || 'Europe/Berlin';
process.env.ONVIF_CAPTURE_ROLE = 'worker';
const path = require('node:path');
if (!process.env.DATABASE_URL) process.env.DATABASE_URL = 'file:' + path.resolve('data/onvifscanner.db');
require('node:dns').setDefaultResultOrder('ipv4first');
const { claimCaptureOwner } = require('./capture-owner');
const { createMediaRuntime } = require('./media-runtime');
const { createCaptureApi } = require('./capture-api');
const { getInternalWorkerToken } = require('./security');

async function main() {
  const release = claimCaptureOwner();
  const media = createMediaRuntime();
  let api;
  let monitor;
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    const deadline = setTimeout(() => process.exit(1), 12000);
    try {
      api?.closeAllConnections();
      await Promise.all([media.stop(), monitor?.stopMonitor(), api ? new Promise(resolve => api.close(resolve)) : Promise.resolve()]);
    } finally { release(); clearTimeout(deadline); }
  };
  process.once('SIGTERM', () => void stop().then(() => process.exit(0)));
  process.once('SIGINT', () => void stop().then(() => process.exit(0)));
  try {
    await require('./runtime-settings').initializeRuntimeSettings();
    if (closing) return;
    const { POST } = require(path.resolve(process.env.NEXT_DIST_DIR || '.next', 'capture-thumbnail.cjs'));
    getInternalWorkerToken();
    api = createCaptureApi({ thumbnail: POST });
    const port = Number(process.env.CAPTURE_API_PORT || 3101);
    await new Promise((resolve, reject) => { api.once('error', reject); api.listen(port, '127.0.0.1', resolve); });
    if (closing) return;
    process.env.MONITOR_THUMBNAIL_BASE_URL = `http://127.0.0.1:${api.address().port}`;
    await media.start();
    monitor = require('./monitor');
    monitor.startMonitor();
    console.log('[Capture] Aufnahme und Analyse laufen unabhängig vom Web-Frontend.');
  } catch (error) { await stop(); throw error; }
}
if (require.main === module) main().catch(error => { console.error('[Capture]', error.message); process.exit(1); });
module.exports = { main };
