const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { runStorageIO } = require('./storage-io');

function createCleanupPreview({ prisma, io = runStorageIO, directory = process.cwd(), now = Date.now } = {}) {
  const root = path.join(directory, 'data/cleanup-previews');
  const preview = async targetId => {
    const targets = await prisma.storageTarget.findMany({ where: targetId ? { id: targetId, enabled: true } : { enabled: true } });
    if (!targets.length || targets.length > 32) throw new Error('Kein aktives Speicherziel oder zu viele Ziele. Einzelnes Ziel auswählen.');
    const plans = [];
    for (const target of targets) {
      const result = await io('retentionPreview', { path: target.path, maxDays: target.maxDays, minFreeSpaceGb: target.minFreeSpaceGb });
      plans.push({ target: { id: target.id, name: target.name, path: target.path, maxDays: target.maxDays, minFreeSpaceGb: target.minFreeSpaceGb }, ...result });
    }
    if (plans.reduce((sum, plan) => sum + plan.candidates.length, 0) > 5000) throw new Error('Mehr als 5000 Clips. Einzelnes Speicherziel auswählen.');
    await fs.mkdir(root, { recursive: true });
    const files = await fs.readdir(root);
    for (const filename of files) {
      try { if (now() - (await fs.stat(path.join(root, filename))).mtimeMs > 5 * 60000) await fs.unlink(path.join(root, filename)); } catch {}
    }
    if ((await fs.readdir(root)).length >= 20) throw new Error('Zu viele offene Vorschauen. In fünf Minuten erneut versuchen.');
    const token = randomUUID();
    const expiresAt = now() + 5 * 60000;
    await fs.writeFile(path.join(root, token + '.json'), JSON.stringify({ expiresAt, plans }), { flag: 'wx', mode: 0o600 });
    return { token, expiresAt, targets: plans.map(plan => ({ targetId: plan.target.id, name: plan.target.name, files: plan.candidates.length, bytes: plan.freedBytes, examples: plan.candidates.slice(0, 20).map(file => ({ name: file.name, cameraId: file.cameraId, bytes: file.size, reason: file.reason })) })) };
  };
  const prepare = async token => {
    if (!/^[\da-f-]{36}$/.test(token || '')) throw new Error('Gültige Bereinigungsvorschau erforderlich.');
    const filename = path.join(root, token + '.json');
    if ((await fs.stat(filename)).size > 2000000) throw new Error('Ungültige Vorschaugröße.');
    const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
    if (saved.expiresAt < now()) throw new Error('Vorschau abgelaufen. Erneut prüfen.');
    for (const plan of saved.plans) {
      const current = await prisma.storageTarget.findUnique({ where: { id: plan.target.id } });
      if (!current?.enabled || ['path', 'maxDays', 'minFreeSpaceGb'].some(key => current[key] !== plan.target[key])) throw new Error('Speicherregeln seit Vorschau geändert. Erneut prüfen.');
    }
    const running = filename + '.running';
    await fs.rename(filename, running);
    return onProgress => run(saved, running, onProgress);
  };
  const run = async (saved, running, onProgress) => {
    const results = [];
    let processed = 0;
    const count = saved.plans.reduce((sum, plan) => sum + plan.candidates.length, 0);
    onProgress?.(processed, count);
    try {
      for (const plan of saved.plans) {
        const total = { targetId: plan.target.id, name: plan.target.name, deletedFiles: 0, freedBytes: 0, skippedFiles: 0 };
        for (let offset = 0; offset < plan.candidates.length; offset += 32) {
          let result;
          try {
            result = await io('retentionDelete', { path: plan.target.path, device: plan.device, candidates: plan.candidates.slice(offset, offset + 32) });
          } catch (error) {
            total.error = `${error.message} ${total.deletedFiles} Löschungen bestätigt. Letzter Block unklar; neue Vorschau erstellen.`;
            break;
          }
          total.deletedFiles += result.deletedFiles;
          total.freedBytes += result.freedBytes;
          total.skippedFiles += result.skippedFiles;
          processed += result.deletedFiles + result.skippedFiles;
          onProgress?.(processed, count);
          if (!result.deletedPaths.length) continue;
          try {
            await prisma.motionRecording.updateMany({ where: { filePath: { in: result.deletedPaths } }, data: { status: 'deleted', filePath: null } });
          } catch {
            total.error = 'Dateien gelöscht, aber Datenbank-Metadaten konnten nicht vollständig aktualisiert werden.';
            break;
          }
        }
        results.push(total);
      }
    } finally { await fs.unlink(running).catch(() => undefined); }
    return results;
  };
  return { preview, prepare, execute: async token => (await prepare(token))() };
}
module.exports = { createCleanupPreview };
