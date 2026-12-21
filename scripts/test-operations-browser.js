const assert = require('node:assert/strict');
const http = require('node:http');
const esbuild = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  let server;
  let browser;
  try {
    const bundle = await esbuild.build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {OperationsPanel,operationIsFresh} from './src/components/camera/OperationsPanel';
      import {useScrubThumbnail} from './src/components/playback/useScrubThumbnail';
      import {SettingsModal} from './src/components/SettingsModal';
      import {LanguageProvider} from './src/components/LanguageProvider';
      import {ToastProvider} from './src/components/ToastProvider';
      function App(){const [data,setData]=useState(null);const [clip,setClip]=useState('first');const [settings,setSettings]=useState(false);const thumb=useScrubThumbnail(clip,12);if(settings)return <LanguageProvider><ToastProvider><SettingsModal isOpen onClose={()=>setSettings(false)}/></ToastProvider></LanguageProvider>;return <><OperationsPanel onSnapshot={setData}/><output>{Object.values(data?.cameras||{}).filter(camera=>operationIsFresh(camera)&&camera.recording==='writing').length} REC</output><button onClick={()=>setClip('other')}>Andere Kamera</button><button onClick={()=>setSettings(true)}>Einstellungen öffnen</button><img alt="Vorschau" src={thumb.url||undefined}/></>}
      createRoot(document.getElementById('app')).render(<App/>);
    ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
    const now = new Date().toISOString();
    const camera = (id, name, recording, checkedAt = now) => ({ id, cameraName: name, recording, checkedAt, live: 'streaming', storage: 'online', detail: 'Prüfung', lastFinishedClip: now, lastVerifiedClip: now });
    let stale = false;
    let resourceRequests = 0;
    let resourceFailed = false;
    let healthRequests = 0;
    const previewRequests = [];
    server = http.createServer((request, response) => {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/bundle.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); return; }
      if (url.pathname === '/api/settings' || url.pathname === '/api/push') { response.setHeader('content-type', 'application/json'); response.end('{}'); return; }
      if (url.pathname === '/api/system/health') {
        healthRequests++;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ ok: true, mediaMtxAlive: true, cameras: [], totalCameras: 0, onlineCameras: 0 }));
        return;
      }
      if (url.pathname === '/api/system/resources') {
        resourceRequests++;
        response.setHeader('content-type', 'application/json');
        response.statusCode = resourceFailed ? 503 : 200;
        response.end(JSON.stringify({ available: true, sampledAt: now, mode: 'separate', groups: [{ id: 'media', label: 'Medienserver (Aufnahme + Live)', cpuPercent: 81, ramPercent: 12, ramBytes: 12582912, processes: 1, measuring: false }], notes: ['Geteilte Aufgaben bleiben gemeinsam.'] }));
        return;
      }
      if (url.pathname === '/api/operations') {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ checkedAt: now, cameras: { a: camera('a', 'Zebra', 'writing', stale ? '2020-01-01T00:00:00Z' : now), b: camera('b', 'Alpha', 'starting') }, load: { level: 'constrained', analysisFactor: 2 }, incidents: [{ id: 'incident', cameraId: 'a', cameraName: 'Zebra', timestamp: now, message: 'Aufnahmelücke entdeckt', recovered: false }], decisions: [{ id: 'decision', cameraId: 'b', cameraName: 'Alpha', timestamp: now, detail: 'Veränderte Fläche unter Schwelle', outcome: 'rejected', changedArea: 0.01, requiredArea: 0.02, maskedPercent: 25 }] })); return;
      }
      if (url.pathname.endsWith('/preview')) { previewRequests.push([url.searchParams.get('clipId'), url.searchParams.get('t')]); response.writeHead(204); response.end(); return; }
      response.setHeader('content-type', 'text/html'); response.end('<meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div><script src="/bundle.js"></script>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'de-DE' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText('1 REC', { exact: true }).waitFor();
    await page.locator('summary').click();
    await page.getByText('Kamerastatus', { exact: true }).click();
    const names = await page.locator('select option').allTextContents();
    assert.deepEqual(names, ['Alle Kameras', 'Alpha', 'Zebra']);
    await page.getByText('Aufnahmeprotokoll', { exact: true }).click();
    await page.getByText('Aufnahmelücke entdeckt', { exact: true }).waitFor();
    await page.getByText('Bewegungsdiagnose', { exact: true }).click();
    await page.getByText('Veränderte Fläche unter Schwelle', { exact: true }).waitFor();
    await page.getByLabel('Diagnose nach Kamera filtern').selectOption('a');
    assert.equal(await page.getByText('Veränderte Fläche unter Schwelle', { exact: true }).count(), 0);
    await page.waitForTimeout(300);
    assert.deepEqual(previewRequests[0], ['first', '10']);
    await page.getByText('Andere Kamera', { exact: true }).click();
    await page.waitForTimeout(300);
    assert.deepEqual(previewRequests[1], ['other', '10']);
    assert.equal(await page.locator('img').getAttribute('src'), null);
    stale = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByText('0 REC', { exact: true }).waitFor();
    assert.equal(resourceRequests, 0);
    await page.getByRole('button', { name: 'CPU & RAM', exact: true }).click();
    await page.getByText('Medienserver (Aufnahme + Live)', { exact: true }).waitFor();
    assert.equal(await page.getByRole('meter', { name: 'CPU', exact: true }).getAttribute('aria-valuenow'), '81');
    resourceFailed = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByText('Messung nicht aktuell; letzte Werte bleiben sichtbar.', { exact: true }).waitFor();
    assert.equal(await page.getByText('Medienserver (Aufnahme + Live)', { exact: true }).count(), 1);
    await page.locator('summary').click();
    await page.waitForTimeout(100);
    const closedRequests = resourceRequests;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(5200);
    assert.equal(resourceRequests, closedRequests);
    resourceFailed = false;
    await page.getByRole('button', { name: 'Einstellungen öffnen', exact: true }).click();
    await page.getByRole('button', { name: 'Betriebsstatus', exact: true }).click();
    await page.getByRole('button', { name: 'CPU & RAM', exact: true }).click();
    await page.getByText('Medienserver (Aufnahme + Live)', { exact: true }).waitFor();
    assert.equal(healthRequests, 0);
    await page.getByRole('button', { name: 'System- & Kameragesundheit', exact: true }).click();
    await page.getByRole('region', { name: 'System- und Kameragesundheit' }).waitFor();
    await page.waitForTimeout(200);
    assert.ok(healthRequests > 0);
    const healthBefore = healthRequests;
    const resourcesBefore = resourceRequests;
    await page.getByRole('button', { name: 'Allgemein', exact: true }).click();
    await page.waitForTimeout(5200);
    assert.equal(healthRequests, healthBefore);
    assert.equal(resourceRequests, resourcesBefore);
    await page.getByRole('button', { name: 'Schließen', exact: true }).click();
    assert.deepEqual(errors, []);
    console.log('Mobile operations browser tests passed: actual REC, filters, incidents, resources, stale-value retention, no closed-panel resource polling and throttled previews.');
  } finally { await browser?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
