// Hands-only controls. A gesture fires after it is held 500 ms at score >= 0.7; it then locks
// for 1 s, and re-arms only after the hand changes gesture (so a held Victory records once).
// Head size: toolbar slider, or a deliberate two-hand pinch held 0.3 s (relative: moving the
// pinches apart/together grows/shrinks from the current size). Saved to localStorage.
// Registered after hands.js (reads state.hands) and before paws (see modules.js for the paw/head gates).
import * as record from './record.js';
import { toOutput } from './frame.js';

const HOLD_MS = 500, LOCK_MS = 1000, MIN_SCORE = 0.7;
const PINCH_RATIO = 0.22;   // thumb tip to index tip, as a fraction of hand size (wrist to middle knuckle)
const INDEX_OUT = 0.9;      // index tip must be this far from the wrist (hand sizes): rules out fists
const PINCH_ARM_MS = 300;   // both hands must pinch this long before the size starts to follow
const PINCH_MIN_GAP = 0.08; // pinch points closer than this (video widths) = one hand seen twice
const SCALE_MIN = 1.0, SCALE_MAX = 2.6;
const LABEL_MS = 1200;
const KEY = 'catcam.headScale';

let pawsOn = true, headOn = true;
let cand = null, candSince = 0, fired = false, lockUntil = 0, progress = 0, pick = null;
let pinching = false, pinchSince = 0, pinchStart = null; // pinchStart: {d, scale}
let slider = null, sliderOut = null;
let label = '', labelUntil = 0;
let ovDirty = true;
let ov, octx, out;

export const pawsFollow = () => pawsOn;
export const headVisible = () => headOn;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const ACTIONS = {
  Thumb_Up: (state) => {
    state.cat = state.cat === 'night' ? 'blush' : 'night';
    return `Cat: ${state.cat}`;
  },
  Victory: (state) => {
    record.toggle();
    return state.recording ? 'Recording stopped' : 'Recording starts';
  },
  Open_Palm: () => { pawsOn = !pawsOn; return `Paws ${pawsOn ? 'follow hands' : 'at rest'}`; },
  Closed_Fist: () => { headOn = !headOn; return `Head ${headOn ? 'shown' : 'hidden'}`; },
};

function show(text, now) { label = text; labelUntil = now + LABEL_MS; }

function loadScale(state) {
  try {
    const v = parseFloat(localStorage.getItem(KEY));
    if (v >= SCALE_MIN && v <= SCALE_MAX) state.headScale = v;
  } catch { /* storage blocked: keep the default */ }
}

function saveScale(state) {
  try { localStorage.setItem(KEY, String(state.headScale)); } catch { /* storage blocked */ }
}

export function init(state) {
  out = document.getElementById('out');
  ov = document.createElement('canvas');
  ov.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1';
  document.body.appendChild(ov);
  octx = ov.getContext('2d');
  loadScale(state); // runs after head2d.init, so the saved size wins over its default
  buildSlider(state);
}

function buildSlider(state) {
  const tb = document.getElementById('toolbar');
  if (!tb) return;
  const wrap = document.createElement('label');
  wrap.className = 'ctl'; // styled in index.html
  wrap.append('Head size');
  slider = document.createElement('input');
  slider.type = 'range';
  slider.min = String(SCALE_MIN); slider.max = String(SCALE_MAX); slider.step = '0.05';
  sliderOut = document.createElement('output');
  slider.oninput = () => {
    state.headScale = +slider.value;
    pinching = false; pinchStart = null; // the slider wins over a pinch in progress
    syncSlider(state);
  };
  slider.onchange = () => saveScale(state);
  wrap.append(slider, sliderOut);
  tb.appendChild(wrap);
  syncSlider(state);
}

function syncSlider(state) {
  if (!slider) return;
  if (document.activeElement !== slider) slider.value = String(state.headScale);
  sliderOut.textContent = `${state.headScale.toFixed(2)}×`;
}

// A real pinch: thumb and index tips touch, index finger reaching out (a fist also brings them close).
function isPinch(h) {
  const L = h.landmarks, size = dist(L[0], L[9]);
  if (!size || h.gesture === 'Closed_Fist') return false;
  return dist(L[4], L[8]) < PINCH_RATIO * size && dist(L[0], L[8]) > INDEX_OUT * size;
}

function updatePinch(state, now) {
  const pinchers = state.hands.filter(isPinch);
  let d = 0;
  if (pinchers.length >= 2 && state.video?.videoWidth) {
    const mid = (h) => ({ x: (h.landmarks[4].x + h.landmarks[8].x) / 2, y: (h.landmarks[4].y + h.landmarks[8].y) / 2 });
    const pa = mid(pinchers[0]), pb = mid(pinchers[1]);
    // Distance in video pixels, divided by video width, so it does not depend on resolution.
    d = Math.hypot((pa.x - pb.x) * state.video.videoWidth, (pa.y - pb.y) * state.video.videoHeight) / state.video.videoWidth;
  }
  if (d < PINCH_MIN_GAP) {
    if (pinching) saveScale(state);
    pinching = false; pinchSince = 0; pinchStart = null;
    return;
  }
  if (!pinchSince) pinchSince = now;
  if (now - pinchSince < PINCH_ARM_MS) return;
  if (!pinchStart) pinchStart = { d, scale: state.headScale }; // relative from here: no jump when it starts
  state.headScale = clamp(pinchStart.scale * d / pinchStart.d, SCALE_MIN, SCALE_MAX);
  pinching = true;
  syncSlider(state);
}

function drawOverlay(state, now) {
  const dpr = window.devicePixelRatio || 1;
  if (ov.width !== Math.round(innerWidth * dpr)) {
    ov.width = Math.round(innerWidth * dpr);
    ov.height = Math.round(innerHeight * dpr);
  }
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Clearing an empty full-screen canvas still makes the browser recomposite it: skip when idle.
  const busy = (progress > 0 && pick) || now < labelUntil;
  if (!busy && !ovDirty) return;
  octx.clearRect(0, 0, innerWidth, innerHeight);
  ovDirty = busy;

  if (progress > 0 && pick) {
    const p = toOutput(state, pick.landmarks[9]);
    if (p) {
      const r = out.getBoundingClientRect();
      const x = r.left + p.x * r.width / out.width, y = r.top + p.y * r.height / out.height;
      octx.lineWidth = 6; octx.lineCap = 'round';
      octx.strokeStyle = 'rgba(254,249,244,.35)';
      octx.beginPath(); octx.arc(x, y, 34, 0, Math.PI * 2); octx.stroke();
      octx.strokeStyle = '#e37958';
      octx.beginPath(); octx.arc(x, y, 34, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2); octx.stroke();
    }
  }
  if (now < labelUntil) { // toast, bottom centre (the toolbar owns the top)
    const fade = Math.min(1, (labelUntil - now) / 250);
    octx.save();
    octx.globalAlpha = fade;
    octx.font = "500 16px 'Instrument Sans', system-ui, sans-serif";
    octx.textAlign = 'center';
    const w = octx.measureText(label).width + 36, h = 40, y = innerHeight - 92;
    octx.shadowColor = 'rgba(27,22,18,.35)'; octx.shadowBlur = 18; octx.shadowOffsetY = 6;
    octx.fillStyle = 'rgba(255,253,251,.94)';
    octx.beginPath(); octx.roundRect(innerWidth / 2 - w / 2, y, w, h, h / 2); octx.fill();
    octx.shadowColor = 'transparent';
    octx.fillStyle = '#1b1612';
    octx.fillText(label, innerWidth / 2, y + 25);
    octx.restore();
  }
}

export function update(state, now) {
  // Gesture: the candidate is the first confident hand showing a known gesture.
  pick = state.hands.find((h) => h.score >= MIN_SCORE && ACTIONS[h.gesture]) ?? null;
  const g = pick ? pick.gesture : null;
  if (g !== cand) { cand = g; candSince = now; fired = false; }

  progress = g && !fired ? clamp((now - candSince) / HOLD_MS, 0, 1) : 0;
  if (g && !fired && progress >= 1 && now >= lockUntil) {
    fired = true;
    lockUntil = now + LOCK_MS;
    show(ACTIONS[g](state), now);
  }

  updatePinch(state, now);
  if (pinching) show(`Head size ${state.headScale.toFixed(2)}×`, now);

  drawOverlay(state, now);
}
