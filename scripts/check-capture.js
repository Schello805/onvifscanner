const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { createResourceSampler } = require('./resource-usage');
const execute = promisify(execFile);

async function checkCapture({ platform = process.platform, directory = process.cwd(), readFile = fs.readFile, run = execute, sampler = createResourceSampler, wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)), output = value => console.log(JSON.stringify(value, null, 2)) } = {}) {
  if (platform !== 'linux') throw new Error('Diesen Befehl auf dem Linux-NVR im App-Verzeichnis ausführen.');
  const servicePid = async name => {
    const { stdout } = await run('systemctl', ['show', name, '--property=MainPID', '--value'], { timeout: 5000 });
    const pid = Number(stdout.trim());
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`${name}: kein laufender Hauptprozess.`);
    return pid;
  };
  const [webPid, capturePid] = await Promise.all([servicePid('onvifscanner.service'), servicePid('onvifscanner-capture.service')]);
  if (webPid === capturePid) throw new Error('Web- und Capture-Prozess sind nicht getrennt.');
  const owner = Number(await readFile(path.join(directory, 'data/capture-owner.pid'), 'utf8'));
  if (owner !== capturePid) throw new Error('Capture-PID stimmt nicht mit der Aufnahme-Sperre überein.');
  const webEnvironment = (await readFile(`/proc/${webPid}/environ`, 'utf8')).split('\0');
  if (!webEnvironment.includes('ONVIF_CAPTURE_EXTERNAL=true')) throw new Error('Laufender Webprozess verwendet keinen externen Capture-Dienst.');
  const sample = sampler({ pid: webPid, directory });
  const first = await sample();
  if (!first.available || first.mode !== 'separate' || !first.groups.some(group => group.id === 'media' && group.processes > 0)) throw new Error('Getrennter Capture-Dienst mit MediaMTX konnte nicht verifiziert werden.');
  const readState = async () => {
    const state = JSON.parse(await readFile(path.join(directory, 'data/operations.json'), 'utf8'));
    const checkedAt = Date.parse(state.checkedAt);
    if (!Number.isFinite(checkedAt) || Date.now() - checkedAt > 60000 || checkedAt > Date.now()) throw new Error('Capture-Prüfstatus fehlt oder ist veraltet.');
    return state;
  };
  const before = await readState();
  await wait(6000);
  const after = await readState();
  const resources = await sample();
  if (await servicePid('onvifscanner.service') !== webPid || await servicePid('onvifscanner-capture.service') !== capturePid) throw new Error('Ein Dienst wurde während der Prüfung neu gestartet.');
  const cameras = Object.values(after.cameras || {}).filter(camera => Date.now() - Date.parse(camera.checkedAt) >= 0 && Date.now() - Date.parse(camera.checkedAt) < 60000);
  if (!resources.available || resources.mode !== 'separate' || !resources.groups.some(group => group.id === 'media' && group.processes > 0) || !cameras.length) throw new Error('Keine aktuelle Kamera-Prüfung mit getrenntem Mediendienst nachgewiesen.');
  const report = {
    checkedAt: new Date().toISOString(), webPid, capturePid, separate: resources.mode === 'separate',
    statusAdvanced: Date.parse(after.checkedAt) > Date.parse(before.checkedAt),
    camerasChecked: cameras.length, writing: cameras.filter(camera => camera.recording === 'writing').length,
    resources, note: 'Nur lesende Momentaufnahme, kein Nachweis lückenloser Aufnahmen. Keine Dienste oder Kameraeinstellungen verändert.',
  };
  output(report);
  return report;
}

if (require.main === module) checkCapture().catch(error => { console.error(`[Capture-Prüfung] ${error.message}`); process.exitCode = 1; });
module.exports = { checkCapture };
