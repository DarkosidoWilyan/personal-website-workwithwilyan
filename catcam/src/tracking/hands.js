import { GestureRecognizer, FilesetResolver } from '@mediapipe/tasks-vision';
import * as tracker from './tracker.js';

// state.hands = [{ side: 'left'|'right', landmarks, gesture, score }]
// side is the user's real hand. landmarks are MediaPipe normalized video coords (unmirrored).
const VERSION = '0.10.14';
const WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';
const LOW_FPS = 45; // below this, detect on every other camera frame (paws ease over 150 ms, gestures hold 0.5 s)

let recognizer, lastVideoTime = -1, lastNow = 0, fps = 60, skip = false;

let viaWorker = false;

export async function init() {
  const w = await tracker.start(); // shared with face.js
  if (w?.hands) { viaWorker = true; return; }
  try {
    const fileset = await FilesetResolver.forVisionTasks(WASM);
    const make = (delegate) => GestureRecognizer.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
    });
    try { recognizer = await make('GPU'); }
    catch (e) { console.warn('Hands: GPU delegate failed, using CPU', e); recognizer = await make('CPU'); }
  } catch (e) {
    console.error('Hand tracking unavailable:', e); // keep the rest of the app running
  }
}

export function update(state, now) {
  if (lastNow) { const dt = now - lastNow; if (dt > 0) fps = fps * 0.9 + (1000 / dt) * 0.1; }
  lastNow = now;
  const v = state.video;
  let raw;
  if (viaWorker && tracker.active()) {
    tracker.pump(v, now);
    raw = tracker.takeHands();
    if (!raw) return;
  } else {
    if (!recognizer || !v || v.readyState < 2 || v.currentTime === lastVideoTime) return;
    lastVideoTime = v.currentTime;
    if (fps < LOW_FPS) { skip = !skip; if (skip) return; }
    const r = recognizer.recognizeForVideo(v, now);
    raw = (r.landmarks || []).map((landmarks, i) => ({
      landmarks,
      handedness: r.handedness?.[i]?.[0]?.categoryName ?? null,
      gesture: r.gestures?.[i]?.[0]?.categoryName ?? 'None',
      score: r.gestures?.[i]?.[0]?.score ?? 0,
    }));
  }
  const hands = raw.map((h) => ({
    // The model assumes a mirrored image; our input is not, so its label is the opposite hand.
    side: h.handedness === 'Left' ? 'right' : 'left',
    landmarks: h.landmarks,
    gesture: h.gesture,
    score: h.score,
  }));
  // Two hands with the same label: the one further right in the raw image is the user's left.
  if (hands.length === 2 && hands[0].side === hands[1].side) {
    const [a, b] = hands[0].landmarks[0].x > hands[1].landmarks[0].x ? [hands[0], hands[1]] : [hands[1], hands[0]];
    a.side = 'left'; b.side = 'right';
  }
  state.hands = hands;
}
