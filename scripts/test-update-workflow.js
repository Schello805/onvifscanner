const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');

function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'onvif-update-flow-'));
  const origin = path.join(directory, 'origin');
  const app = path.join(directory, 'app');
  const mocks = path.join(directory, 'bin');
  const git = (args, cwd = origin) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (filename, value) => { fs.mkdirSync(path.dirname(filename), { recursive: true }); fs.writeFileSync(filename, value); };
  const commit = message => { git(['add', '.']); git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', message]); return git(['rev-parse', 'HEAD']); };
  try {
    fs.mkdirSync(origin); fs.mkdirSync(mocks);
    git(['init']); git(['branch', '-M', 'main']);
    write(path.join(origin, '.gitignore'), 'data/\n.next*\nnode_modules/\n');
    for (const name of ['update.sh', 'update-safety.sh', 'update-transaction.js', 'backup-database.js', 'preflight-web.js']) write(path.join(origin, 'scripts', name), fs.readFileSync(path.join(__dirname, name)));
    write(path.join(origin, 'prisma/schema.prisma'), '// unchanged fixture schema\n');
    const publishPackage = version => {
      write(path.join(origin, 'package.json'), JSON.stringify({ name: 'onvifscanner', version, dependencies: {} }));
      write(path.join(origin, 'package-lock.json'), JSON.stringify({ name: 'onvifscanner', version, packages: { '': { name: 'onvifscanner', version } } }));
    };
    publishPackage('1.0.0'); const old = commit('old fixture');
    publishPackage('1.1.0'); commit('candidate fixture');
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--local', origin, app], { stdio: 'pipe' });
    git(['reset', '--hard', old], app);
    write(path.join(app, '.next/BUILD_ID'), 'original');
    write(path.join(app, '.next/runtime-release.json'), JSON.stringify({ version: '1.0.0', commit: old, dirty: false }));
    write(path.join(app, 'data/service-active'), 'true');
    const executable = (name, body) => { const file = path.join(mocks, name); write(file, '#!/usr/bin/env bash\nset -euo pipefail\n' + body + '\n'); fs.chmodSync(file, 0o755); };
    executable('node', `if [[ "$1" == *transaction.cjs ]]; then
  if [[ "${'$'}{2:-}" == "preflight" ]]; then exit 0; fi
  if [[ "${'$'}{2:-}" == "health" ]]; then
    current="$(cat .next/BUILD_ID)"
    [[ "$current" != "${'$'}{FAIL_CANDIDATE:-}" ]]
    exit $?
  fi
fi
exec ${JSON.stringify(process.execPath)} "$@"`);
    executable('npm', `if [[ "$1" == "run" && "${'$'}{2:-}" == "build" ]]; then
  ${JSON.stringify(process.execPath)} -e 'const fs=require("fs");const cp=require("child_process");const file="data/build-counter";const count=Number(fs.existsSync(file)?fs.readFileSync(file):0)+1;fs.writeFileSync(file,String(count));const folder=process.env.BUILD_STAGE_ONLY==="true"?".next-staging":".next";fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(folder+"/BUILD_ID","candidate-"+count);const pkg=JSON.parse(fs.readFileSync("package.json"));fs.writeFileSync(folder+"/runtime-release.json",JSON.stringify({version:pkg.version,commit:cp.execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),dirty:false}));'
fi
mkdir -p node_modules/.bin
touch node_modules/.bin/next node_modules/.bin/prisma
chmod +x node_modules/.bin/next node_modules/.bin/prisma`);
    executable('npx', 'exit 0'); executable('pm2', 'exit 1'); executable('sudo', 'exec "$@"');
    executable('systemctl', `if [[ "$*" == *onvifscanner-capture.service* ]]; then exit 1; fi
case "$1" in
  is-active) [[ -f data/service-active ]] ;;
  stop) rm -f data/service-active ;;
  start) touch data/service-active ;;
  *) exit 0 ;;
esac`);
    const env = { ...process.env, PATH: `${mocks}:${process.env.PATH}`, UPDATE_HEALTH_URL: 'http://127.0.0.1:0/api/health' };
    delete env.APP_USER; delete env.APP_DIR; delete env.DATABASE_URL;
    const update = fail => spawnSync('bash', ['scripts/update.sh'], { cwd: app, env: { ...env, FAIL_CANDIDATE: fail || '' }, encoding: 'utf8', timeout: 30000 });
    const successful = update();
    assert.equal(successful.status, 0, successful.stdout + successful.stderr);
    assert.equal(fs.readFileSync(path.join(app, '.next/BUILD_ID'), 'utf8'), 'candidate-1');
    assert.equal(fs.existsSync(path.join(app, 'data/.update-state/transaction.json')), false);
    const activeCommit = git(['rev-parse', 'HEAD'], app);
    const failure = update('candidate-2');
    assert.notEqual(failure.status, 0);
    assert.match(failure.stdout + failure.stderr, /vorherigen Code und Build/);
    assert.equal(fs.readFileSync(path.join(app, '.next/BUILD_ID'), 'utf8'), 'candidate-1');
    assert.equal(git(['rev-parse', 'HEAD'], app), activeCommit);
    assert.equal(fs.existsSync(path.join(app, 'data/service-active')), true);
    assert.equal(fs.existsSync(path.join(app, 'data/.update-state/transaction.json')), false);
    write(path.join(origin, 'prisma/schema.prisma'), '// incompatible fixture schema\n');
    commit('schema change fixture');
    const schema = update();
    assert.notEqual(schema.status, 0);
    assert.match(schema.stdout + schema.stderr, /schema geändert/i);
    assert.equal(git(['rev-parse', 'HEAD'], app), activeCommit);
    assert.equal(fs.readFileSync(path.join(app, 'prisma/schema.prisma'), 'utf8'), '// unchanged fixture schema\n');
    console.log('Update shell workflow tests passed: offline build activation, online staging, health failure rollback, restored service state, frozen recovery helper and rejection of schema changes.');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
try { main(); } catch (error) { console.error(error); process.exitCode = 1; }
