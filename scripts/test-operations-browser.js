const assert = require('node:assert/strict');
const http = require('node:http');
const esbuild = require('esbuild');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
  let server;
  let browser;
  let historyTimer;
  try {
    const stylesheet = await require('postcss')([require('tailwindcss')('./tailwind.config.ts'), require('autoprefixer')]).process(await fs.readFile('src/app/globals.css', 'utf8'), { from: 'src/app/globals.css' });
    const bundle = await esbuild.build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {OperationsPanel,operationIsFresh} from './src/components/camera/OperationsPanel';
      import {useScrubThumbnail} from './src/components/playback/useScrubThumbnail';
      import {SettingsContent} from './src/components/settings/SettingsContent';
      import {LanguageProvider} from './src/components/LanguageProvider';
      import {ToastProvider} from './src/components/ToastProvider';
      function App(){const [data,setData]=useState(null);const [clip,setClip]=useState('first');const [settings,setSettings]=useState(window.location.pathname==='/einstellungen');const thumb=useScrubThumbnail(clip,12);if(settings)return <LanguageProvider><ToastProvider><SettingsContent/></ToastProvider></LanguageProvider>;return <><OperationsPanel onSnapshot={setData}/><output>{Object.values(data?.cameras||{}).filter(camera=>operationIsFresh(camera)&&camera.recording==='writing').length} REC</output><button onClick={()=>setClip('other')}>Andere Kamera</button><button onClick={()=>{window.history.pushState(null,'','/einstellungen');setSettings(true)}}>Einstellungen öffnen</button><img alt="Vorschau" src={thumb.url||undefined}/></>}
      createRoot(document.getElementById('app')).render(<App/>);
    ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
    const now = new Date().toISOString();
    const camera = (id, name, recording, checkedAt = now) => ({ id, cameraName: name, recording, checkedAt, live: 'streaming', storage: 'online', detail: 'Prüfung', lastFinishedClip: now, lastVerifiedClip: now });
    let stale = false;
    let resourceRequests = 0;
    let resourceFailed = false;
    let imageActive = false;
    const resourceHistory = [120000, 90000, 60000].map(offset => ({ timestamp: Date.now() - offset, cpu: 50, ram: 12 }));
    historyTimer = setInterval(() => { resourceHistory.push({ timestamp: Date.now(), cpu: 81, ram: 12 }); if (resourceHistory.length > 361) resourceHistory.shift(); }, 5000);
    let healthRequests = 0;
    let settingsWrites = 0;
    const previewRequests = [];
    server = http.createServer((request, response) => {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/bundle.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); return; }
      if (url.pathname === '/styles.css') { response.setHeader('content-type', 'text/css'); response.end(stylesheet.css); return; }
      if (url.pathname === '/api/settings' || url.pathname === '/api/push') { if(request.method === 'POST') settingsWrites++; response.setHeader('content-type', 'application/json'); response.end('{}'); return; }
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
        response.end(JSON.stringify({ available: true, sampledAt: new Date().toISOString(), mode: 'separate', history: resourceHistory, backgroundCollection: true, persistenceError: false, groups: [{ id: 'media', label: 'Medienserver (Aufnahme + Live)', cpuPercent: 81, ramPercent: 12, ramBytes: 12582912, processes: 1, measuring: false }, { id: 'images', label: 'Bildverarbeitung', cpuPercent: imageActive ? null : 0, ramPercent: imageActive ? 2 : 0, ramBytes: imageActive ? 2097152 : 0, processes: imageActive ? 1 : 0, measuring: imageActive }], notes: ['Geteilte Aufgaben bleiben gemeinsam.'] }));
        return;
      }
      if (url.pathname === '/api/operations') {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ checkedAt: now, cameras: { a: camera('a', 'Zebra', 'writing', stale ? '2020-01-01T00:00:00Z' : now), b: camera('b', 'Alpha', 'starting') }, load: { level: 'constrained', analysisFactor: 2 }, incidents: [{ id: 'incident', cameraId: 'a', cameraName: 'Zebra', timestamp: now, message: 'Aufnahmelücke entdeckt', recovered: false }], decisions: [{ id: 'decision', cameraId: 'b', cameraName: 'Alpha', timestamp: now, detail: 'Veränderte Fläche unter Schwelle', outcome: 'rejected', changedArea: 0.01, requiredArea: 0.02, maskedPercent: 25 }] })); return;
      }
      if (url.pathname.endsWith('/preview')) { previewRequests.push([url.searchParams.get('clipId'), url.searchParams.get('t')]); response.writeHead(204); response.end(); return; }
      response.setHeader('content-type', 'text/html'); response.end('<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><body class="bg-slate-950 text-slate-200"><div id="app" class="mx-auto px-3 py-4"></div><script src="/bundle.js"></script></body>');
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
    const names = await page.getByLabel('Diagnose nach Kamera filtern').locator('option').allTextContents();
    assert.deepEqual(names, ['Alle Kameras', 'Alpha', 'Zebra']);
    await page.getByLabel('Absteigend sortieren').click();
    assert.deepEqual(await page.locator('details strong').allTextContents(), ['Zebra', 'Alpha']);
    await page.getByLabel('Liste durchsuchen').fill('alp');
    assert.deepEqual(await page.locator('details strong').allTextContents(), ['Alpha']);
    await page.getByRole('button', { name: 'Zurücksetzen' }).click();
    assert.deepEqual(await page.locator('details strong').allTextContents(), ['Alpha', 'Zebra']);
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
    assert.equal(await page.getByRole('meter', { name: 'CPU', exact: true }).first().getAttribute('aria-valuenow'), '81');
    const images = page.locator('[data-resource-group="images"]');
    assert.equal(await images.getByText('Bildverarbeitung', { exact: true }).count(), 1);
    assert.equal(await images.getByRole('meter', { name: 'CPU', exact: true }).getAttribute('aria-valuenow'), '0');
    imageActive = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await images.getByText('Neue Prozesse: CPU-Messung ab dem nächsten Intervall.', { exact: true }).waitFor();
    assert.equal(await images.getByRole('meter', { name: 'CPU', exact: true }).getAttribute('aria-valuenow'), null);
    imageActive = false;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(() => document.querySelector('[data-resource-group="images"] [aria-label="CPU"]').getAttribute('aria-valuenow') === '0');
    assert.equal(await images.getByRole('meter', { name: 'RAM', exact: true }).getAttribute('aria-valuenow'), '0');
    assert.equal(await images.getByText('Bildverarbeitung', { exact: true }).count(), 1);
    resourceFailed = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByText('Messung nicht aktuell; letzte Werte bleiben sichtbar.', { exact: true }).waitFor();
    assert.equal(await page.getByText('Medienserver (Aufnahme + Live)', { exact: true }).count(), 1);
    await page.locator('summary').click();
    await page.waitForTimeout(100);
    const closedRequests = resourceRequests;
    const closedSamples = resourceHistory.length;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(5200);
    assert.equal(resourceRequests, closedRequests);
    assert.ok(resourceHistory.length > closedSamples);
    resourceFailed = false;
    await page.getByRole('button', { name: 'Einstellungen öffnen', exact: true }).click();
    const settingsHeading = page.getByRole('heading', { name: 'Einstellungen', level: 1, exact: true });
    await settingsHeading.waitFor();
    assert.ok(await settingsHeading.evaluate(element => element.closest('header').getBoundingClientRect().height <= 56));
    await page.getByLabel('Einstellungsbereich', { exact: true }).selectOption('cameras');
    await page.getByLabel('Diagnose nach Kamera filtern').waitFor();
    await page.getByLabel('Einstellungsbereich', { exact: true }).selectOption('incidents');
    await page.getByText('Aufnahmelücke entdeckt', { exact: true }).waitFor();
    await page.getByLabel('Einstellungsbereich', { exact: true }).selectOption('decisions');
    await page.getByText('Veränderte Fläche unter Schwelle', { exact: true }).waitFor();
    await page.getByLabel('Einstellungsbereich', { exact: true }).selectOption('resources');
    await page.getByText('Medienserver (Aufnahme + Live)', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'CPU & RAM', exact: true }).count(), 0);
    assert.equal(await page.getByLabel('Diagnose nach Kamera filtern').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Speichern', exact: true }).count(), 0);
    const mobileChart = page.getByRole('img', { name: 'CPU- und RAM-Verlauf der App-Prozesse über 30 Minuten', exact: true });
    await mobileChart.waitFor();
    assert.ok((await mobileChart.boundingBox()).height >= 140);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.equal(healthRequests, 0);
    await page.getByLabel('Einstellungsbereich', { exact: true }).selectOption('health');
    await page.getByRole('region', { name: 'System- und Kameragesundheit' }).waitFor();
    await page.waitForTimeout(200);
    assert.ok(healthRequests > 0);
    const healthBefore = healthRequests;
    const resourcesBefore = resourceRequests;
    await page.getByLabel('Einstellungsbereich', { exact: true }).selectOption('general');
    await page.waitForTimeout(5200);
    assert.equal(healthRequests, healthBefore);
    assert.equal(resourceRequests, resourcesBefore);
    assert.equal(await page.locator('[aria-modal="true"]').count(), 0);
    assert.notEqual(await page.evaluate(() => document.body.style.position), 'fixed');
    await page.getByRole('button', { name: 'Speichern', exact: true }).click();
    await page.getByText('Einstellungen gespeichert!', { exact: true }).waitFor();
    assert.equal(settingsWrites, 1);
    assert.equal(new URL(page.url()).pathname, '/einstellungen');
    await page.getByLabel('Einstellungsbereich', { exact: true }).selectOption('security');
    await page.goBack();
    await page.waitForFunction(() => document.getElementById('settings-section').value === 'general');
    const base = `http://127.0.0.1:${server.address().port}`;
    await page.goto(`${base}/einstellungen#operations`);
    await page.getByLabel('Diagnose nach Kamera filtern').waitFor();
    assert.equal(new URL(page.url()).hash, '#cameras');
    await page.goto(`${base}/einstellungen#health`);
    await page.getByRole('region', { name: 'System- und Kameragesundheit' }).waitFor();
    await page.reload();
    await page.getByRole('region', { name: 'System- und Kameragesundheit' }).waitFor();
    await page.getByLabel('Einstellungsbereich', { exact: true }).selectOption('general');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    assert.ok(await page.evaluate(() => window.scrollY > 0));
    if (process.env.UI_SCREENSHOT_DIR) {
      await fs.mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(process.env.UI_SCREENSHOT_DIR, 'settings-mobile.png'), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    assert.ok(await settingsHeading.evaluate(element => element.closest('header').getBoundingClientRect().height <= 56));
    const menu = page.getByRole('navigation', { name: 'Einstellungsmenü', exact: true });
    assert.equal(await menu.getByRole('link').count(), 9);
    assert.equal(await menu.getByRole('link', { name: /Betriebsstatus/ }).count(), 0);
    for (const label of ['Kamerastatus', 'Aufnahmeprotokoll', 'Bewegungsdiagnose', 'CPU & RAM']) {
      const link = menu.getByRole('link', { name: new RegExp(label) });
      await link.click();
      assert.equal(await link.getAttribute('aria-current'), 'page');
      assert.equal(await page.getByRole('button', { name: label, exact: true }).count(), 0);
    }
    await page.getByText('Medienserver (Aufnahme + Live)', { exact: true }).waitFor();
    assert.equal(new URL(page.url()).hash, '#resources');
    await page.getByRole('img', { name: 'CPU- und RAM-Verlauf der App-Prozesse über 30 Minuten', exact: true }).waitFor();
    const requestsBeforeRefresh = resourceRequests;
    await page.waitForTimeout(5500);
    assert.ok(resourceRequests > requestsBeforeRefresh);
    assert.ok(await page.locator('path[data-series="cpu"]').count() > 0);
    assert.ok(await page.locator('path[data-series="ram"]').count() > 0);
    const historyBeforeReload = resourceHistory.slice();
    assert.ok(historyBeforeReload.length >= 2);
    assert.ok(await page.locator('path[data-series="cpu"]').evaluateAll(paths => paths.some(element => element.getAttribute('d').includes(' L'))));
    assert.equal(await page.evaluate(() => sessionStorage.getItem('onvifscanner.resource-history.v1')), null);
    await page.reload();
    await page.getByText('Medienserver (Aufnahme + Live)', { exact: true }).waitFor();
    const historyAfterReload = await page.evaluate(async () => (await (await fetch('/api/system/resources')).json()).history);
    assert.ok(historyAfterReload.some(point => point.timestamp === historyBeforeReload[0].timestamp));
    await page.setViewportSize({ width: 1440, height: 600 });
    const menuLayout = await menu.evaluate(element => {
      const aside = element.closest('aside');
      return { position: getComputedStyle(aside).position, overflow: getComputedStyle(aside.firstElementChild).overflowY };
    });
    assert.equal(menuLayout.position, 'static');
    assert.equal(menuLayout.overflow, 'visible');
    await menu.getByRole('link', { name: /System- & Kameragesundheit/ }).click();
    assert.ok(await page.evaluate(() => window.scrollY > 0));
    await menu.getByRole('link', { name: /CPU & RAM/ }).click();
    await page.getByText('Medienserver (Aufnahme + Live)', { exact: true }).waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    if (process.env.UI_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.UI_SCREENSHOT_DIR, 'settings-desktop.png'), fullPage: true });
    assert.deepEqual(errors, []);
    console.log('Settings and operations browser tests passed: mobile/desktop menus, deep links, reload/back, save in place, page scrolling, actual REC, diagnostics and inactive polling cleanup.');
  } finally { clearInterval(historyTimer); await browser?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
