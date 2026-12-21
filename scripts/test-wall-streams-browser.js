const assert = require('node:assert/strict');
const http = require('node:http');
const esbuild = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  let server;
  let browser;
  let failMain = false;
  try {
    const bundle = await esbuild.build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React,{useEffect}from'react';import{createRoot}from'react-dom/client';import{useWallLiveStreams}from'./src/components/camera/useWallLiveStreams';
      function App(){const live=useWallLiveStreams();useEffect(()=>{window.live=live});return <output>{live.liveCameras.size} aktiv / {live.liveLoading.size} lädt</output>}const root=createRoot(document.getElementById('app'));root.render(<App/>);window.unmount=()=>root.render(null);
    ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
    server = http.createServer(async (request, response) => {
      if (request.url === '/bundle.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); return; }
      if (request.method === 'POST') {
        const chunks = []; for await (const chunk of request) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks).toString());
        await new Promise(resolve => setTimeout(resolve, input.quality === 'sub' ? 100 : 10));
        if (failMain && input.quality === 'main') { response.writeHead(503, { 'content-type': 'application/json' }); response.end('{"error":"Kamera nicht erreichbar"}'); return; }
        response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ playbackUrl: `/player/${input.cameraId}/${input.quality}`, hlsUrl: `/hls/${input.cameraId}/${input.quality}`, quality: input.quality })); return;
      }
      response.setHeader('content-type', 'text/html'); response.end('<meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div><script src="/bundle.js"></script>');
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() => window.live);
    await page.evaluate(() => { void window.live.prepareLiveStream('camera', 'sub').catch(() => {}); return window.live.prepareLiveStream('camera', 'main'); });
    await page.waitForFunction(() => window.live.liveQualities.camera === 'main' && window.live.liveLoading.size === 0);
    assert.equal(await page.evaluate(() => window.live.livePlaybackUrls.camera), '/player/camera/main');
    await page.evaluate(() => { void window.live.prepareLiveStream('camera', 'sub').catch(() => {}); window.live.stopAllLive(); });
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.live.liveCameras.size), 0);
    await page.evaluate(() => window.live.prepareLiveStream('camera', 'sub'));
    await page.waitForFunction(() => window.live.liveQualities.camera === 'sub');
    await page.evaluate(() => { window.previousQualities = window.live.liveQualities; });
    failMain = true;
    await page.evaluate(() => window.live.prepareLiveStream('camera', 'main').catch(() => {}));
    await page.waitForFunction(() => Boolean(window.live.liveErrors.camera));
    assert.equal(await page.evaluate(() => window.live.liveCameras.has('camera')), true);
    assert.equal(await page.evaluate(() => window.live.liveQualities === window.previousQualities), true);
    await page.evaluate(() => window.live.stopAllLive());
    const accepted = await page.evaluate(() => Promise.all(Array.from({ length: 5 }, (_, index) => window.live.prepareLiveStream(`camera-${index}`, 'sub').then(() => true).catch(() => false))));
    assert.equal(accepted.filter(Boolean).length, 4);
    await page.evaluate(() => { window.live.stopAllLive(); void window.live.prepareLiveStream('closing', 'sub').catch(() => {}); window.unmount(); });
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.live.prepareLiveStream('after-unmount', 'main').then(() => 'unexpected').catch(error => error.name)), 'AbortError');
    assert.deepEqual(errors, []);
    console.log('Mobile wall stream tests passed: latest request wins, stop cancels pending starts, failed quality switch retains active session, stable derived state, four-stream limit includes pending requests and unmount cleanup.');
  } finally { await browser?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
