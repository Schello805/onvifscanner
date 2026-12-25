const assert = require('node:assert/strict');
const http = require('node:http');
const esbuild = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  let browser;
  let server;
  let current = '0.21.22';
  let latest = current;
  let backendFailure = false;
  let localFailure = false;
  let directFailure = false;
  let backendDelay = 0;
  let backendCurrent;
  let reportedFlag = true;
  let updateStarted = false;
  const cacheKey = 'onvifscanner.version-status.v3';
  try {
    const bundle = await esbuild.build({
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {VersionStatus} from './src/app/VersionStatus';
        createRoot(document.getElementById('app')).render(<VersionStatus currentVersion="0.21.20"/>);
      ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'pathname', setup(build) {
        build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'pathname', namespace: 'test' }));
        build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const usePathname=()=>"/monitore";' }));
      } }],
    });
    server = http.createServer((request, response) => {
      const url = new URL(request.url, 'http://localhost');
      response.setHeader('Cache-Control', 'no-store');
      if (url.pathname === '/bundle.js') { response.setHeader('Content-Type', 'application/javascript'); response.end(bundle.outputFiles[0].contents); return; }
      if (url.pathname === '/api/version') {
        const local = url.searchParams.get('local') === '1';
        response.setHeader('Content-Type', 'application/json');
        if (local ? localFailure : backendFailure) { response.statusCode = 503; response.end('{}'); return; }
        const body = JSON.stringify({ currentVersion: local ? current : (backendCurrent || current), latestVersion: local ? undefined : latest, updateAvailable: reportedFlag, availableVersions: ['v0.18.63', 'v0.20.3', 'v0.21.21', 'v0.21.22'], checkedAt: new Date().toISOString() });
        if (!local && backendDelay) setTimeout(() => response.end(body), backendDelay);
        else response.end(body);
        return;
      }
      if (url.pathname === '/api/update') {
        response.setHeader('Content-Type', 'application/json');
        if (request.method === 'POST') { updateStarted = true; response.end('{"success":true}'); }
        else response.end('{"isRunning":true,"lastLog":"Update läuft"}');
        return;
      }
      response.setHeader('Content-Type', 'text/html'); response.end('<div id="app"></div><script src="/bundle.js"></script>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.route('https://**/*', route => {
      if (directFailure) return route.fulfill({ status: 503, body: '{}' });
      if (route.request().url().includes('/tags')) return route.fulfill({ json: [] });
      return route.fulfill({ json: { version: latest } });
    });
    await page.addInitScript(() => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      const cached = JSON.stringify({ currentVersion: '0.21.20', latestVersion: '0.21.22', updateAvailable: true, checkedAt: new Date().toISOString() });
      localStorage.setItem('onvifscanner.version-status.v2', cached);
      localStorage.setItem('onvifscanner.version-status.v3', cached);
    });
    const badge = () => page.getByText('Update verfügbar', { exact: true });
    const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText('Rev. v0.21.22', { exact: true }).waitFor();
    await page.getByText('aktuell', { exact: true }).waitFor();
    await page.locator('option[value="v0.21.21"]').waitFor({state:'attached', timeout:3000});
    assert.deepEqual(await page.locator('select option').evaluateAll(options => options.map(option => option.value)), ['', 'main', 'v0.21.21']);
    assert.equal(await badge().count(), 0);
    latest = '0.21.23'; reportedFlag = false;
    await refresh(); await badge().waitFor();
    current = latest; backendCurrent = '0.21.22'; backendDelay = 1800;
    await refresh();
    await page.getByText('Rev. v0.21.23', { exact: true }).waitFor({ timeout: 1000 });
    assert.equal(await badge().count(), 0);
    await page.getByText('aktuell', { exact: true }).waitFor();
    backendCurrent = undefined; backendDelay = 0; backendFailure = true; directFailure = true;
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ currentVersion: '0.21.23', latestVersion: '0.21.24', updateAvailable: true, checkedAt: new Date(Date.now() - 3600000).toISOString() })), cacheKey);
    await refresh();
    await page.getByText('Prüfung nicht möglich', { exact: true }).waitFor();
    assert.equal(await badge().count(), 0);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), cacheKey), null);
    directFailure = false;
    await refresh(); await page.getByText('aktuell', { exact: true }).waitFor();
    assert.equal(await badge().count(), 0);
    localFailure = true; latest = '0.21.24';
    await refresh(); await page.getByText('Prüfung nicht möglich', { exact: true }).waitFor();
    assert.equal(await badge().count(), 0);
    localFailure = false; backendFailure = false; latest = '0.21.25'; backendDelay = 1500;
    await refresh(); await page.waitForTimeout(100);
    latest = current; backendDelay = 0;
    await refresh(); await page.getByText('aktuell', { exact: true }).waitFor();
    await page.waitForTimeout(1700);
    assert.equal(await badge().count(), 0);
    latest = '0.21.24';
    await refresh(); await badge().waitFor();
    let navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    await page.getByRole('button', { name: '1-Klick Update starten', exact: true }).click();
    await page.waitForTimeout(2200);
    assert.equal(updateStarted, true);
    assert.equal(navigations, 0, 'A stale frontend prop must not end update monitoring before the server version changes');
    current = latest;
    await page.waitForFunction(() => document.body.textContent.includes('Rev. v0.21.24'), null, { timeout: 7000 });
    await page.getByText('aktuell', { exact: true }).waitFor();
    assert.equal(await badge().count(), 0);
    assert.deepEqual(errors, []);
    console.log('Version footer tests passed: stale layout/cache, recomputed update flags, local version first, GitHub outage/fallback, expired cache, aborted checks and update restart baseline.');
  } finally {
    await browser?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
