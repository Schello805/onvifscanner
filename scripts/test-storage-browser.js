const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  let server;
  let browser;
  try {
    const stylesheet = await require('postcss')([require('tailwindcss')('./tailwind.config.ts'), require('autoprefixer')]).process(await fs.readFile('src/app/globals.css', 'utf8'), { from: 'src/app/globals.css' });
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `import React from 'react';import{createRoot}from'react-dom/client';import Page from './src/app/nvr/storage/page';import{LanguageProvider}from'./src/components/LanguageProvider';import{ToastProvider}from'./src/components/ToastProvider';createRoot(document.getElementById('app')).render(<LanguageProvider><ToastProvider><Page/></ToastProvider></LanguageProvider>);` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, plugins: [{ name: 'link-fixture', setup(builder) {
      builder.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `import React from 'react';export default function Link({children,...props}){return <a {...props}>{children}</a>}`, loader: 'jsx', resolveDir: process.cwd() }));
    } }] });
    const now = Date.now();
    const target = { id: 'one', name: 'NVR', path: '/mnt/recordings', enabled: true, isDefault: true, maxDays: 14, minFreeSpaceGb: 10, assignedCamerasCount: 1, alertsEnabled: false, assignedCameras: [{ id: 'camera', name: 'Garage', isRecording: true }], defaultCameras: [], stats: { exists: true, writable: true, isOnline: true, volumeId: 'disk', totalBytes: 100 * 1024 ** 3, freeBytes: 50 * 1024 ** 3, usedBytes: 50 * 1024 ** 3, usagePercent: 50, recordingsCount: 100, recordingsSizeBytes: 20 * 1024 ** 3, estimatedDailyBytes: 5 * 1024 ** 3, estimatedDaysRemaining: 10, cameraUsage: [{ cameraId: 'camera', bytes: 20 * 1024 ** 3, files: 100, last24hBytes: 5 * 1024 ** 3 }] }, telemetry: { checkedAt: now, state: 'healthy', history: [120000, 60000, 0].map(offset => ({ timestamp: now - offset, usedPercent: 50 })) } };
    const targets = [target, { ...target, id: 'two', name: 'Zweiter Pfad', path: '/mnt/other', isDefault: false, minFreeSpaceGb: 60 }, { ...target, id: 'offline', name: 'NAS offline', assignedCameras: [], stats: { ...target.stats, volumeId: 'offline', exists: false, isOnline: false, writable: false, totalBytes: 0, freeBytes: 0, error: 'Speicher nicht erreichbar' } }];
    const actions = [];
    targets.push({ ...target, id: 'system', name: 'Lokaler Speicher', isDefault: false, assignedCamerasCount: 0, assignedCameras: [], reserveApplies: false, stats: { ...target.stats, volumeId: 'system', totalBytes: 20 * 1024 ** 3, freeBytes: 9.3 * 1024 ** 3, usagePercent: 53.5, recordingsCount: 0, recordingsSizeBytes: 0, cameraUsage: [] } });
    const cleanupPaths = [];
    let failed = false;
    server = http.createServer(async (request, response) => {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/bundle.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); return; }
      if (url.pathname === '/styles.css') { response.setHeader('content-type', 'text/css'); response.end(stylesheet.css); return; }
      if (url.pathname.startsWith('/api/')) {
        response.setHeader('content-type', 'application/json');
        let body = ''; for await (const chunk of request) body += chunk;
        const data = body ? JSON.parse(body) : {};
        if (url.pathname === '/api/nvr/storage') {
          if (request.method === 'PATCH') { target.alertsEnabled = data.alertsEnabled; response.end('{"ok":true}'); return; }
          response.statusCode = failed ? 503 : 200;
          response.end(JSON.stringify({ targets, ntfyConfigured: true, autoCleanupEnabled: true })); return;
        }
        if (url.pathname === '/api/nvr/storage/discover') { response.end('{"volumes":[]}'); return; }
        if (url.pathname.startsWith('/api/nvr/storage/cleanup')) {
          if (request.method === 'GET') { response.end('{"ok":true,"status":{"lastRun":null,"totalDeletedFiles":0,"totalFreedBytes":0,"results":[]}}'); return; }
          actions.push(data.action);
          cleanupPaths.push(url.pathname);
          if (actions.length === 1) {
            const gib = 1024 ** 3;
            const outlook = { free:55.6*gib, threshold:50*gib, days:14, daily:202.5*gib,
              oldest:[{name:'upcoming.mp4',cameraId:'camera',size:gib,mtimeMs:now-86400000}] };
            response.end(JSON.stringify({ok:true,preview:{targets:[{name:'NVR',targetId:'one',files:0,bytes:0,examples:[],outlook}]}}));
            return;
          }
          if (data.action === 'preview') { response.end(JSON.stringify({ ok: true, preview: { token: 'test-token', expiresAt: Date.now() + 300000, targets: [{ targetId: 'one', name: 'NVR', files: 2, bytes: 2 * 1024 ** 3, examples: [{ name: 'old.mp4', cameraId: 'camera', bytes: 1024, reason: 'age' }] }] } })); return; }
          response.end(JSON.stringify({ ok: true, job: { running: true, processed: 1, count: 2 } })); return;
        }
        response.end('{}'); return;
      }
      response.setHeader('content-type', 'text/html'); response.end('<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><body class="bg-slate-950 text-slate-200"><div id="app" class="mx-auto px-3 py-4"></div><script src="/bundle.js"></script></body>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'de-DE' });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/nvr/storage`);
    await page.getByRole('region', { name: 'Speicherübersicht' }).waitFor();
    const overview = page.getByRole('region', { name: 'Speicherübersicht' });
    await overview.getByText('59.3 GB', { exact: true }).waitFor();
    await overview.getByText('3 / 4', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    const hintsButton = page.getByRole('button', { name: /Hinweise ansehen/ });
    assert.equal(await hintsButton.getAttribute('aria-expanded'), 'false');
    await hintsButton.click();
    const hints = page.getByRole('region', { name: 'Speicherhinweise', exact: true });
    await hints.getByText(/weniger als der eingestellte Puffer von 60.0 GB/).waitFor();
    await hints.getByText(/Speicher nicht erreichbar oder nicht eingehängt/).waitFor();
    assert.equal(await hints.getByRole('heading', { name: 'Lokaler Speicher', exact: true }).count(), 0);
    await hints.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Zweiter Pfad', exact: true }) }).getByRole('link', { name: 'Zum Speicherziel', exact: true }).click();
    assert.equal(new URL(page.url()).hash, '#storage-two');
    assert.equal(await page.locator('#storage-two details').evaluate(element => element.open), true);
    await page.getByRole('button', { name: /Hinweise schließen/ }).focus();
    await page.keyboard.press('Enter');
    await hints.waitFor({ state: 'hidden' });
    await page.getByText('Details, Kameraverbrauch & Warnungen', { exact: true }).first().click();
    await page.getByRole('img', { name: 'Speicherverlauf NVR', exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Aufnahme einstellen', exact: true }).first().getAttribute('href'), '/?editCamera=camera');
    await page.getByRole('checkbox', { name: 'ntfy-Warnungen für dieses Speicherziel', exact: true }).first().check();
    await page.waitForFunction(() => document.querySelector('input[type="checkbox"]').checked);
    await page.getByRole('button', { name: 'Bereinigungsvorschau', exact: true }).first().click();
    await page.getByRole('dialog', { name: 'Bereinigungsvorschau' }).waitFor();
    assert.deepEqual(actions, ['preview']);
    assert.equal(await page.evaluate(() => document.body.style.position), 'fixed');
    const dialog = page.getByRole('dialog');
    await dialog.getByText(/5.6 GB bis zur Löschschwelle/).waitFor();
    await dialog.getByText('40 Min.').waitFor();
    await dialog.getByText('upcoming.mp4').waitFor();
    assert.equal(await dialog.getByRole('button').count(),1);
    await dialog.getByRole('button', { name: 'Schließen', exact: true }).click();
    assert.notEqual(await page.evaluate(() => document.body.style.position), 'fixed');
    await page.getByRole('button', { name: 'Bereinigungsvorschau', exact: true }).first().click();
    await page.getByRole('button', { name: '2 Clips endgültig löschen', exact: true }).click();
    await page.getByRole('dialog', { name: 'Bereinigungsvorschau' }).waitFor({ state: 'hidden' });
    await page.getByText(/Bereinigung läuft im Hintergrund · 1 von 2/).waitFor();
    assert.deepEqual(actions, ['preview', 'preview', 'execute']);
    assert.deepEqual(cleanupPaths, ['/api/nvr/storage/cleanup/preview', '/api/nvr/storage/cleanup/preview', '/api/nvr/storage/cleanup/confirm']);
    Object.assign(target.stats, {freeBytes:0,usagePercent:100,writable:false,writeError:'ENOSPC',archiveKnown:true});
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('#storage-one').getByText(/Kein Platz für neue Aufnahmen/).waitFor({timeout:5000});
    assert.equal(await page.locator('#storage-one').getByText(/Schreibrechte jetzt/).count(),0);
    await page.locator('#storage-one').getByText(/NVR-Clips: 100/).waitFor({timeout:5000});
    failed = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByText('Speicherstatus derzeit nicht aktuell. Vorherige Daten bleiben sichtbar; erneut prüfen.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'NVR', exact: true }).count(), 1);
    await page.locator('#storage-system summary').click();
    await page.locator('#storage-system').getByText('Nicht aktiv – kein Aufnahmeziel', { exact: true }).waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    if (process.env.UI_SCREENSHOT_DIR) {
      await fs.mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.UI_SCREENSHOT_DIR, 'storage-desktop.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(process.env.UI_SCREENSHOT_DIR, 'storage-mobile.png'), fullPage: true });
    }
    assert.deepEqual(errors, []);
    console.log('Storage browser passed: responsive overview, collapsed details, camera links, history, alerts, preview/cancel/confirm and retained data after refresh failure.');
  } finally { await browser?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
