// Background swap (real / blur / solid / image) with edge cleanup around the cat head.
// Head-only modes (green screen / transparent) drop the camera picture entirely: no video draw,
// no segmentation, no cleanup blur, so they are also the cheapest modes.
//
// Segmentation runs in the tracking worker (tracking/worker.js) when it can; otherwise on the
// main thread here, which costs ~10 ms a frame.
//
// The video crop comes from frame.js (videoLeft()); draw() runs after frame.update.
// modules.js still splits this module: update() (segmentation) early, draw() after frame.draw.
import { ImageSegmenter, FilesetResolver } from '@mediapipe/tasks-vision';
import { videoLeft, videoTop, setShowVideo } from './frame.js';
import * as tracker from './tracking/tracker.js';

const VERSION = '0.10.14';
const WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';
const MASK_W = 256;           // mask is downsampled to this width (soft edges come from upscaling)
const BAND = 0.55;            // cleanup ellipse radius as a fraction of the cat head width
const BLUR_DIV = 12;          // blur = draw video at 1/12 size and scale back up (cheap)

let segmenter, viaWorker = false, out, state_;
let mode = 'real', solidColor = '#2b2b3a', bgImage = null;
let maskCanvas, mctx, haveMask = false, invert = false, frameCount = 0, lastSeg = -1;
let tmp, tctx, small, sctx;
let drawL = 0, drawT = 0;
let injectedMask = null; // offline.js: mask for this exact frame

/** offline.js: person mask for the next update() ({w, h, data} as the worker sends it). */
export function injectMask(m) { injectedMask = m; }
/** True when the selected background needs a person mask. */
export const replacing = () => mode !== 'real' && !headOnly();

const GREEN = '#00b140';      // standard chroma-key green
const CHECKER = 'repeating-conic-gradient(#9a9a9a 0 25%, #c8c8c8 0 50%) 0 0 / 32px 32px'; // preview only (CSS, not recorded)

/** Only the cat is shown: no camera picture. */
export const headOnly = () => mode === 'green' || mode === 'clear';
/** Background is transparent (record.js then records WebM, which keeps the alpha channel). */
export const transparent = () => mode === 'clear';

const mk = (w = 1, h = 1) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

export async function init(state) {
  state_ = state;
  out = document.getElementById('out');
  maskCanvas = mk(MASK_W, Math.round(MASK_W * 9 / 16)); mctx = maskCanvas.getContext('2d');
  tmp = mk(); tctx = tmp.getContext('2d');
  small = mk(); sctx = small.getContext('2d');
  buildToolbar();
  if ((await tracker.start())?.seg) { viaWorker = true; return; }
  try {
    const fileset = await FilesetResolver.forVisionTasks(WASM);
    const make = (delegate) => ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
    });
    try { segmenter = await make('GPU'); }
    catch (e) { console.warn('Segmenter: GPU failed, using CPU', e); segmenter = await make('CPU'); }
  } catch (e) {
    console.error('Background segmentation unavailable:', e);
  }
}

function buildToolbar() {
  const tb = document.getElementById('toolbar');
  if (!tb) return;
  const sel = document.createElement('select');
  sel.setAttribute('aria-label', 'Background');
  for (const [v, t] of [['real', 'Background: real'], ['blur', 'Background: blur'], ['solid', 'Background: colour'], ['image', 'Background: image'],
    ['green', 'Head only: green screen'], ['clear', 'Head only: transparent']]) {
    sel.add(new Option(t, v));
  }
  const color = document.createElement('input');
  color.type = 'color'; color.value = solidColor; color.style.display = 'none'; // styled in index.html
  color.setAttribute('aria-label', 'Background colour');
  color.oninput = () => { solidColor = color.value; };
  const file = document.createElement('input');
  file.type = 'file'; file.accept = 'image/*'; file.style.display = 'none';
  file.onchange = () => {
    const f = file.files[0];
    if (!f) return;
    const img = new Image();
    img.onload = () => { bgImage = img; };
    img.src = URL.createObjectURL(f);
  };
  sel.onchange = () => {
    mode = sel.value;
    color.style.display = mode === 'solid' ? '' : 'none';
    setShowVideo(!headOnly());
    out.style.background = transparent() ? CHECKER : '';
    if (mode === 'image') file.click();
  };
  tb.append(sel, color, file);
}

// Same maths as frame.js: where the video's left edge sits in #out.
function cover(v) {
  const W = out.width, H = out.height;
  const s = Math.max(W / v.videoWidth, H / v.videoHeight);
  const w = v.videoWidth * s, h = v.videoHeight * s;
  return { w, h, x0: (W - w) / 2, y0: (H - h) / 2 };
}

export function update(state, now) {
  const v = state.video;
  if (!v || v.readyState < 2 || !out) return;
  const want = replacing();
  const putMask = (m) => {
    if (maskCanvas.width !== m.w || maskCanvas.height !== m.h) { maskCanvas.width = m.w; maskCanvas.height = m.h; }
    mctx.putImageData(new ImageData(m.data, m.w, m.h), 0, 0);
    haveMask = true;
  };
  if (injectedMask) { putMask(injectedMask); injectedMask = null; return; }
  if (state.rendering) return; // offline.js supplies masks
  if (viaWorker) { // the worker segments every other frame while asked to
    tracker.setWantSeg(want);
    const m = want && tracker.takeMask();
    if (m) putMask(m);
    return;
  }
  // Segment every other frame, only when a background is actually being replaced.
  if (!segmenter || !want || v.currentTime === lastSeg) return;
  if ((frameCount++ & 1) === 1) return;
  lastSeg = v.currentTime;
  const r = segmenter.segmentForVideo(v, now);
  const masks = r.confidenceMasks;
  if (masks?.length) {
    const m = masks.length > 1 ? masks[1] : masks[0];
    const data = m.getAsFloat32Array(), w = m.width, h = m.height;
    // The model's polarity is not documented consistently: check the value at the nose.
    const lm = state.face.landmarks?.[1];
    if (state.face.visible && lm) {
      const val = data[Math.min(h - 1, Math.max(0, Math.round(lm.y * h))) * w + Math.min(w - 1, Math.max(0, Math.round(lm.x * w)))];
      invert = masks.length === 1 ? val < 0.5 : false;
    }
    const mw = maskCanvas.width, mh = Math.round(mw * h / w);
    if (maskCanvas.height !== mh) maskCanvas.height = mh;
    const img = mctx.createImageData(mw, mh), px = img.data;
    for (let y = 0; y < mh; y++) {
      const row = Math.min(h - 1, Math.floor(y * h / mh)) * w;
      for (let x = 0; x < mw; x++) {
        let c = data[row + Math.min(w - 1, Math.floor(x * w / mw))];
        if (invert) c = 1 - c;
        const t = Math.min(1, Math.max(0, (c - 0.35) / 0.3));
        px[(y * mw + x) * 4 + 3] = Math.round(t * t * (3 - 2 * t) * 255);
      }
    }
    mctx.putImageData(img, 0, 0);
    haveMask = true;
  }
  r.close?.();
}

function drawVideo(c, v, g) {
  c.save();
  c.translate(drawL + g.w, 0);
  c.scale(-1, 1);
  c.drawImage(v, 0, drawT, g.w, g.h);
  c.restore();
}

function drawBlurred(c, v, g) {
  const sw = Math.max(2, Math.round(out.width / BLUR_DIV)), sh = Math.max(2, Math.round(out.height / BLUR_DIV));
  if (small.width !== sw || small.height !== sh) { small.width = sw; small.height = sh; }
  sctx.save();
  sctx.scale(sw / out.width, sh / out.height);
  drawVideo(sctx, v, g);
  sctx.restore();
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
  c.drawImage(small, 0, 0, out.width, out.height);
}

// The cat head regions (same centre/lift as head2d.js), one circle per visible person, as a path on c.
function bandPath(c, state) {
  c.beginPath();
  for (const f of (state.faces?.length ? state.faces : [state.face])) {
    if (!f.visible) continue;
    const { cx, cy, w, h, roll } = f.box;
    const r = BAND * w * state.headScale;
    const x = cx + Math.sin(roll) * 0.1 * h, y = cy - Math.cos(roll) * 0.1 * h;
    c.moveTo(x + r, y);
    c.arc(x, y, r, 0, Math.PI * 2);
  }
}

export function draw(ctx, state) {
  if (!out) return;
  if (headOnly()) { // frame.js skipped the video; just lay down the plain background
    if (transparent()) ctx.clearRect(0, 0, out.width, out.height);
    else { ctx.fillStyle = GREEN; ctx.fillRect(0, 0, out.width, out.height); }
    return;
  }
  const v = state.video;
  if (!v || v.readyState < 2) return;
  drawL = videoLeft(); // frame.js has cropped this frame already (draw runs after frame.update)
  drawT = videoTop();
  const W = out.width, H = out.height, g = cover(v);
  const cleanup = (state.faces?.length ? state.faces : [state.face]).some((f) => f.visible);

  if (mode === 'real' || !haveMask || !(segmenter || viaWorker)) {
    if (cleanup) { // hide hair and ear tips poking out: blurred video inside the head band
      ctx.save();
      bandPath(ctx, state);
      ctx.clip();
      drawBlurred(ctx, v, g);
      ctx.restore();
    }
    return;
  }

  // 1. background
  if (mode === 'blur') drawBlurred(ctx, v, g);
  else if (mode === 'solid') { ctx.fillStyle = solidColor; ctx.fillRect(0, 0, W, H); }
  else if (mode === 'image' && bgImage) {
    const s = Math.max(W / bgImage.width, H / bgImage.height);
    ctx.drawImage(bgImage, (W - bgImage.width * s) / 2, (H - bgImage.height * s) / 2, bgImage.width * s, bgImage.height * s);
  } else { ctx.fillStyle = '#2b2b3a'; ctx.fillRect(0, 0, W, H); } // image mode before an image is chosen

  // 2. person cut-out, minus the head band (the cat covers that area)
  if (tmp.width !== W || tmp.height !== H) { tmp.width = W; tmp.height = H; }
  tctx.globalCompositeOperation = 'source-over';
  tctx.clearRect(0, 0, W, H);
  drawVideo(tctx, v, g);
  tctx.globalCompositeOperation = 'destination-in';
  tctx.save();
  tctx.translate(drawL + g.w, 0);
  tctx.scale(-1, 1);
  tctx.imageSmoothingEnabled = true; tctx.imageSmoothingQuality = 'high';
  tctx.drawImage(maskCanvas, 0, drawT, g.w, g.h);
  tctx.restore();
  if (cleanup) {
    tctx.globalCompositeOperation = 'destination-out';
    bandPath(tctx, state);
    tctx.fill();
  }
  tctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(tmp, 0, 0);
}
