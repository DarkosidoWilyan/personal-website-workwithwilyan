import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { OneEuro, MIN_CUTOFF, BETA } from '../filters/oneEuro.js';
import * as tracker from './tracker.js';

// Up to two people. Each person keeps an id and a cat while they stay in view:
//   state.faces = [main person, second person]  (fixed objects, refilled every frame)
//   state.face  === state.faces[0]               (everything that only knows one face uses this)
// Each view: { id, cat, visible, landmarks, matrix, blendshapes, box }.
// The main person always wears state.cat, the second the other cat. If the main person
// leaves and the second stays, the second becomes main and keeps their cat (state.cat follows).
// Coordinates: landmarks are MediaPipe's normalized video coords (unmirrored).
// box is in #out canvas pixels, mirrored and cover-fitted like the drawn video (frame.js
// then shifts box.cx/box.cy into its crop; we rewrite box every frame so that shift is always fresh).
const VERSION = '0.10.14';
const WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
export const MAX_FACES = 2;
const FORGET_MS = 700;   // a lost person is kept this long (hold + fade) before their slot frees up
const MATCH_DIST = 1.2;  // match a detection to a person if the centres are within this many face widths
const TAKEOVER_MS = 300; // main person lost this long while someone else is visible -> they become main
const KEYS = ['cx', 'cy', 'w', 'h', 'roll'];
const other = (cat) => (cat === 'night' ? 'blush' : 'night');

let landmarker, out, lastVideoTime = -1, nextId = 1, lastCat = null;
let people = []; // [{ id, cat, f:{filters}, raw:{box}, visible, lostAt, landmarks, matrix, blendshapes }]
let injected; // offline.js: detections for the next update(), instead of the camera

/** offline.js: use these detections ([{landmarks, matrix, blendshapes}]) on the next update(). */
export function inject(faces) { injected = faces; }
/** Forget everyone (offline.js, before and after rendering a video). */
export function reset() { people = []; injected = undefined; }

export async function init(state) {
  out = document.getElementById('out');
  state.faces = [state.face, emptyView()];
  if (await tracker.start()) return; // models run in the tracking worker
  const fileset = await FilesetResolver.forVisionTasks(WASM);
  const make = (delegate) => FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL, delegate },
    runningMode: 'VIDEO',
    numFaces: MAX_FACES,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
  try { landmarker = await make('GPU'); }
  catch (e) { console.warn('GPU delegate failed, using CPU', e); landmarker = await make('CPU'); }
}

function emptyView() {
  return { id: null, cat: null, visible: false, landmarks: null, matrix: null, blendshapes: null, box: { cx: 0, cy: 0, w: 0, h: 0, roll: 0 } };
}

// Face box in #out pixels (before the crop) from one face's landmarks.
function boxOf(lm, v) {
  const W = out.width, H = out.height;
  const s = Math.max(W / v.videoWidth, H / v.videoHeight);
  const ox = (W - v.videoWidth * s) / 2, oy = (H - v.videoHeight * s) / 2;
  const P = (i) => ({ x: W - (lm[i].x * v.videoWidth * s + ox), y: lm[i].y * v.videoHeight * s + oy });
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const eyeA = mid(P(33), P(133)), eyeB = mid(P(362), P(263));
  const [eL, eR] = eyeA.x < eyeB.x ? [eyeA, eyeB] : [eyeB, eyeA];
  return {
    // Centre of the face outline (stable when turning), not eyes+nose which slides toward the turn.
    cx: (P(234).x + P(454).x + P(10).x + P(152).x) / 4,
    cy: (P(234).y + P(454).y + P(10).y + P(152).y) / 4,
    // Cheek-to-cheek width shrinks when yawing; forehead-to-chin height does not, so use the larger.
    w: Math.max(Math.hypot(P(234).x - P(454).x, P(234).y - P(454).y), 0.78 * Math.hypot(P(10).x - P(152).x, P(10).y - P(152).y)),
    h: Math.hypot(P(10).x - P(152).x, P(10).y - P(152).y),
    roll: Math.atan2(eR.y - eL.y, eR.x - eL.x),
  };
}

function newPerson(cat) {
  const f = {};
  for (const k of KEYS) f[k] = new OneEuro(MIN_CUTOFF, BETA);
  return { id: nextId++, cat, f, raw: { cx: 0, cy: 0, w: 0, h: 0, roll: 0 }, visible: false, wasVisible: false, lostAt: 0, landmarks: null, matrix: null, blendshapes: null };
}

// New detections -> people: nearest match first, leftovers become new people (while a slot is free).
function assign(dets, state, now) {
  const free = new Set(dets.map((_, i) => i));
  const pairs = [];
  for (const p of people) for (const i of free) {
    const b = dets[i].box, d = Math.hypot(b.cx - p.raw.cx, b.cy - p.raw.cy) / Math.max(1, p.raw.w);
    if (d < MATCH_DIST) pairs.push([d, p, i]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const matched = new Set();
  for (const [, p, i] of pairs) {
    if (matched.has(p) || !free.has(i)) continue;
    matched.add(p); free.delete(i);
    update1(p, dets[i], now);
  }
  for (const p of people) if (!matched.has(p) && p.visible) { p.visible = false; p.wasVisible = false; p.lostAt = now; }
  for (const i of free) {
    if (people.length >= MAX_FACES) break;
    const main = people[0];
    const p = newPerson(main ? other(main.cat) : state.cat);
    people.push(p);
    update1(p, dets[i], now);
  }
}

function update1(p, det, now) {
  if (!p.wasVisible) for (const k of KEYS) p.f[k].reset();
  p.wasVisible = true;
  p.visible = true;
  const t = now / 1000;
  for (const k of KEYS) p.raw[k] = p.f[k].filter(det.box[k], t);
  p.landmarks = det.landmarks; p.matrix = det.matrix; p.blendshapes = det.blendshapes;
}

function detect(v, now) {
  if (injected !== undefined) { const r = injected; injected = undefined; return r; }
  if (tracker.active()) {
    tracker.pump(v, now); // hands.js reads the same frame's result
    const r = tracker.takeFace();
    return r ? r.faces : null;
  }
  if (!landmarker || v.currentTime === lastVideoTime) return null;
  lastVideoTime = v.currentTime;
  const r = landmarker.detectForVideo(v, now);
  return (r.faceLandmarks || []).map((landmarks, i) => ({
    landmarks,
    matrix: r.facialTransformationMatrixes?.[i]?.data ?? null,
    blendshapes: r.faceBlendshapes?.[i]?.categories ?? null,
  }));
}

export function update(state, now) {
  const v = state.video;
  if (!v || v.readyState < 2 || !state.faces) return;

  const found = detect(v, now);
  if (found) assign(found.filter((d) => d.landmarks).map((d) => ({ ...d, box: boxOf(d.landmarks, v) })), state, now);

  // Forget people lost for a while; if the main person is gone, the next one takes over.
  people = people.filter((p) => p.visible || now - p.lostAt < FORGET_MS);
  if (people.length > 1 && !people[0].visible && now - people[0].lostAt > TAKEOVER_MS) {
    const i = people.findIndex((p) => p.visible);
    if (i > 0) people.unshift(people.splice(i, 1)[0]);
  }

  // Cats: Switch cat (button / Thumb_Up) changes state.cat -> everyone swaps. Otherwise the main
  // person's cat is state.cat (after a takeover the new main person keeps theirs).
  const main = people[0];
  if (main) {
    if (lastCat !== null && state.cat !== lastCat) for (const p of people) p.cat = other(p.cat);
    else state.cat = main.cat;
  }
  lastCat = state.cat;

  for (let i = 0; i < state.faces.length; i++) {
    const view = state.faces[i], p = people[i];
    if (!p) { view.visible = false; view.id = null; continue; }
    // While lost, keep the box frame.js already shifted (the head holds its last pose there).
    if (p.visible || view.id !== p.id) Object.assign(view.box, p.raw);
    view.id = p.id; view.cat = p.cat; view.visible = p.visible;
    view.landmarks = p.landmarks; view.matrix = p.matrix; view.blendshapes = p.blendshapes;
  }
}
