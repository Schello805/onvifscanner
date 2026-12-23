import { prisma } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const cameraId = params.get('cameraId') || '';
  const from = Date.parse(params.get('from') || '');
  const to = Date.parse(params.get('to') || '');
  if (!cameraId || cameraId.length > 200 || !Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 86400000) return Response.json({ error: 'Kamera und gültigen Zeitraum bis 24 Stunden angeben.' }, { status: 400 });
  try {
    const rows = await prisma.alarmLog.findMany({ where: { cameraId, timestamp: { gte: new Date(from), lt: new Date(to) } }, orderBy: { timestamp: 'asc' }, take: 5000, select: { id: true, cameraId: true, timestamp: true, message: true, objectDetections: true } });
    const formatter = new Intl.DateTimeFormat('de-DE', { timeZone: process.env.TZ || 'Europe/Berlin', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    return Response.json({ events: rows.map(row => ({ id: row.id, cameraId: row.cameraId, cameraName: '', timestamp: row.timestamp.toISOString(), timeStr: formatter.format(row.timestamp), totalMinutes: 0, message: row.message || 'Bewegung erkannt', objectDetections: (() => { try { const parsed = JSON.parse(row.objectDetections || '[]'); return Array.isArray(parsed) ? parsed.slice(0, 64) : []; } catch { return []; } })() })) }, { headers: { 'cache-control': 'no-store' } });
  } catch { return Response.json({ error: 'Ereignismarkierungen derzeit nicht verfügbar.' }, { status: 503 }); }
}
