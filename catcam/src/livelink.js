// iPhone face tracking (Live Link Face app) via tools/livelink-bridge.mjs.
// The iPhone's TrueDepth camera gives 52 expression values (same names MediaPipe uses) and head
// rotation; no head position. Two modes (toolbar):
//   "iPhone only": the cat sits centred and the iPhone drives everything. No camera tracking needed;
//                  best with the head-only backgrounds (green screen / transparent).
//   "iPhone + camera": the webcam (face.js) still finds where the head is and how big; the iPhone
//                  supplies rotation and expressions, and keeps the cat up for a few seconds when the
//                  webcam loses the face (hand in front, sharp turn).
// Runs right after face.js (modules.js) and overwrites state.faces[0] for this frame.
//
// Learning the directions (once, in "iPhone + camera"; saved for both modes):
// Live Link Face doesn't document which way its head angles count, so we compare them with the
// webcam's head rotation in three guided steps: turn left/right, nod up/down, tilt to the shoulders.
// In each step the webcam angle that moves is known; the iPhone channel that moves along with it
// (any of the three, so differently named axes are fine) and its direction are what we learn.
// The webcam's angle lags the phone by ~0.1 s (camera + model), so the phone's value from LAG_MS
// earlier is compared. Progress decays slowly instead of resetting, so pauses and fumbles don't
// throw it away.
import * as THREE from 'three';

const BRIDGE = `http://localhost:${Number(new URLSearchParams(location.search).get('bridge')) || 11112}/events`; // ?bridge=PORT for a second bridge
const STALE_MS = 400;        // no packet for this long = iPhone not tracking
const HOLD_MAX_MS = 5000;    // iPhone + camera: keep the cat at the last webcam position this long
const OFFSET_TAU_MS = 1500;  // iPhone + camera: how fast the phone-placement offset follows the webcam
const LAG_MS = 120;          // webcam result vs iPhone packet delay (compared with the delayed phone value)
const DECAY = 0.993;         // per webcam sample (~5 s memory at 30 Hz)
const NEED = 1.2;            // webcam movement (decayed sum of rad^2) needed before a step decides
const MIN_CORR = 0.45;       // how clearly the phone channel must follow the webcam
const FLAT = 1e-4;           // phone head channels moving less than this = no head rotation sent
const SWAP_LR = false;       // set true if the cat winks/smirks on the wrong side
const MODE_KEY = 'catcam.iphone', MAP_KEY = 'catcam.iphoneMap', NEUTRAL_KEY = 'catcam.iphoneNeutral';

// Live Link Face value order (Unreal's ARKit blendshape order), then head and eye rotation.
const NAMES = [
  'eyeBlinkLeft', 'eyeLookDownLeft', 'eyeLookInLeft', 'eyeLookOutLeft', 'eyeLookUpLeft', 'eyeSquintLeft', 'eyeWideLeft',
  'eyeBlinkRight', 'eyeLookDownRight', 'eyeLookInRight', 'eyeLookOutRight', 'eyeLookUpRight', 'eyeSquintRight', 'eyeWideRight',
  'jawForward', 'jawLeft', 'jawRight', 'jawOpen', 'mouthClose', 'mouthFunnel', 'mouthPucker', 'mouthLeft', 'mouthRight',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthFrownLeft', 'mouthFrownRight', 'mouthDimpleLeft', 'mouthDimpleRight',
  'mouthStretchLeft', 'mouthStretchRight', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
  'mouthPressLeft', 'mouthPressRight', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthUpperUpLeft', 'mouthUpperUpRight',
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'cheekPuff',
  'cheekSquintLeft', 'cheekSquintRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut',
];
const HEAD = 52; // phone channels 52..54 (HeadYaw, HeadPitch, HeadRoll)
const swapName = (n) => n.replace(/Left$/, '\0').replace(/Right$/, 'Left').replace('\0', 'Right');
const AXES = ['yaw', 'pitch', 'roll'];
const STEPS = {
  yaw: 'turn your head slowly left and right',
  pitch: 'nod slowly up and down',
  roll: 'tilt your head slowly toward each shoulder',
};
// Defaults until learned: same-named channel, positive. boxRoll: 2D head tilt vs webcam roll.
const DEFAULT_MAP = { yaw: { c: 0, s: 1 }, pitch: { c: 1, s: 1 }, roll: { c: 2, s: 1 }, boxRoll: -1 };

let mode = 'off', es = null, last = null, lastAt = 0, frames = 0, rate = 0, rateAt = 0, bridgeUp = false;
let out, select, recenterBtn, relearnBtn, statusEl;
let map = structuredClone(DEFAULT_MAP), learned = false;
let neutral = { yaw: 0, pitch: 0, roll: 0 };   // "iPhone only": Recenter
const offset = { yaw: 0, pitch: 0, roll: 0 };  // "iPhone + camera": learned phone placement
const history = [];                            // recent phone head values [{t, v:[3]}] for the lag
let L = null;                                  // learning state, see resetLearning()
let lastBox = null, lastId = null, lastSeenAt = 0, lastNow = 0, lastMatrixRef = null, faceSeenAt = 0;
const euler = new THREE.Euler(), quat = new THREE.Quaternion(), m4 = new THREE.Matrix4();
const tmpV = new THREE.Vector3(), tmpS = new THREE.Vector3();

const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch { /* storage blocked */ } };

/** True while iPhone data is arriving. */
export const connected = () => performance.now() - lastAt < STALE_MS;
/** False when the phone's head angles are all exactly 0 for the last second ("Stream Head Rotation" off). */
export const headStreaming = () => history.some((h) => h.v[0] !== 0 || h.v[1] !== 0 || h.v[2] !== 0);
const NO_HEAD = 'turn on "Stream Head Rotation" in Live Link Face (Settings → Live Link): the iPhone sends no head turning';
export const getMode = () => mode;
/** Learning progress, for the status label and tests. */
export const learning = () => (learned ? { done: true } : { done: false, step: L.step, progress: L.progress, hint: L.hint });

function resetLearning() {
  learned = false;
  map = structuredClone(DEFAULT_MAP);
  // per step: means and decayed sums for webcam axis y and the 3 phone channels x0..x2
  L = { step: 'yaw', progress: 0, hint: '', means: null, yy: 0, xx: [0, 0, 0], xy: [0, 0, 0], br: { m: null, xy: 0, xx: 0, yy: 0 }, found: {} };
}

export function init(state) {
  out = document.getElementById('out');
  try { mode = localStorage.getItem(MODE_KEY) || 'off'; } catch { /* default off */ }
  resetLearning();
  const saved = load(MAP_KEY, null);
  if (saved?.yaw && saved?.pitch && saved?.roll) { map = { ...DEFAULT_MAP, ...saved }; learned = true; }
  neutral = load(NEUTRAL_KEY, neutral);

  const tb = document.getElementById('toolbar');
  if (!tb) return;
  select =document.createElement('select');
  select.setAttribute('aria-label', 'Face tracking source');
  for (const [v, t] of [['off', 'Tracking: camera'], ['puppet', 'Tracking: iPhone only'], ['assist', 'Tracking: iPhone + camera']]) select.add(new Option(t, v));
  select.value = mode;
  select.onchange = () => { mode = select.value; save(MODE_KEY, mode); connect(); refresh(); };
  recenterBtn = document.createElement('button');
  recenterBtn.type = 'button';
  recenterBtn.textContent = 'Recenter';
  recenterBtn.title = 'Look straight at the screen, then press: sets the cat\'s straight-ahead pose';
  recenterBtn.onclick = recenter;
  relearnBtn = document.createElement('button');
  relearnBtn.type = 'button';
  relearnBtn.textContent = 'Relearn directions';
  relearnBtn.title = 'Forget the learned head directions and learn them again';
  relearnBtn.onclick = () => { resetLearning(); try { localStorage.removeItem(MAP_KEY); } catch { /* ignore */ } refresh(); };
  statusEl = document.createElement('span');
  statusEl.setAttribute('role', 'status');
  tb.append(select, recenterBtn, relearnBtn, statusEl);
  connect();
  refresh();
}

function connect() {
  if (mode === 'off') { es?.close(); es = null; return; }
  if (es) return;
  es = new EventSource(BRIDGE);
  es.onopen = () => { bridgeUp = true; };
  es.onerror = () => { bridgeUp = false; }; // EventSource retries by itself
  es.onmessage = (e) => {
    try {
      const d = JSON.parse(e.data);
      if (!Array.isArray(d.v) || d.v.length < HEAD + 3) return;
      last = d.v; lastAt = performance.now(); frames++;
      history.push({ t: lastAt, v: d.v.slice(HEAD, HEAD + 3) });
      while (history.length && history[0].t < lastAt - 1000) history.shift();
    } catch { /* ignore */ }
  };
}

function refresh() {
  if (!statusEl) return;
  const on = mode !== 'off';
  recenterBtn.style.display = mode === 'puppet' ? '' : 'none';
  relearnBtn.style.display = mode === 'assist' && learned ? '' : 'none';
  statusEl.style.display = on ? '' : 'none';
  if (!on) return;
  let text;
  if (!connected()) {
    text = bridgeUp ? 'iPhone: bridge running, no data yet (check the app\'s target IP)' : 'iPhone: start the bridge: node tools/livelink-bridge.mjs';
  } else {
    text = `iPhone: ${rate.toFixed(0)} fps`;
    if (!headStreaming()) text += mode === 'assist' ? ` · expressions only, head turning from the webcam · ${NO_HEAD}` : ` · ${NO_HEAD}`;
    else if (learned) text += mode === 'assist' ? ' · directions learned' : '';
    else if (mode === 'puppet') text += ' · directions not learned yet: use "iPhone + camera" once';
    else {
      const n = AXES.indexOf(L.step) + 1;
      text += ` · learning ${n}/3: ${STEPS[L.step]} (${Math.round(L.progress * 100)}%)`;
      if (L.hint) text += ` · ${L.hint}`;
    }
  }
  if (statusEl.textContent !== text) statusEl.textContent = text;
}

/** Phone head channels as they were `ago` ms before now (nearest packet). */
function phoneAt(ago) {
  const t = performance.now() - ago;
  let best = history[history.length - 1];
  for (let i = history.length - 1; i >= 0; i--) { if (history[i].t <= t) { best = history[i]; break; } }
  return best?.v ?? last.slice(HEAD, HEAD + 3);
}

// Phone channels -> head angles in the webcam's convention (yaw/pitch/roll, radians).
function toHead(v) {
  return { yaw: map.yaw.s * v[map.yaw.c], pitch: map.pitch.s * v[map.pitch.c], roll: map.roll.s * v[map.roll.c] };
}

function recenter() {
  if (!connected()) return;
  neutral = toHead(last.slice(HEAD, HEAD + 3));
  save(NEUTRAL_KEY, neutral);
}

function matrixFrom(r) {
  euler.set(r.pitch, r.yaw, r.roll, 'YXZ');
  return m4.makeRotationFromEuler(euler).toArray();
}
function eulerOfMatrix(arr) {
  m4.fromArray(arr).decompose(tmpV, quat, tmpS);
  euler.setFromQuaternion(quat, 'YXZ');
  return { yaw: euler.y, pitch: euler.x, roll: euler.z };
}

// One webcam sample (a new MediaPipe result) for the current learning step.
function learnStep(mp, boxRoll) {
  const k = L.step;
  const x = phoneAt(LAG_MS), y = mp[k];
  if (!L.means) L.means = { y, x: x.slice() };
  const m = L.means;
  m.y += (y - m.y) * 0.03;
  for (let c = 0; c < 3; c++) m.x[c] += (x[c] - m.x[c]) * 0.03;
  const dy = y - m.y;
  L.yy = L.yy * DECAY + dy * dy;
  for (let c = 0; c < 3; c++) {
    const dx = x[c] - m.x[c];
    L.xx[c] = L.xx[c] * DECAY + dx * dx;
    L.xy[c] = L.xy[c] * DECAY + dx * dy;
  }
  if (k === 'roll') { // 2D tilt direction: webcam box roll vs webcam 3D roll (no phone needed)
    const b = L.br; b.m ??= { y, r: boxRoll };
    b.m.y += (y - b.m.y) * 0.03; b.m.r += (boxRoll - b.m.r) * 0.03;
    const u = y - b.m.y, w = boxRoll - b.m.r;
    b.xy = b.xy * DECAY + u * w; b.xx = b.xx * DECAY + u * u; b.yy = b.yy * DECAY + w * w;
  }

  L.progress = Math.min(1, L.yy / NEED);
  L.hint = '';
  const phoneMoves = L.xx[0] + L.xx[1] + L.xx[2];
  if (L.yy > NEED * 0.3 && phoneMoves < FLAT * L.yy) { L.hint = 'the iPhone\'s head angles don\'t move: is the phone facing you?'; return; }
  if (L.progress < 1) return;

  // the phone channel that follows this webcam axis best (not one already used by another step)
  const used = new Set(Object.values(L.found).map((f) => f.c));
  let best = -1, bestCorr = 0;
  for (let c = 0; c < 3; c++) {
    if (used.has(c)) continue;
    const corr = L.xy[c] / Math.sqrt(L.xx[c] * L.yy || 1);
    if (Math.abs(corr) > Math.abs(bestCorr)) { bestCorr = corr; best = c; }
  }
  if (best < 0 || Math.abs(bestCorr) < MIN_CORR) { L.hint = 'keep going, a bit slower'; L.progress = 0.95; return; }
  L.found[k] = { c: best, s: bestCorr > 0 ? 1 : -1 };
  if (k === 'roll' && L.br.yy > 1e-6) map.boxRoll = L.br.xy >= 0 ? 1 : -1;

  const next = AXES[AXES.indexOf(k) + 1];
  if (next) { Object.assign(L, { step: next, progress: 0, means: null, yy: 0, xx: [0, 0, 0], xy: [0, 0, 0] }); return; }
  map = { ...L.found, boxRoll: map.boxRoll };
  learned = true;
  save(MAP_KEY, map);
}

export function update(state, now) {
  const dt = lastNow ? Math.min(now - lastNow, 100) : 16;
  lastNow = now;
  if (performance.now() - rateAt > 1000) { rate = frames * 1000 / Math.max(1, performance.now() - rateAt); frames = 0; rateAt = performance.now(); refresh(); }
  if (mode === 'off' || state.rendering || !connected() || !state.faces?.length) return;

  const f = state.faces[0];
  const ip = toHead(last.slice(HEAD, HEAD + 3));
  const blendshapes = NAMES.map((n, i) => ({ categoryName: SWAP_LR ? swapName(n) : n, score: last[i] }));

  if (mode === 'puppet') {
    const W = out.width, H = out.height, s = Math.min(W, H);
    const head = { yaw: ip.yaw - neutral.yaw, pitch: ip.pitch - neutral.pitch, roll: ip.roll - neutral.roll };
    f.id = 'iphone'; f.cat = state.cat; f.visible = true; f.landmarks = null;
    Object.assign(f.box, { cx: W / 2, cy: H * 0.54, w: s * 0.3, h: s * 0.375, roll: head.roll * map.boxRoll });
    f.matrix = matrixFrom(head);
    f.blendshapes = blendshapes;
    const second = state.faces[1];
    if (second) { second.visible = false; second.id = null; }
    return;
  }

  // assist: webcam position + iPhone rotation/expressions
  const head = headStreaming(); // without head angles from the phone, the webcam's rotation stays
  if (f.visible && f.matrix) {
    faceSeenAt = now;
    const mp = eulerOfMatrix(f.matrix);
    if (!learned && head && f.matrix !== lastMatrixRef) learnStep(mp, f.box.roll); // only on new webcam results
    lastMatrixRef = f.matrix;
    const k = 1 - Math.exp(-dt / OFFSET_TAU_MS);
    for (const a of AXES) offset[a] += (ip[a] - mp[a] - offset[a]) * k;
    lastBox = { ...f.box }; lastId = f.id; lastSeenAt = now;
  } else {
    if (!learned && now - faceSeenAt > 1000) L.hint = 'face the webcam: it needs to see you too';
    if (!(lastBox && now - lastSeenAt < HOLD_MAX_MS)) return;
    // webcam lost the face but the iPhone still sees it: hold the cat where it was
    f.visible = true; f.id = lastId; f.landmarks = null;
    Object.assign(f.box, lastBox);
  }
  if (head) f.matrix = matrixFrom({ yaw: ip.yaw - offset.yaw, pitch: ip.pitch - offset.pitch, roll: ip.roll - offset.roll });
  f.blendshapes = blendshapes;
}
