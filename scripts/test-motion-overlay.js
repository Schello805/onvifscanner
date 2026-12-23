const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { build, buildSync } = require('esbuild');
const { motionDetectionGeometry, normalizedDetectionBox } = require('./event-geometry');

const source = buildSync({ entryPoints: ['src/components/playback/motionOverlay.ts'], bundle: true, write: false, platform: 'node', format: 'cjs' });
const loaded = new Module(path.resolve('motion-overlay-test.cjs'), module);
loaded._compile(source.outputFiles[0].text, path.resolve('motion-overlay-test.cjs'));
const { overlayEvents, activeOverlayEvents, containedVideoRect } = loaded.exports;
assert.deepEqual(motionDetectionGeometry([25, 10, 50, 20], 100, 40).normalizedBbox, [0.25, 0.25, 0.5, 0.5]);
assert.equal(normalizedDetectionBox({ bbox: [25, 10, 50, 20] }), null);
assert.equal(normalizedDetectionBox({ bbox: ['25', 0, 10, 10], sourceWidth: 100, sourceHeight: 40 }), null);
assert.equal(normalizedDetectionBox({ normalizedBbox: [0, NaN, 1, 1] }), null);
assert.equal(normalizedDetectionBox({ normalizedBbox: [0, 0, 0, 1] }), null);
assert.deepEqual(normalizedDetectionBox({ coordinateSpace: 'normalized', bbox: [-0.1, 0.2, 0.5, 0.3] }), [0, 0.2, 0.4, 0.3]);
const clip = { id: 'clip', cameraId: 'camera', timestamp: '2026-12-24T23:59:55.125Z', timeStr: '00:59:55', dateStr: '2026-12-25' };
const event = { id: 'event', cameraId: 'camera', timestamp: '2026-12-25T00:00:05.325Z', timeStr: '01:00:05', objectDetections: [motionDetectionGeometry([25, 10, 50, 20], 100, 40)] };
const legacy = { ...event, id: 'legacy', objectDetections: [{ bbox: [25, 10, 50, 20] }] };
const timeline = overlayEvents(clip, [event, legacy, { ...event, id: 'wrong', cameraId: 'other' }, { ...event, clipId: 'other' }, { ...event, timestamp: 'invalid' }, { ...event, timestamp: clip.timestamp.replace('55.125', '54.125') }], 60);
assert.equal(timeline.length, 2);
assert.equal(timeline[0].offset, 10.2);
assert.equal(timeline[0].boxes.length, 1);
assert.equal(timeline[1].boxes.length, 0);
assert.equal(activeOverlayEvents(timeline, 10.199).length, 0);
assert.equal(activeOverlayEvents(timeline, 10.2).length, 2);
assert.equal(activeOverlayEvents(timeline, 13.2).length, 0);
assert.equal(overlayEvents(clip, [event], 10.2).length, 0);
assert.equal(activeOverlayEvents(timeline, NaN).length, 0);
assert.deepEqual(containedVideoRect(800, 600, 320, 180), { left: 0, top: 75, width: 800, height: 450 });
assert.deepEqual(containedVideoRect(800, 450, 180, 320), { left: 273.4375, top: 0, width: 253.125, height: 450 });
assert.equal(containedVideoRect(0, 500, 320, 180), null);
console.log('Motion overlay passed: persisted geometry, legacy fallback, validation, exact event timing, midnight, camera/clip isolation and letterbox geometry.');

async function testMarkerApi() {
  const previous = global.markerTestDb;
  let queries = 0;
  let fail = false;
  global.markerTestDb = { alarmLog: { findMany: async query => {
    queries++;
    if (fail) throw new Error('test database unavailable');
    assert.equal(query.where.cameraId, 'camera');
    assert.equal(query.take, 5000);
    assert.equal(query.where.timestamp.gte.toISOString(), '2026-12-24T23:59:55.125Z');
    return [{ id: 'event', cameraId: 'camera', timestamp: new Date(event.timestamp), message: 'Bewegung', objectDetections: JSON.stringify(event.objectDetections) }];
  } } };
  try {
    const compiled = await build({ entryPoints: ['src/app/api/nvr/event-markers/route.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', plugins: [{ name: 'database-fixture', setup(builder) {
      builder.onResolve({ filter: /^@\/lib\/db$/ }, () => ({ path: 'db', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const prisma=globalThis.markerTestDb;', loader: 'js' }));
    } }] });
    const route = new Module(path.resolve('marker-route-test.cjs'), module);
    route._compile(compiled.outputFiles[0].text, path.resolve('marker-route-test.cjs'));
    const params = new URLSearchParams({ cameraId: 'camera', from: clip.timestamp, to: '2026-12-25T00:00:55.125Z' });
    const response = await route.exports.GET(new Request(`http://localhost/api/nvr/event-markers?${params}`));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await response.json()).events[0].objectDetections[0].normalizedBbox, [0.25, 0.25, 0.5, 0.5]);
    assert.equal((await route.exports.GET(new Request('http://localhost/api/nvr/event-markers?cameraId=camera'))).status, 400);
    assert.equal(queries, 1);
    fail = true;
    assert.equal((await route.exports.GET(new Request(`http://localhost/api/nvr/event-markers?${params}`))).status, 503);
    console.log('Clip marker API passed: bounded indexed time-range lookup, metadata preservation, validation and database failure.');
  } finally { if (previous === undefined) delete global.markerTestDb; else global.markerTestDb = previous; }
}
testMarkerApi().catch(error => { console.error(error); process.exitCode = 1; });
