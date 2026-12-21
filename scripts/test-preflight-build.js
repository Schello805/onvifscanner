const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { preflight } = require('./update-transaction');

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onvif-preflight-'));
  try {
    await fs.cp(path.resolve('.next'), path.join(directory, '.next-staging'), { recursive: true, mode: constants.COPYFILE_FICLONE, filter: source => path.basename(source) !== 'cache' });
    await fs.copyFile('package.json', path.join(directory, 'package.json'));
    await fs.copyFile('next.config.mjs', path.join(directory, 'next.config.mjs'));
    await fs.symlink(path.resolve('node_modules'), path.join(directory, 'node_modules'), 'dir');
    await preflight(directory, '.next-staging');
    await fs.rename(path.join(directory, '.next-staging'), path.join(directory, '.next'));
    await preflight(directory, '.next');
    await assert.rejects(fs.access(path.join(directory, 'data/capture-owner.pid')));
    const pkg = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
    await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({ ...pkg, version: '0.0.0-invalid-candidate' }));
    await assert.rejects(preflight(directory, '.next'), /stabil/);
    console.log('Production preflight tests passed: staged boot, renamed build boot, no capture side effects and rejection of mismatched runtime versions.');
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}
let finished = false;
process.once('beforeExit', () => { if (!finished) { console.error('Preflight-Test wurde nicht vollständig abgeschlossen.'); process.exitCode = 1; } });
main().then(() => { finished = true; }).catch(error => { finished = true; console.error(error); process.exitCode = 1; });
