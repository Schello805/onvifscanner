const assert = require('node:assert/strict');
const { createMotionBundle } = require('./motion-bundle');
async function main() {
  const sent = [];
  const timers = [];
  const camera = { id: 'one', notificationsEnabled: true };
  const db = { camera: { findUnique: async () => camera } };
  const notify = createMotionBundle(async (_, target, message) => {
    sent.push([target.id, message]);
    return { sent: true };
  }, callback => timers.push(callback));
  for (let index = 0; index < 5; index++) await notify(db, camera, 'motion');
  await notify(db, { ...camera, id: 'two' }, 'motion');
  assert.equal(sent.length, 2);
  await timers.shift()();
  assert.match(sent[2][1], /^5 Bewegungsmeldungen/);
  await timers.shift()();
  assert.equal(sent.length, 3);
  for (let index = 0; index < 3; index++) await notify(db, camera, 'motion');
  camera.notificationsEnabled = false;
  await timers.shift()();
  assert.equal(sent.length, 4);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
