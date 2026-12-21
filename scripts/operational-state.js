const fs = require('node:fs/promises');
const path = require('node:path');
const key = Symbol.for('onvifscanner.operations');
const state = globalThis[key] || (globalThis[key] = { checkedAt: null, cameras: {}, incidents: [], decisions: [], timer: null, loaded: false, saving: false, dirty: false });
const filename = path.resolve('data/operations.json');
let externalRead = null;
let externalSnapshot = null;
let externalReadAt = 0;

function persist() {
  state.dirty = true;
  if (state.timer || state.saving) return;
  state.timer = setTimeout(async () => {
    state.timer = null;
    state.saving = true;
    state.dirty = false;
    try {
      await fs.mkdir(path.dirname(filename), { recursive: true });
      const temporary = filename + '.' + process.pid + '.tmp';
      await fs.writeFile(temporary, JSON.stringify(snapshot()));
      await fs.rename(temporary, filename);
    } catch (error) { console.warn('[Operations] Status konnte nicht gespeichert werden:', error.message); }
    finally { state.saving = false; if (state.dirty) persist(); }
  }, 1000);
  state.timer.unref?.();
}

function snapshot() { return { checkedAt: state.checkedAt, cameras: { ...state.cameras }, incidents: state.incidents.slice(), decisions: state.decisions.slice(), load: require('./load-governor').getLoadState() }; }
async function readOperationalState() {
  if (process.env.ONVIF_CAPTURE_EXTERNAL === 'true' && process.env.ONVIF_CAPTURE_ROLE !== 'worker') {
    if (externalRead) return externalRead;
    if (externalSnapshot && Date.now() - externalReadAt < 500) return externalSnapshot;
    externalRead = (async () => {
      try {
        const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
        if (!saved || typeof saved.cameras !== 'object' || !Array.isArray(saved.incidents) || !Array.isArray(saved.decisions)) throw new Error('Ungültiger Capture-Status');
        externalSnapshot = saved;
      } catch { externalSnapshot = { checkedAt: null, cameras: {}, incidents: [], decisions: [] }; }
      externalReadAt = Date.now();
      return externalSnapshot;
    })().finally(() => { externalRead = null; });
    return externalRead;
  }
  if (!state.loaded) {
    state.loaded = true;
    try {
      const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
      if (!state.checkedAt && saved && typeof saved.cameras === 'object' && saved.cameras) {
        state.incidents = Array.isArray(saved.incidents) ? saved.incidents.slice(0, 200) : [];
        state.decisions = [...state.decisions, ...(Array.isArray(saved.decisions) ? saved.decisions : [])].slice(0, 300);
      }
    } catch {}
  }
  return snapshot();
}

function publishHealth(cameras, now = Date.now()) {
  state.cameras = Object.fromEntries(cameras.map(camera => [camera.id, camera]));
  state.checkedAt = new Date(now).toISOString();
  persist();
}

function addIncident(incident) {
  const entry = { ...incident, id: require('node:crypto').randomUUID(), timestamp: new Date().toISOString() };
  state.incidents.unshift(entry);
  state.incidents.length = Math.min(200, state.incidents.length);
  persist();
  return entry;
}

function recordMotionDecision(camera, decision) {
  const now = Date.now();
  const previous = state.decisions.find(entry => entry.cameraId === camera.id);
  if (previous?.reason === decision.reason && decision.outcome !== 'accepted' && now - Date.parse(previous.timestamp) < 60000) return;
  const entry = { id: require('node:crypto').randomUUID(), timestamp: new Date(now).toISOString(), cameraId: camera.id, cameraName: camera.name, ...decision };
  state.decisions.unshift(entry);
  state.decisions.length = Math.min(300, state.decisions.length);
  persist();
}

module.exports = { readOperationalState, publishHealth, addIncident, recordMotionDecision };
