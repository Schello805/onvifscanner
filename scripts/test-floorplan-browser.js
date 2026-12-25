const assert = require('node:assert/strict');
const { build } = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client';
      import Plan from './src/app/grundriss/page';
      createRoot(document.getElementById('app')).render(<Plan/>);
    ` },
    bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'link', setup(builder) {
      builder.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default "a"' }));
    } }],
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(5000);
    await page.route('http://plan.test/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
      if (url.pathname === '/api/nvr/overview') return route.fulfill({ json: [{id:'one',name:'Garage',online:true,last:new Date().toISOString(),events:1,outages:0,recent:[{id:'motion',timestamp:new Date().toISOString()}]}] });
      if (url.pathname === '/api/nvr/storage') return route.fulfill({json:{targets:[{stats:{cameraUsage:[{cameraId:'one',bytes:1073741824,last24hBytes:1073741824}]}}]}});
      return route.fulfill({ contentType: 'text/html', body: '<style>section>div:nth-child(2){height:300px}</style><div id="app"></div><script src="/app.js"></script>' });
    });
    await page.goto('http://plan.test/');
    await page.getByText(/Plan laden/).waitFor();
    const upload = size => page.locator('input[type=file]').evaluate(async (input, bytes) => {
      const canvas = document.createElement('canvas');
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      const files = new DataTransfer();
      files.items.add(new File([png, new Uint8Array(bytes - png.size)], 'plan.png', {type:'image/png'}));
      input.files = files.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
    }, size);
    await upload(50 * 1024 ** 2 + 1);
    await page.getByRole('alert').waitFor();
    await upload(50 * 1024 ** 2);
    await page.getByAltText('Grundriss').waitFor();
    await page.getByText('Bearbeiten',{exact:true}).click();
    await page.locator('aside button').first().click();
    await page.locator('section > div').nth(1).click();
    await page.reload();
    await page.getByAltText('Grundriss').waitFor();
    await page.getByText('Bild entfernen').click();
    await page.getByAltText('Grundriss').waitFor({state:'detached'});
    await page.reload();
    await page.getByText(/Plan laden/).waitFor();
    assert.equal(await page.getByAltText('Grundriss').count(), 0);
    const mode = page.getByLabel('Kameraansicht');
    const imageRequest = page.waitForRequest('**/api/thumbnail?**');
    await mode.selectOption('images');
    assert.equal(new URL((await imageRequest).url()).searchParams.get('cameraId'), 'one');
    await page.reload();
    await page.getByText(/Plan laden/).waitFor();
    assert.equal(await mode.inputValue(), 'images');
    const liveRequest = page.waitForRequest('**/api/stream/prepare');
    await mode.selectOption('live');
    assert.equal((await liveRequest).postDataJSON().quality, 'sub');
    await mode.selectOption('icons');
    const stream = page.waitForRequest('**/api/stream/prepare');
    await page.locator('section button[aria-label="Garage"]').click();
    assert.deepEqual((await stream).postDataJSON(), {cameraId:'one',quality:'sub'});
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByText('Bearbeiten',{exact:true}).click();
    await page.locator('section button[aria-label="Garage"]').click();
    await page.getByText('Pin entfernen').click();
    assert.equal(await page.locator('section button[aria-label="Garage"]').count(), 0);
    await page.getByText('Statistik').click();
    await page.getByText('1.00 GB').waitFor();
    await page.locator('summary').click();
    const flag = page.getByRole('button',{name:'Fehlalarm',exact:true});
    await flag.click();
    assert.equal(await flag.getAttribute('aria-pressed'),'true');
    await flag.click();
    assert.equal(await flag.getAttribute('aria-pressed'),'false');
    console.log('Floor plan and statistics passed');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
