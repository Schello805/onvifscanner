const assert = require('node:assert/strict');
const http = require('node:http');
const esbuild = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  let server;
  let browser;
  try {
    const bundle = await esbuild.build({
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import React from 'react';import{createRoot}from'react-dom/client';import{WebRtcPlayer}from'./src/components/WebRtcPlayer';
        class Peer extends EventTarget {constructor(){super();window.peers.push(this);this.iceGatheringState='complete';this.connectionState='new';this.iceConnectionState='new'}addTransceiver(){}async createOffer(){return{type:'offer',sdp:'offer'}}async setLocalDescription(value){this.localDescription=value}async setRemoteDescription(){this.answered=true;this.ontrack?.({streams:[new MediaStream()]})}close(){this.closed=true}}
        window.peers=[];window.hlsLoads=[];window.RTCPeerConnection=Peer;
        const root=createRoot(document.getElementById('app'));window.mount=()=>root.render(<WebRtcPlayer whepUrl="/whep" hlsUrl="/live/index.m3u8" playbackUrl="/fallback" title="Kamera"/>);window.unmount=()=>root.render(null);window.mount();
      ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_STUN_SERVER': 'undefined' },
      plugins: [{ name: 'fake-hls', setup(build) {
        build.onResolve({ filter: /^hls\.js$/ }, () => ({ path: 'hls', namespace: 'test-hls' }));
        build.onLoad({ filter: /.*/, namespace: 'test-hls' }, () => ({ contents: `export default class Hls{static isSupported(){return true}static Events={MANIFEST_PARSED:'manifest',ERROR:'error'};static ErrorTypes={MEDIA_ERROR:'media'};on(){}loadSource(url){window.hlsLoads.push(url)}attachMedia(){}destroy(){}}`, loader: 'js' }));
      } }],
    });
    let posts = 0;
    let deletes = 0;
    let hang = false;
    let aborted = 0;
    server = http.createServer((request, response) => {
      if (request.url === '/bundle.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); return; }
      if (request.method === 'POST') { posts++; if (hang) { response.once('close', () => aborted++); return; } response.writeHead(201, { location: '/session' }); response.end('answer'); return; }
      if (request.method === 'DELETE') { deletes++; response.writeHead(204); response.end(); return; }
      response.setHeader('content-type', 'text/html'); response.end('<div id="app"></div><script src="/bundle.js"></script>');
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() => window.peers[0]?.answered);
    await page.waitForFunction(() => window.hlsLoads.length === 1, undefined, { timeout: 10000 });
    assert.equal(posts, 1);
    assert.equal(await page.evaluate(() => window.peers[0].closed), true);
    assert.equal(deletes, 1);
    await page.evaluate(() => window.unmount());
    await page.evaluate(() => window.mount());
    await page.waitForFunction(() => window.peers[1]?.answered);
    await page.evaluate(() => document.querySelector('video').dispatchEvent(new Event('playing')));
    await page.waitForTimeout(7200);
    assert.equal(await page.evaluate(() => window.hlsLoads.length), 1);
    await page.evaluate(() => window.unmount());
    await page.waitForFunction(() => window.peers.every(peer => peer.closed));
    hang = true;
    await page.evaluate(() => window.mount());
    await page.waitForFunction(() => window.peers.length === 3);
    await page.waitForFunction(() => window.hlsLoads.length === 2, undefined, { timeout: 10000 });
    assert.equal(aborted, 1);
    assert.equal(await page.evaluate(() => window.peers[2].closed), true);
    await page.evaluate(() => window.unmount());
    hang = false;
    const cycles = Number(process.env.SOAK_CYCLES || 20);
    assert.ok(Number.isInteger(cycles) && cycles >= 1 && cycles <= 1000);
    for (let cycle = 0; cycle < cycles; cycle++) {
      const expected = await page.evaluate(() => window.peers.length + 1);
      await page.evaluate(() => window.mount());
      await page.waitForFunction(count => window.peers.length === count && window.peers[count - 1].answered, expected);
      await page.evaluate(() => window.unmount());
      await page.waitForFunction(() => window.peers.every(peer => peer.closed));
    }
    assert.deepEqual(errors, []);
    console.log('Live browser tests passed: ontrack alone does not cancel startup deadline, bounded HLS fallback, successful playing keeps WebRTC and sessions close on unmount.');
  } finally { await browser?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
