import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const details = new URL(request.url).searchParams.has("stats");
  const since = new Date(Date.now() - 86400000);
  const cameras = await prisma.camera.findMany({
    orderBy: { name: "asc" },
    select: { id: true, name: true, ip: true, status: { select: { isOnline: true } }, motionEventLastSeen: true,
      alarms: { where: {timestamp:{gte:new Date(Date.now()-60000)}}, take:1, orderBy:{timestamp:"desc"}, select:{objectClasses:true,message:true,timestamp:true} } },
  });
  const rows = await Promise.all(cameras.map(async camera => {
    const where = { cameraId: camera.id, timestamp: { gte: since } };
    const alarm = camera.alarms[0];
    const base = { id: camera.id, name: camera.name, ip: camera.ip, online: camera.status?.isOnline ?? null, last: camera.motionEventLastSeen,
      person: !!alarm && /\bperson\b/i.test(alarm.objectClasses || alarm.message || "") };
    if (!details) return base;
    const [events, outages, recent] = await Promise.all([
      prisma.alarmLog.count({ where }),
      prisma.cameraStatusLog.count({ where: { ...where, status: "offline" } }),
      prisma.alarmLog.findMany({ where, orderBy: { timestamp: "desc" }, take: 100, select: { id: true, timestamp: true, message: true } }),
    ]);
    return { ...base, events, outages, recent };
  }));
  return Response.json(rows, { headers: { "Cache-Control": "no-store" } });
}
