async function initializeRuntimeSettings() {
  const { PrismaClient } = require('@prisma/client');
  const { clampCameraSensitivities } = require('./reset-sensitivity');
  const prisma = new PrismaClient();
  try {
    try {
      await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
      await prisma.$queryRawUnsafe('PRAGMA busy_timeout = 5000;');
      await prisma.$queryRawUnsafe('PRAGMA synchronous = NORMAL;');
    } catch (error) { console.warn('[Database] SQLite-Startoptionen konnten nicht vollständig gesetzt werden:', error.message); }
    const settings = await prisma.settings.findUnique({ where: { id: 'default' } });
    if (settings?.timezone) process.env.TZ = settings.timezone;
    await clampCameraSensitivities(prisma);
  } finally { await prisma.$disconnect(); }
}
module.exports = { initializeRuntimeSettings };
