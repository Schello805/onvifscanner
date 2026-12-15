const os = require('node:os');
const fs = require('node:fs/promises');

function createLoadGovernor() {
  let state = { level: 'normal', cpuPercent: 0, ramPercent: 0, sampledAt: 0, analysisFactor: 1, optionalWork: true };
  let hot = 0;
  let cool = 0;
  const observe = ({ cpuPercent, ramPercent, now = Date.now() }) => {
    hot = cpuPercent >= 80 || ramPercent >= 85 ? hot + 1 : 0;
    cool = cpuPercent < 60 && ramPercent < 75 ? cool + 1 : 0;
    let level = state.level;
    if (cpuPercent >= 95 || ramPercent >= 93) level = 'critical';
    else if (hot >= 2) level = 'constrained';
    else if (cool >= 3) level = 'normal';
    state = { level, cpuPercent: Math.round(cpuPercent), ramPercent: Math.round(ramPercent), sampledAt: now, analysisFactor: level === 'normal' ? 1 : level === 'constrained' ? 2 : 4, optionalWork: level === 'normal' };
    return state;
  };
  return { observe, get: () => ({ ...state }) };
}

const key = Symbol.for('onvifscanner.load-governor');
const shared = globalThis[key] || (globalThis[key] = { governor: createLoadGovernor(), previous: null, pending: null });
async function sampleLoad() {
  if (shared.pending) return shared.pending;
  if (Date.now() - shared.governor.get().sampledAt < 1000) return shared.governor.get();
  shared.pending = (async () => {
    const now = Date.now();
    const total = os.cpus().reduce((result, cpu) => ({ idle: result.idle + cpu.times.idle, total: result.total + Object.values(cpu.times).reduce((sum, value) => sum + value, 0) }), { idle: 0, total: 0 });
    let usage;
    let capacity = os.availableParallelism?.() || os.cpus().length || 1;
    let available = os.freemem();
    let memoryTotal = os.totalmem();
    try {
      const memory = await fs.readFile('/proc/meminfo', 'utf8');
      available = Number(memory.match(/^MemAvailable:\s+(\d+)/m)?.[1]) * 1024 || available;
    } catch {}
    try {
      const [limit, used] = await Promise.all([fs.readFile('/sys/fs/cgroup/memory.max', 'utf8'), fs.readFile('/sys/fs/cgroup/memory.current', 'utf8')]);
      if (Number(limit) > 0 && Number(limit) < memoryTotal) {
        memoryTotal = Number(limit);
        const stats = await fs.readFile('/sys/fs/cgroup/memory.stat', 'utf8').catch(() => '');
        const reclaimable = Number(stats.match(/^inactive_file\s+(\d+)/m)?.[1]) || 0;
        available = Math.max(0, memoryTotal - Math.max(0, Number(used) - reclaimable));
      }
    } catch {}
    try {
      const [stat, max] = await Promise.all([fs.readFile('/sys/fs/cgroup/cpu.stat', 'utf8'), fs.readFile('/sys/fs/cgroup/cpu.max', 'utf8')]);
      usage = Number(stat.match(/^usage_usec\s+(\d+)/m)?.[1]);
      const [quota, period] = max.trim().split(/\s+/).map(Number);
      if (Number.isFinite(quota) && quota > 0 && period > 0) capacity = Math.min(capacity, quota / period);
    } catch {}
    let cpuPercent = shared.governor.get().cpuPercent;
    const previous = shared.previous;
    if (previous && now > previous.now) {
      if (Number.isFinite(usage) && Number.isFinite(previous.usage) && usage >= previous.usage) cpuPercent = (usage - previous.usage) / ((now - previous.now) * 1000 * capacity) * 100;
      else if (total.total > previous.total) cpuPercent = 100 * (1 - (total.idle - previous.idle) / (total.total - previous.total));
    }
    shared.previous = { ...total, usage, now };
    return shared.governor.observe({ cpuPercent: Math.max(0, Math.min(100, cpuPercent)), ramPercent: Math.max(0, Math.min(100, 100 * (1 - available / memoryTotal))), now });
  })().finally(() => { shared.pending = null; });
  return shared.pending;
}

module.exports = { createLoadGovernor, sampleLoad, getLoadState: () => shared.governor.get() };
