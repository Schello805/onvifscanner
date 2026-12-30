const path = require('node:path');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');

async function compileCaptureApi(directory = process.cwd(), distName = process.env.NEXT_DIST_DIR || '.next') {
  const filename = path.resolve(directory, distName, 'capture-thumbnail.cjs');
  const temporary = filename + '.' + process.pid + '.tmp';
  try {
    await require('esbuild').build({ entryPoints: [path.join(directory, 'src/server/thumbnail.ts')], outfile: temporary, bundle: true, packages: 'external', platform: 'node', format: 'cjs', target: 'node20', tsconfig: path.join(directory, 'tsconfig.json'), logLevel: 'warning' });
    await fs.rename(temporary, filename);
    await require('esbuild').build({ entryPoints: [path.join(directory, 'src/lib/recordingHls.ts')], outfile: temporary, bundle: true, platform: 'node', format: 'cjs', target: 'node20' });
    await fs.rename(temporary, path.resolve(directory, distName, 'recording-index.cjs'));
    let commit = null;
    let dirty = true;
    try {
      commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' }).trim();
      dirty = Boolean(execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: directory, encoding: 'utf8' }).trim());
    } catch {}
    const pkg = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
    await fs.writeFile(path.resolve(directory, distName, 'runtime-release.json'), JSON.stringify({ version: pkg.version, commit, dirty }));
  } finally { await fs.rm(temporary, { force: true }); }
}
module.exports = { compileCaptureApi };
