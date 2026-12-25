const assert = require('node:assert/strict');
const http = require('node:http');
const { build } = require('esbuild');
const { chromium } = require('playwright');

async function main() {
  let server;
  let browser;
  try {
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React,{useState}from'react';import{createRoot}from'react-dom/client';
      import{CameraEditModal}from'./src/components/camera/CameraEditModal';
      import{createCameraEditDraft}from'./src/components/camera/cameraEditDraft';
      const initial={id:'camera',name:'Testkamera',ip:'192.0.2.1',snapshotUris:[],streamUris:[],recordMode:'motion'};
      function App(){
        const[camera,setCamera]=useState(initial);const[draft,setDraft]=useState(()=>createCameraEditDraft(initial));const[open,setOpen]=useState(true);
        return <><button onClick={()=>{setDraft(createCameraEditDraft(camera));setOpen(true)}}>Erneut öffnen</button>
          <output id="draft">{JSON.stringify(draft.motionMinAreaPercent)}</output>
          <output id="saved">{JSON.stringify(camera.motionMinAreaPercent)}</output>
          {open&&<CameraEditModal camera={camera} editDraft={draft} storageTargets={[]} onUpdateDraft={setDraft}
            onSave={()=>{setCamera({...camera,...JSON.parse(JSON.stringify(draft)),snapshotUris:[],streamUris:[]});setOpen(false)}}
            onClose={()=>setOpen(false)} onRemove={()=>{}}/>}</>;
      }createRoot(document.getElementById('app')).render(<App/>);
    ` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
    server = http.createServer((request, response) => {
      if (request.url === '/bundle.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle.outputFiles[0].contents); return; }
      response.setHeader('content-type', 'text/html');
      response.end('<meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div><script src="/bundle.js"></script>');
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    browser = await chromium.launch({ headless: true });
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport, hasTouch: viewport.width < 600 });
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      const select = page.getByLabel('Mindest-Bewegungsfläche (gegen Blätter/Wind)');
      await select.waitFor();
      assert.equal(await select.inputValue(), 'default');
      for (const value of ['0.5', '1', '1.5', '2', '3', '5', '8', 'default']) {
        await select.selectOption(value);
        assert.equal(await select.inputValue(), value);
        assert.equal(await page.locator('#draft').textContent(), value === 'default' ? 'null' : value);
        await page.getByRole('button', { name: 'Speichern & Bild testen', exact: true }).click();
        assert.equal(await page.locator('#saved').textContent(), value === 'default' ? 'null' : value);
        await page.getByRole('button', { name: 'Erneut öffnen', exact: true }).click();
        assert.equal(await select.inputValue(), value);
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Camera edit browser passed: every motion-area option stays selected and survives draft serialization/reopening on desktop and mobile.');
  } finally { await browser?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
