const assert = require('node:assert/strict');
const { build } = require('esbuild');
const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');

async function main() {
  const stylesheet = await require('postcss')([require('tailwindcss')('./tailwind.config.ts'), require('autoprefixer')]).process(await fs.readFile('src/app/globals.css','utf8'), {from:'src/app/globals.css'});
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
  const directory = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'plan-test-'));
  const entry = path.resolve('src/app/api/nvr/floorplan/route.ts');
  const output = path.join(directory,'api.cjs');
  await build({entryPoints:[entry],platform:'node',bundle:true,outfile:output});
  const cwd = process.cwd();
  process.chdir(directory);
  const api = require(output);
  process.chdir(cwd);
  const server = http.createServer(async (req,res) => {
    const request = new Request('http://localhost'+req.url,{method:req.method,headers:req.headers,body:req.method==='PUT'?req:undefined,duplex:'half'});
    const response = await api[req.method](request);
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:'+server.address().port+'/';
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(15000);
    const fixture = route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/nvr/floorplan') return route.continue();
      if (url.pathname === '/style.css') return route.fulfill({ contentType:'text/css',body:stylesheet.css });
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
      if (url.pathname === '/api/nvr/overview') return route.fulfill({ json: [{id:'one',name:'Garage',online:true,last:new Date().toISOString(),events:1,outages:0,recent:[{id:'motion',timestamp:new Date().toISOString()}]}] });
      if (url.pathname === '/api/nvr/storage') return route.fulfill({json:{targets:[{stats:{cameraUsage:[{cameraId:'one',bytes:1073741824,last24hBytes:1073741824}]}}]}});
      return route.fulfill({ contentType: 'text/html', body: '<link rel="stylesheet" href="/style.css"><div id="app"></div><script src="/app.js"></script>' });
    };
    await page.route(origin+'**',fixture);
    await page.goto(origin);
    await page.getByText(/Plan laden/).waitFor();
    await page.getByText('Ohne Bild starten').click();
    await page.getByLabel('Kamera platzieren').selectOption('one');
    await page.getByText('Garage hier platzieren').waitFor();
    await page.evaluate(async () => {
      localStorage.setItem("nvr.plan.v1",JSON.stringify({pins:{one:{x:33,y:42}}}));
      const blob = await new Promise(resolve => document.createElement('canvas').toBlob(resolve));
      const db = await new Promise(resolve => {
        const request = indexedDB.open('nvr.floorplan',1);
        request.onsuccess = () => resolve(request.result);
      });
      const transaction = db.transaction('images','readwrite');
      transaction.objectStore('images').put(blob,'plan');
      await new Promise(resolve => {transaction.oncomplete = resolve;});
      db.close();
    });
    await page.reload();
    await page.getByAltText('Grundriss').evaluate(image => image.decode());
    await page.locator('section button[aria-label="Garage"]').waitFor();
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
    await page.getByText(/Plan laden/).waitFor();
    await page.getByAltText('Grundriss').waitFor();
    await page.getByText('Bearbeiten',{exact:true}).click();
    await page.locator('aside button').first().click();
    await page.getByAltText('Grundriss').click();
    await page.getByText(/Plan laden/).waitFor();
    await page.locator('section button[aria-label="Garage"]').waitFor();
    const second = await browser.newPage();
    await second.route(origin+'**',fixture);
    await second.goto(origin);
    await second.locator('section button[aria-label="Garage"]').waitFor();
    await second.getByAltText('Grundriss').evaluate(image => image.decode());
    await second.close();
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
    await page.getByLabel('Vollbild',{exact:true}).click();
    await page.getByLabel('Vergrößern').click();
    await page.getByText('125%').waitFor();
    await page.getByLabel('Vollbild verlassen').click();
    const pin = page.locator('section button[aria-label="Garage"]');
    const hoverRequest = page.waitForRequest('**/api/stream/prepare');
    await pin.hover();
    await hoverRequest;
    await page.mouse.move(0,0);
    const stream = page.waitForRequest('**/api/stream/prepare');
    await page.locator('section button[aria-label="Garage"]').click();
    assert.deepEqual((await stream).postDataJSON(), {cameraId:'one',quality:'sub'});
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByText('Bearbeiten',{exact:true}).click();
    await page.locator('section button[aria-label="Garage"]').click();
    await page.getByRole('checkbox').click();
    await page.getByLabel('Blickrichtung',{exact:true}).waitFor();
    const width = page.getByLabel('Öffnungswinkel',{exact:true});
    assert.equal(await width.inputValue(), '90');
    const savedWidth = page.waitForResponse(response => response.request().method()==='PUT');
    await width.press('End');
    assert.equal((await (await savedWidth).json()).pins.one.fov,180);
    await page.getByText('Pin entfernen').click();
    await page.locator('section button[aria-label="Garage"]').waitFor({state:'detached'});
    assert.equal(await page.locator('section button[aria-label="Garage"]').count(), 0);
    await page.getByLabel('Sichtfelder',{exact:true}).click();
    const placed = page.waitForResponse(response=>response.request().method()==='PUT');
    await page.locator('section .cursor-crosshair').click();
    const pinData = (await (await placed).json()).pins.one;
    assert.equal(pinData.angle,0);
    assert.equal(pinData.fov,90);
    await page.getByLabel('Öffnungswinkel',{exact:true}).waitFor();
    assert.equal(await page.getByRole('checkbox').isChecked(),true);
    assert.equal(await page.getByLabel('Sichtfelder',{exact:true}).getAttribute('aria-pressed'),'true');
    await page.getByText('Statistik').click();
    await page.getByText('1.00 GB').waitFor();
    await page.locator('summary').click();
    const flag = page.getByRole('button',{name:'Fehlalarm',exact:true});
    await flag.click();
    assert.equal(await flag.getAttribute('aria-pressed'),'true');
    await flag.click();
    assert.equal(await flag.getAttribute('aria-pressed'),'false');
    await page.route('**/api/nvr/overview',route=>route.fulfill({json:[
      {id:'one',name:'Garage',online:true},{id:'two',name:'Hof',online:true},
    ]}));
    await page.reload();
    await page.getByText('Bearbeiten',{exact:true}).click();
    await page.getByLabel('Kamera platzieren').selectOption('two');
    await page.locator('section .cursor-crosshair').click({position:{x:50,y:50}});
    await page.getByText('Verbundene Kameras',{exact:true}).click();
    const linked = page.waitForResponse(response=>response.request().method()==='PUT');
    await page.getByRole('checkbox',{name:/Garage/}).click();
    const pins = (await (await linked).json()).pins;
    assert.equal(pins.one.links.two,true);
    assert.equal(pins.two.links.one,true);
    await page.locator('section svg line[stroke-dasharray]').waitFor();
    await page.getByRole('button',{name:'Auto',exact:true}).click();
    await page.getByText('Nicht benachbart').waitFor();
    console.log('Floor plan, connections and statistics passed');
  } finally { await browser.close(); server.close(); await fs.rm(directory,{recursive:true,force:true}); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
