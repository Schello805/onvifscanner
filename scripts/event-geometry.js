function normalizedDetectionBox(detection) {
  if (!detection || typeof detection !== 'object') return null;
  let box = detection.normalizedBbox;
  if (!box && detection.coordinateSpace === 'normalized') box = detection.bbox;
  if (!box && Number.isFinite(detection.sourceWidth) && detection.sourceWidth > 0 && Number.isFinite(detection.sourceHeight) && detection.sourceHeight > 0 && Array.isArray(detection.bbox) && detection.bbox.every(value => typeof value === 'number' && Number.isFinite(value))) {
    box = detection.bbox.map((value, index) => value / (index % 2 ? detection.sourceHeight : detection.sourceWidth));
  }
  if (!Array.isArray(box) || box.length !== 4 || !box.every(value => typeof value === 'number' && Number.isFinite(value)) || box[2] <= 0 || box[3] <= 0) return null;
  const left = Math.max(0, Math.min(1, box[0]));
  const top = Math.max(0, Math.min(1, box[1]));
  const right = Math.max(0, Math.min(1, box[0] + box[2]));
  const bottom = Math.max(0, Math.min(1, box[1] + box[3]));
  return right > left && bottom > top ? [left, top, right - left, bottom - top] : null;
}

function motionDetectionGeometry(box, width, height) {
  const detection = { className: 'Bewegung', bbox: box, sourceWidth: width, sourceHeight: height };
  const normalizedBbox = normalizedDetectionBox(detection);
  return normalizedBbox ? { ...detection, normalizedBbox } : null;
}
module.exports = { normalizedDetectionBox, motionDetectionGeometry };
