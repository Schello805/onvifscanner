const fs = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');

const state = { startedAt: Date.now(), lastAt: 0, count: 0, cameras: [], queueSize: 0 };
const underPressure = () => state.lastAt > 0 && Date.now() - state.lastAt < 60000;

function observe(line, now = Date.now()) {
  const match = /\[path ([^\]]{1,160})\] \[record(?:er)?\] (?:write queue is full|reader is too slow, discarding \d+)/i.exec(line);
  if (!match) return false;
  state.count++;
  state.lastAt = now;
  state.cameras = [{ id: match[1], at: now }, ...state.cameras.filter(camera => camera.id !== match[1])].slice(0, 64);
  return true;
}

function monitorQueues(child, directory, size) {
  if (!child.stdout && !child.stderr) return;
  state.queueSize = Number(size);
  const destination = path.join(directory, 'data', 'recording-pressure.json');
  let timer;
  function save() {
    if (timer) return;
    timer = setTimeout(async () => {
      timer = null;
      try {
        await fs.writeFile(destination + '.tmp', JSON.stringify(state));
        await fs.rename(destination + '.tmp', destination);
      } catch (error) { console.warn('[Recording pressure]', error.code); }
    }, 1000);
    timer.unref();
  }
  save();
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue;
    stream.pipe(stream === child.stdout ? process.stdout : process.stderr, { end: false });
    createInterface({ input: stream }).on('line', line => { if (observe(line)) save(); });
  }
}

module.exports = { observe, monitorQueues, underPressure };
