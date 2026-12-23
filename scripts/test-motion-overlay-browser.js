const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { build } = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'motion-overlay-'));
  let server;
  let browser;
  try {
    const videoFile = path.join(directory, 'camera.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=10', '-t', '8', '-an', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', videoFile]);
    const bytes = await fs.readFile(videoFile);
    const stylesheet = await require('postcss')([require('tailwindcss')('./tailwind.config.ts'), require('autoprefixer')]).process(await fs.readFile('src/app/globals.css', 'utf8'), { from: 'src/app/globals.css' });
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React,{useRef,useState}from'react';import{createRoot}from'react-dom/client';import{MotionEventOverlay}from'./src/components/playback/MotionEventOverlay';
      const base=Date.parse('2026-12-24T10:00:00Z');const events=[{id:'motion',cameraId:'camera',timestamp:new Date(base+2250).toISOString(),timeStr:'11:00:02',objectDetections:[{normalizedBbox:[.25,.25,.5,.5]}]},{id:'legacy',cameraId:'camera',timestamp:new Date(base+6000).toISOString(),timeStr:'11:00:06',objectDetections:[{bbox:[20,20,40,40]}]}];
      function App(){const ref=useRef(null);const [enabled,setEnabled]=useState(true);const [offset,setOffset]=useState(0);const [camera,setCamera]=useState('camera');const [width,setWidth]=useState(800);const [height,setHeight]=useState(600);window.test={ref,setEnabled,setOffset,setCamera,setWidth,setHeight};return <div id="tile" style={{width,height,position:'relative',background:'black'}}><video ref={ref} src="/camera.mp4" muted playsInline preload="auto" onLoadStart={()=>window.loads++} onClick={()=>window.videoClicks++} style={{width:'100%',height:'100%',objectFit:'contain'}}/><MotionEventOverlay videoRef={ref} clip={{id:'clip',cameraId:camera,timestamp:new Date(base).toISOString(),timeStr:'11:00:00',dateStr:'2026-12-24'}} events={events} duration={8} playbackOffset={offset} enabled={enabled}/></div>};window.loads=0;window.videoClicks=0;createRoot(document.getElementById('app')).render(<App/>);
    ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
    server = http.createServer((request, response) => {
      if (request.url.startsWith('/api/nvr/event-markers')) { response.setHeader('content-type', 'application/json'); response.end('{"events":[]}'); return; }
      if (request.url === '/camera.mp4') {
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range || '');
        if (range) { const start = Number(range[1]); const end = range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1; response.writeHead(206, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${bytes.length}`, 'content-length': end - start + 1 }); response.end(bytes.subarray(start, end + 1)); }
        else { response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': bytes.length }); response.end(bytes); }
        return;
      }
      if (request.url === '/bundle.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); return; }
      if (request.url === '/styles.css') { response.setHeader('content-type', 'text/css'); response.end(stylesheet.css); return; }
      response.setHeader('content-type', 'text/html'); response.end('<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><body class="bg-slate-950 text-white"><div id="app"></div><script src="/bundle.js"></script></body>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() => window.test?.ref.current?.readyState >= 2);
    const seek = async seconds => {
      await page.evaluate(value => { window.test.ref.current.pause(); window.test.ref.current.currentTime = value; }, seconds);
      await page.waitForFunction(value => !window.test.ref.current.seeking && Math.abs(window.test.ref.current.currentTime - value) < .02, seconds);
    };
    const box = page.locator('[data-motion-box="motion"]');
    await seek(1.9); assert.equal(await box.count(), 0);
    await seek(2.25); await box.waitFor();
    let bounds = await box.boundingBox();
    assert.ok(Math.abs(bounds.x - 200) < 1 && Math.abs(bounds.y - 187.5) < 1);
    assert.ok(Math.abs(bounds.width - 400) < 1 && Math.abs(bounds.height - 225) < 1);
    await page.getByText(/Bewegung · 11:00:02 Uhr/).waitFor();
    const loads = await page.evaluate(() => window.loads);
    await page.evaluate(() => window.test.setEnabled(false)); await box.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.test.setEnabled(true)); await box.waitFor();
    assert.equal(await page.evaluate(() => window.loads), loads);
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    assert.equal(await page.evaluate(() => window.videoClicks), 1);
    await seek(5.25); await box.waitFor({ state: 'hidden' });
    await seek(6); await page.getByText(/keine Positionsdaten gespeichert/).waitFor();
    assert.equal(await page.locator('[data-motion-box]').count(), 0);
    await page.evaluate(() => window.test.setOffset(2)); await seek(.25); await box.waitFor();
    await page.evaluate(() => window.test.setOffset(0)); await seek(2.5);
    await page.evaluate(() => window.test.setCamera('other')); await box.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.test.setCamera('camera')); await box.waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { window.test.setWidth(360); window.test.setHeight(640); });
    await page.waitForFunction(() => Math.abs(document.querySelector('[data-motion-box]').getBoundingClientRect().width - 180) < 1);
    bounds = await box.boundingBox();
    assert.ok(Math.abs(bounds.x - 90) < 1 && Math.abs(bounds.y - 269.375) < 1);
    if (process.env.UI_SCREENSHOT_DIR) { await fs.mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: path.join(process.env.UI_SCREENSHOT_DIR, 'motion-overlay-mobile.png') }); }
    await seek(1.8);
    await page.evaluate(async () => { const video = window.test.ref.current; video.playbackRate = 2; await video.play(); });
    await box.waitFor(); await box.waitFor({ state: 'hidden', timeout: 8000 });
    assert.equal(await page.evaluate(() => window.loads), loads);
    assert.deepEqual(errors, []);
    console.log('Motion overlay browser passed: real video, seek timing, letterboxing, mobile resize, 2x, transcode offset, legacy fallback, camera change, toggle and no source reload.');
  } finally { await browser?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } await fs.rm(directory, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
