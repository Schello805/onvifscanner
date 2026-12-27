const assert = require('node:assert/strict');
const {
  detectionMotionRatio,
  relevantDetections,
  objectDetectionMessage,
} = require('./object-detection-policy');

const result = {
  width: 100,
  height: 100,
  predictions: [{ className: 'bicycle', score: 0.82, bbox: [0, 0, 100, 100] }],
};
const camera = { objectDetectionClasses: ['vehicle'] };

const sparseMotion = { width: 10, height: 10, changedPixels: new Uint8Array(100) };
sparseMotion.changedPixels.set([1, 1], 0);
assert.equal(detectionMotionRatio(result.predictions[0], result, sparseMotion), 0.02);
assert.deepEqual(relevantDetections(result, camera, [], sparseMotion), []);

const relevantMotion = { width: 10, height: 10, changedPixels: new Uint8Array(100) };
relevantMotion.changedPixels.set([1, 1, 1, 1], 0);
const detections = relevantDetections(result, camera, [], relevantMotion);
assert.equal(detections.length, 1);
assert.equal(detections[0].group, 'vehicle');
assert.equal(detections[0].motionRatio, 0.04);
assert.equal(objectDetectionMessage(detections), 'Fahrrad (82 %) erkannt (lokale KI)');

assert.deepEqual(
  relevantDetections(result, camera, [{ x: 0, y: 0, width: 1, height: 1 }], relevantMotion),
  [],
);
assert.equal(
  relevantDetections(result, { objectDetectionClasses: ['person'] }, [], relevantMotion).length,
  0,
);

const excludedVehicleClasses = {
  width: 100,
  height: 100,
  predictions: [
    { className: 'train', score: 0.91, bbox: [0, 0, 100, 100] },
    { className: 'boat', score: 0.88, bbox: [0, 0, 100, 100] },
  ],
};
assert.deepEqual(relevantDetections(excludedVehicleClasses, camera, [], relevantMotion), []);
assert.deepEqual(relevantDetections(excludedVehicleClasses, camera, [], relevantMotion, { vehicleOnly: true }), []);

const walkingPersonResult = {
  width: 100,
  height: 100,
  predictions: [{ className: 'person', score: 0.88, bbox: [50, 40, 20, 40] }],
};
// Motion was at [35, 40] (where the person walked from a moment earlier)
const walkingMotion = { width: 10, height: 10, changedPixels: new Uint8Array(100) };
walkingMotion.changedPixels[4 * 10 + 4] = 1; // x=40, y=40 (within walking padding)
const personDetections = relevantDetections(walkingPersonResult, { objectDetectionClasses: ['person'] }, [], walkingMotion);
assert.equal(personDetections.length, 1);
assert.equal(personDetections[0].className, 'person');

async function checkAlerts() {
  const { confirmMotionAlert } = require('./object-detection-policy');
  const image = Buffer.from('snapshot');
  const settings = { objectDetectionClasses: '["person","animal","vehicle"]', objectMinConfidence: 70 };
  const confirm = (predictions, evidence = relevantMotion, mask = []) => confirmMotionAlert({
    detect: async () => ({ ...result, predictions }),
  }, image, settings, mask, evidence);
  assert.equal(await confirm([]), null);
  assert.equal(await confirm(result.predictions, sparseMotion), null);
  assert.equal(await confirm(result.predictions, relevantMotion, [{x:0,y:0,width:1,height:1}]), null);
  for (const className of ['cat', 'car', 'person']) {
    const prediction = { ...result.predictions[0], className };
    assert.deepEqual((await confirm([prediction])).classes, [className]);
    assert.equal(await confirm([{ ...prediction, score: 0.6 }]), null);
  }
  assert.equal(await confirm([{ ...result.predictions[0], className: 'train' }]), null);
  assert.equal(await confirmMotionAlert({}, null, settings, [], relevantMotion), null);
}
checkAlerts().then(() => console.log('Object detection policy tests passed.'));
