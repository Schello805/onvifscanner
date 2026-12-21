const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createResourceSampler, classify, parseStat } = require('./resource-usage');
const { checkCapture } = require('./check-capture');

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nvr-resources-'));
  try {
    const proc = path.join(directory, 'proc');
    await fs.mkdir(path.join(directory, 'data'));
    await fs.mkdir(proc);
    await fs.writeFile(path.join(directory, 'data/capture-owner.pid'), '200');
    let time = 0;
    const stat = (pid, parent, ticks, birth = 100) => {
      const fields = Array(22).fill('0');
      fields[0] = 'S'; fields[1] = parent; fields[11] = ticks; fields[19] = birth;
      return `${pid} (node (worker)) ${fields.join(' ')}`;
    };
    const processFixture = async (pid, parent, ticks, argv, birth) => {
      const folder = path.join(proc, String(pid));
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(path.join(folder, 'stat'), stat(pid, parent, ticks, birth));
      await fs.writeFile(path.join(folder, 'cmdline'), argv.join('\0'));
      await fs.writeFile(path.join(folder, 'status'), 'VmRSS: 1024 kB\n');
      try { await fs.symlink(directory, path.join(folder, 'cwd')); } catch {}
    };
    await processFixture(100, 1, 10, ['node', 'server.js']);
    await processFixture(200, 1, 20, ['node', 'scripts/capture-service.js']);
    await processFixture(201, 200, 30, ['/usr/bin/mediamtx', 'secret-config']);
    await processFixture(202, 100, 40, ['ffmpeg', '-i', 'rtsp://secret:password@camera', 'playback-cache/file']);
    await processFixture(999, 1, 900, ['unrelated']);
    const cpu = total => fs.writeFile(path.join(proc, 'stat'), `cpu ${total} 0 0 0 0 0 0 0 999\ncpu0 0\ncpu1 0\n`);
    await cpu(1000);
    const sample = createResourceSampler({ proc, directory, pid: 100, platform: 'linux', now: () => time, capacity: 2, memory: 104857600 });
    const first = await sample();
    assert.equal(first.mode, 'separate');
    assert.equal(first.groups.length, 4);
    assert.equal(first.groups[0].cpuPercent, null);
    assert.equal(first.groups[0].ramPercent, 1);
    assert.equal(JSON.stringify(first).includes('secret'), false);
    assert.equal(JSON.stringify(first).includes('password'), false);
    assert.deepEqual(await sample(), first);
    time += 5000;
    await cpu(1200);
    await processFixture(100, 1, 30, ['node', 'server.js']);
    const second = await sample();
    assert.equal(second.groups.find(group => group.id === 'web').cpuPercent, 10);
    await fs.mkdir(path.join(proc, 'self'));
    await fs.mkdir(path.join(proc, 'cgroup/container'), { recursive: true });
    await fs.writeFile(path.join(proc, 'self/cgroup'), '0::/container\n');
    await fs.writeFile(path.join(proc, 'cgroup/cpu.max'), '100000 100000');
    await fs.writeFile(path.join(proc, 'cgroup/memory.max'), '52428800');
    await fs.writeFile(path.join(proc, 'cgroup/container/cpu.max'), 'max 100000');
    time += 5000;
    await cpu(1400);
    await processFixture(100, 1, 50, ['node', 'server.js']);
    const limited = await sample();
    assert.equal(limited.capacity, 1);
    assert.equal(limited.groups.find(group => group.id === 'web').cpuPercent, 20);
    assert.equal(limited.groups.find(group => group.id === 'web').ramPercent, 2);
    time += 20000;
    await cpu(1600);
    assert.equal((await sample()).groups.find(group => group.id === 'web').cpuPercent, null);
    time += 5000;
    await cpu(1800);
    await processFixture(100, 1, 9000, ['node', 'server.js'], 999);
    const reused = await sample();
    assert.equal(reused.groups.find(group => group.id === 'web').cpuPercent, null);
    await fs.writeFile(path.join(directory, 'data/capture-owner.pid'), '999');
    time += 5000;
    assert.equal((await sample()).mode, 'unknown');
    await fs.writeFile(path.join(directory, 'data/capture-owner.pid'), '100');
    time += 5000;
    assert.equal((await sample()).mode, 'combined');
    assert.equal(classify(['ffmpeg', '-frames:v', '1'], 'analysis'), 'images');
    assert.equal(classify(['ffmpeg', '-f', 'rtsp', 'rtsp://localhost'], 'analysis'), 'media');
    assert.equal(classify(['node', 'scripts/storage-io-worker.js'], 'web'), 'storage');
    assert.equal(parseStat(stat(3, 1, 50)).ticks, 50);
    assert.throws(() => parseStat('bad'));
    const unsupported = createResourceSampler({ platform: 'darwin' });
    assert.equal((await unsupported()).available, false);
    await fs.unlink(path.join(proc, 'stat'));
    time += 5000;
    assert.equal((await sample()).available, false);
    const calls = [];
    const checkOptions = {
      platform: 'linux', directory,
      run: async (command, args) => {
        calls.push([command, ...args]);
        return { stdout: args[1] === 'onvifscanner.service' ? '100' : '200' };
      },
      readFile: async filename => {
        if (filename.endsWith('capture-owner.pid')) return '200';
        if (filename.endsWith('environ')) return 'ONVIF_CAPTURE_EXTERNAL=true\0SECRET=not-for-output';
        return JSON.stringify({ checkedAt: new Date().toISOString(), cameras: { a: { checkedAt: new Date().toISOString(), recording: 'writing' } } });
      },
      sampler: () => async () => ({ available: true, mode: 'separate', groups: [{ id: 'media' }] }),
      wait: async () => {}, output: () => {},
    };
    const report = await checkCapture(checkOptions);
    assert.equal(report.writing, 1);
    assert.equal(JSON.stringify(report).includes('not-for-output'), false);
    assert.ok(calls.every(call => call[0] === 'systemctl' && call[1] === 'show'));
    await assert.rejects(checkCapture({ ...checkOptions, platform: 'darwin' }), /Linux/);
    await assert.rejects(checkCapture({ ...checkOptions, run: async () => ({ stdout: '100' }) }), /nicht getrennt/);
    await assert.rejects(checkCapture({ ...checkOptions, readFile: async () => '0' }), /Sperre/);
    await assert.rejects(checkCapture({ ...checkOptions, sampler: () => async () => ({ available: false }) }), /verifiziert/);
    await assert.rejects(checkCapture({ ...checkOptions, readFile: async filename => filename.endsWith('operations.json') ? JSON.stringify({ checkedAt: '2000-01-01' }) : checkOptions.readFile(filename) }), /veraltet/);
    console.log('Resource attribution: ownership, isolation, CPU deltas, PID reuse, cache and unavailable state passed.');
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
