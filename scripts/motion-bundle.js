function createMotionBundle(send, schedule = setTimeout, windowMs = 90000) {
  const groups = new Map();
  return async function notify(prisma, camera, message, options) {
    if (!camera.notificationsEnabled || !windowMs) return send(prisma, camera, message, options);
    const existing = groups.get(camera.id);
    if (existing) {
      existing.count++;
      return { sent: false, reason: 'bundled' };
    }
    const group = { count: 1 };
    const id = camera.id;
    groups.set(id, group);
    try {
      const result = await send(prisma, camera, message, options);
      if (!result.sent) {
        groups.delete(id);
        return result;
      }
      schedule(async () => {
        groups.delete(id);
        if (group.count < 3) return;
        try {
          const current = await prisma.camera.findUnique({ where: { id }, select: { id: true, name: true, notificationsEnabled: true } });
          if (current?.notificationsEnabled) await send(prisma, current, group.count + ' Bewegungsmeldungen in ' + windowMs / 1000 + ' Sekunden (inkl. Erstmeldung)', { includeImage: false });
        } catch { console.warn('Bewegungszusammenfassung konnte nicht gesendet werden.'); }
      }, windowMs).unref?.();
      return result;
    } catch (error) {
      groups.delete(id);
      throw error;
    }
  };
}
module.exports = { createMotionBundle };
