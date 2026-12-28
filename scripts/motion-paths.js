const path = require('node:path');
const BUFFER_SEGMENT_SECONDS = Math.max(3, Number(process.env.MOTION_BUFFER_SEGMENT_SECONDS) || 5);

function motionBufferRoot() {
  return process.env.MOTION_BUFFER_DIR || path.join(process.cwd(), 'data', 'motion-buffer');
}

function motionBufferDirectory(cameraId) {
  return path.join(motionBufferRoot(), cameraId);
}

function motionBufferRecordPattern(cameraId) {
  return path.join(motionBufferDirectory(cameraId), '%Y-%m-%d_%H-%M-%S-%f');
}

module.exports = { BUFFER_SEGMENT_SECONDS, motionBufferRoot, motionBufferDirectory, motionBufferRecordPattern };
