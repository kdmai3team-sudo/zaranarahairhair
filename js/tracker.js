/* MediaPipe Tasks Vision wrapper:
   - Face landmarks → head crown anchor (cx, cy, width, angle)
   - Hand landmarks → per-hand position + gesture (pinch / point / open)
*/

import {
  FilesetResolver,
  FaceLandmarker,
  HandLandmarker,
} from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';

const TASKS_WASM =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const FACE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const HAND_MODEL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export class VisionTracker {
  constructor(video) {
    this.video = video;
    this.face = null;        // {cx, cy, width, angle, landmarks}  (normalized 0..1, mirrored)
    this.hands = [];         // [{handedness, landmarks, gesture, indexTip, pinchPoint, wrist}]
    this.ready = false;
    this._lastVideoTime = -1;
  }

  async init() {
    const vision = await FilesetResolver.forVisionTasks(TASKS_WASM);
    [this.faceLm, this.handLm] = await Promise.all([
      FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFacialTransformationMatrixes: false,
      }),
      HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 2,
      }),
    ]);
    this.ready = true;
  }

  /** Run detection if a new video frame is available. Call every animation frame. */
  detect(timestamp) {
    if (!this.ready) return;
    const v = this.video;
    if (v.readyState < 2) return;
    if (v.currentTime === this._lastVideoTime) return;
    this._lastVideoTime = v.currentTime;

    const faceRes = this.faceLm.detectForVideo(v, timestamp);
    const handRes = this.handLm.detectForVideo(v, timestamp);

    if (faceRes.faceLandmarks && faceRes.faceLandmarks.length > 0) {
      this.face = mirrorFace(faceRes.faceLandmarks[0]);
    } else {
      this.face = null;
    }

    if (handRes.landmarks && handRes.landmarks.length > 0) {
      this.hands = handRes.landmarks.map((lms, i) => {
        const handedness = handRes.handedness?.[i]?.[0]?.categoryName || 'Unknown';
        const mirroredLms = lms.map(lm => ({ x: 1 - lm.x, y: lm.y, z: lm.z }));
        // After horizontal mirror, swap left/right semantically too
        const flipped = handedness === 'Left' ? 'Right' : (handedness === 'Right' ? 'Left' : handedness);
        return {
          handedness: flipped,
          landmarks: mirroredLms,
          gesture: detectGesture(mirroredLms),
          indexTip: { x: mirroredLms[8].x, y: mirroredLms[8].y },
          thumbTip: { x: mirroredLms[4].x, y: mirroredLms[4].y },
          wrist:    { x: mirroredLms[0].x, y: mirroredLms[0].y },
          pinchPoint: {
            x: (mirroredLms[4].x + mirroredLms[8].x) * 0.5,
            y: (mirroredLms[4].y + mirroredLms[8].y) * 0.5,
          },
        };
      });
    } else {
      this.hands = [];
    }
  }
}

/* Compute a stable head pose from face landmarks. Coordinates are mirrored
   (1 - x) so they align with the mirrored video. */
function mirrorFace(lm) {
  const flip = lm.map(p => ({ x: 1 - p.x, y: p.y, z: p.z }));
  const right = flip[234], left = flip[454], fore = flip[10], chin = flip[152];
  return {
    cx: (right.x + left.x) * 0.5,
    cy: (fore.y + chin.y) * 0.5,
    width: Math.hypot(left.x - right.x, left.y - right.y),
    height: Math.hypot(chin.x - fore.x, chin.y - fore.y),
    angle: Math.atan2(left.y - right.y, left.x - right.x),
    landmarks: flip,
  };
}

/* Rotation-invariant gesture heuristic. Returns:
     pinch:        thumb + index tips together
     pinchStrength 0..1, 1 = touching
     point:        index extended, others curled
     open:         all four fingers extended
*/
function detectGesture(lm) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const wrist = lm[0];
  const palm = dist(lm[0], lm[9]) || 1e-6;  // wrist → middle MCP, robust palm size

  // Pinch via thumb-tip / index-tip distance scaled by palm size
  const pd = dist(lm[4], lm[8]);
  const pinchStrength = Math.max(0, Math.min(1, 1 - pd / (palm * 0.6)));
  const pinch = pd < palm * 0.32;

  // Finger extended: tip is farther from wrist than the middle (PIP) joint
  const ext = (tip, pip) =>
    dist(wrist, lm[tip]) > dist(wrist, lm[pip]) * 1.18;
  const idxExt   = ext(8, 6);
  const midExt   = ext(12, 10);
  const ringExt  = ext(16, 14);
  const pinkyExt = ext(20, 18);

  const point = idxExt && !midExt && !ringExt && !pinkyExt;
  const open = idxExt && midExt && ringExt && pinkyExt;

  return { pinch, pinchStrength, point, open };
}
