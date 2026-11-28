// Main-thread side of the tracking worker (worker.js). face.js and hands.js share it:
// pump() sends the newest camera frame (one in flight at a time), takeFace()/takeHands()
// return a result once, when a new one has arrived. If the worker cannot start, start()
// resolves to null and face.js / hands.js run the models on the main thread as before.
const INIT_TIMEOUT_MS = 45000;

let worker = null, info = null, startP = null;
let inFlight = false, lastVideoTime = -1;
let face = null, faceNew = false, hands = null, handsNew = false, mask = null, wantSeg = false;
export let lastMs = 0; // worker time for the last frame (face + hands)

export function start() {
  if (startP) return startP;
  startP = new Promise((resolve) => {
    if (typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined') { resolve(null); return; }
    try { worker = new Worker(new URL('./worker.js', import.meta.url)); }
    catch (e) { console.warn('Tracking worker unavailable, using the main thread', e); resolve(null); return; }
    const timer = setTimeout(() => { console.warn('Tracking worker timed out, using the main thread'); stop(); resolve(null); }, INIT_TIMEOUT_MS);
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') { clearTimeout(timer); info = m; resolve(m); }
      else if (m.type === 'error') { clearTimeout(timer); console.warn('Tracking worker failed, using the main thread:', m.message); stop(); resolve(null); }
      else if (m.type === 'result') {
        inFlight = false;
        lastMs = m.ms;
        if (m.error) console.warn('Tracking worker frame error:', m.error);
        if (m.face) { face = m.face; faceNew = true; }
        if (m.hands) { hands = m.hands; handsNew = true; }
        if (m.mask) mask = m.mask;
      }
    };
    worker.onerror = (e) => { clearTimeout(timer); console.warn('Tracking worker error, using the main thread', e.message); stop(); resolve(null); };
    worker.postMessage({ type: 'init' });
  });
  return startP;
}

function stop() { worker?.terminate(); worker = null; info = null; }

export const active = () => !!info;

/** Send the current video frame if it is new and the worker is idle. Cheap to call every rAF. */
export function pump(video, now) {
  if (!info || inFlight || !video || video.readyState < 2 || video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  inFlight = true;
  createImageBitmap(video).then((bitmap) => {
    if (!worker) { bitmap.close(); return; }
    worker.postMessage({ type: 'frame', bitmap, ts: now, hands: !!info.hands, seg: wantSeg && !!info.seg }, [bitmap]);
  }).catch(() => { inFlight = false; });
}

/** New face result since the last call, or null. {faces: [{landmarks, matrix, blendshapes}]} (0-2 faces) */
export function takeFace() { if (!faceNew) return null; faceNew = false; return face; }
/** New hands result since the last call, or null. [{landmarks, handedness, gesture, score}] */
export function takeHands() { if (!handsNew) return null; handsNew = false; return hands; }

/** Background segmentation in the worker (background.js). */
export const hasSeg = () => !!info?.seg;
/** Ask for person masks with the next frames (only while a background is being replaced). */
export function setWantSeg(b) { wantSeg = b; if (!b) mask = null; }
/** New mask since the last call, or null. {w, h, data: Uint8ClampedArray RGBA, person in alpha} */
export function takeMask() { const m = mask; mask = null; return m; }
