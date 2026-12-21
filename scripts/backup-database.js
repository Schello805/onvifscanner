const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

async function backupDatabase({ directory = process.cwd(), databaseUrl = process.env.DATABASE_URL || `file:${path.join(directory, 'data/onvifscanner.db')}` } = {}) {
  const source = databaseUrl.startsWith('file:') ? databaseUrl.slice(5).split('?')[0] : '';
  if (!source || !path.isAbsolute(source)) throw new Error('Datenbank-Backup benötigt eine absolute SQLite-Datei-URL.');
  try { await fs.access(source); } catch { return null; }
  const { PrismaClient } = require('@prisma/client');
  const client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const destination = path.join(directory, `data/onvifscanner.db.backup-${new Date().toISOString().replace(/\D/g, '')}-${randomUUID().slice(0, 8)}`);
  try {
    await client.$executeRawUnsafe(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);
    await fs.chmod(destination, 0o600);
    const latest = path.join(directory, 'data/onvifscanner.db.backup-pre-update');
    await fs.copyFile(destination, latest);
    await fs.chmod(latest, 0o600);
    const names = (await fs.readdir(path.join(directory, 'data'))).filter(name => /^onvifscanner\.db\.backup-\d+(?:-[a-f0-9]{8})?$/.test(name)).sort().reverse();
    for (const name of names.slice(5)) await fs.unlink(path.join(directory, 'data', name));
    return destination;
  } catch (error) { await fs.rm(destination, { force: true }); throw error; }
  finally { await client.$disconnect(); }
}
if (require.main === module) backupDatabase().then(filename => console.log(filename ? `SQLite-Snapshot erstellt: ${filename}` : 'Noch keine SQLite-Datei vorhanden.')).catch(error => { console.error('[Backup]', error.message); process.exitCode = 1; });
module.exports = { backupDatabase };
