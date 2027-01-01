const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { RECORDING_COMPLETE_COMMAND } = require('./motion-recorder');
const { createMediaRuntime } = require('./media-runtime');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function until(check, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Lokaler RTSP-Test hat das Zeitlimit überschritten.');
}

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onvif-rtsp-'));
  const port = await freePort();
  const videoDirectory = path.join(directory, 'camera');
  await fs.mkdir(videoDirectory);
  await fs.mkdir(path.join(directory, 'data'));
  const config = path.join(directory, 'mediamtx.yml');
  await fs.writeFile(config, [
    'logLevel: warn', 'rtsp: yes', `rtspAddress: 127.0.0.1:${port}`, 'protocols: [tcp]',
    'rtmp: no', 'hls: no', 'webrtc: no', 'srt: no', 'api: no', 'paths:', '  camera:',
    '    source: publisher', '    record: yes', '    recordFormat: fmp4', '    recordPartDuration: 1s',
    '    recordSegmentDuration: 5s', '    recordDeleteAfter: 0s',
    `    recordPath: ${JSON.stringify(path.join(directory, '%path', '%Y-%m-%d_%H-%M-%S-%f'))}`,
    `    runOnRecordSegmentComplete: ${JSON.stringify(RECORDING_COMPLETE_COMMAND)}`, '',
  ].join('\n'));
  await fs.symlink(process.env.MEDIAMTX_BIN || path.resolve('mediamtx'), path.join(directory, 'mediamtx'));
  const runtime = createMediaRuntime({ directory, environment: async () => ({ ...process.env, MTX_WRITEQUEUESIZE: '4096', MTX_MOQ: 'no', MTX_RTSPADDRESS: `127.0.0.1:${port}` }), spawnProcess: (binary, args, options) => spawn(binary, args, { ...options, env: { ...options.env, MTX_HLS: 'no' }, stdio: ['ignore', 'pipe', 'pipe'] }) });
  await runtime.start();
  const media = runtime.child;
  let log = '';
  media.stdout.on('data', chunk => { log = (log + chunk).slice(-8000); });
  media.stderr.on('data', chunk => { log = (log + chunk).slice(-8000); });
  const closed = new Promise(resolve => media.once('close', resolve));
  let publisher;
  let peakRssKb = 0;
  const sampler = setInterval(() => {
    try { peakRssKb = Math.max(peakRssKb, Number(execFileSync('ps', ['-o', 'rss=', '-p', String(media.pid)], { encoding: 'utf8' }).trim()) || 0); } catch {}
  }, 1000);
  try {
    await until(() => new Promise(resolve => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    }));
    const soakSeconds = Number(process.env.RTSP_SOAK_SECONDS || 7);
    if (!Number.isInteger(soakSeconds) || soakSeconds < 7 || soakSeconds > 900) throw new Error('RTSP_SOAK_SECONDS muss zwischen 7 und 900 liegen.');
    const publish = (seconds = 7) => spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=20',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', String(seconds), '-c:v', 'libx264',
      '-preset', 'ultrafast', '-threads', '1', '-g', '20', '-bf', '0', '-c:a', 'aac',
      '-f', 'rtsp', '-rtsp_transport', 'tcp', `rtsp://127.0.0.1:${port}/camera`,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    publisher = publish();
    const firstClosed = new Promise(resolve => publisher.once('close', resolve));
    const interruption = setTimeout(() => publisher.kill('SIGKILL'), 6300);
    await firstClosed;
    clearTimeout(interruption);
    await until(async () => (await fs.readdir(videoDirectory)).filter(file => file.endsWith('.complete')).length >= 2);
    const firstFiles = (await fs.readdir(videoDirectory)).filter(file => file.endsWith('.mp4'));
    assert.ok(firstFiles.length >= 2);
    publisher = publish(soakSeconds);
    let publisherError = '';
    publisher.stderr.on('data', chunk => { publisherError += chunk; });
    const code = await new Promise(resolve => publisher.once('close', resolve));
    assert.equal(code, 0, publisherError);
    await until(async () => (await fs.readdir(videoDirectory)).filter(file => file.endsWith('.complete')).length >= 4);
    const files = (await fs.readdir(videoDirectory)).filter(file => file.endsWith('.mp4'));
    assert.ok(files.length > firstFiles.length);
    let duration = 0;
    for (const file of files) {
      const fullPath = path.join(videoDirectory, file);
      const marker = Number(await fs.readFile(`${fullPath}.complete`, 'utf8'));
      assert.ok(marker > 0);
      const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', fullPath], { encoding: 'utf8' }));
      assert.ok(probe.streams.some(stream => stream.codec_type === 'video'));
      assert.ok(probe.streams.some(stream => stream.codec_type === 'audio'));
      duration += marker;
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', fullPath, '-f', 'null', '-']);
    }
    assert.ok(duration >= 11, `Nur ${duration}s Aufnahme nach Abbruch und Wiederanlauf.`);
    assert.ok(peakRssKb > 0 && peakRssKb < 512 * 1024, `MediaMTX Speicher-Spitze: ${peakRssKb} KiB`);
    console.log(`RTSP recording and reconnect tests passed (${files.length} closed A/V segments, ${duration.toFixed(2)}s, peak RSS ${(peakRssKb / 1024).toFixed(1)} MiB).`);
  } catch (error) {
    console.error(log);
    throw error;
  } finally {
    clearInterval(sampler);
    publisher?.kill('SIGKILL');
    await runtime.stop();
    await closed;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
