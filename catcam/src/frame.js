// Social frame presets: output size, face-centred crop, optional @handle, toolbar controls.
// Order in modules.js matters: after face.js (this module moves face.box into crop space)
// and before head2d.js (the cat is drawn in crop space). record.js captures #out, so the
// recording always has the selected size.
const PRESETS = {
  '9:16': { w: 1080, h: 1920, safeBottom: 420 }, // Reels / TikTok / Shorts; top 220 px and bottom 420 px are app UI
  '1:1': { w: 1080, h: 1080, safeBottom: 0 },
  '16:9': { w: 1920, h: 1080, safeBottom: 0 },
};
const DEFAULT = '16:9';

let out, state_, select, handleInput;
let layoutKey = '';
let lastBoxCx = NaN; // box.cx value we last wrote; a different value means face.js wrote a fresh one
let lastBoxCy = NaN; // box.cy value we last wrote
let rawCx = 0;       // face centre in cover space (before our crop shift)
let rawCy = 0;
let drawL = 0;       // left edge of the drawn video in #out pixels
let drawT = 0;       // top edge of the drawn video in #out pixels
let showVideo = true; // false in background.js head-only modes

const preset = (state) => PRESETS[state.frame] || PRESETS[DEFAULT];

/** main.js skips its own centred video draw: this module draws the video (at the crop offset). */
export const drawsVideo = true;
/** background.js turns the camera picture off for its head-only modes (the crop still applies). */
export const setShowVideo = (b) => { showVideo = b; };

// Same cover-fit maths as main.js drawVideo and face.js, at output size.
function cover(p, v) {
  const s = Math.max(p.w / v.videoWidth, p.h / v.videoHeight);
  const w = v.videoWidth * s, h = v.videoHeight * s;
  return { w, h, x0: (p.w - w) / 2, y0: (p.h - h) / 2 };
}

// Fit the output canvas inside the window (CSS only; #out keeps its pixel size).
function layoutPreview(p) {
  // The menu panel on the left (index.html, --side) is not part of the picture area.
  const side = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--side')) || 0;
  const key = `${innerWidth}x${innerHeight}:${p.w}x${p.h}:${side}`;
  if (key === layoutKey) return;
  layoutKey = key;
  const aw = innerWidth - side;
  const s = Math.min(aw / p.w, innerHeight / p.h);
  const w = Math.round(p.w * s), h = Math.round(p.h * s);
  Object.assign(out.style, {
    left: `${Math.round(side + (aw - w) / 2)}px`, top: `${Math.round((innerHeight - h) / 2)}px`,
    right: 'auto', bottom: 'auto', width: `${w}px`, height: `${h}px`,
  });
}

export function init(state) {
  state_ = state;
  out = document.getElementById('out');
  const tb = document.getElementById('toolbar');
  if (!tb) return;

  select = document.createElement('select');
  select.setAttribute('aria-label', 'Frame size');
  for (const k of Object.keys(PRESETS)) {
    select.add(new Option(`${k} (${PRESETS[k].w}×${PRESETS[k].h})`, k));
  }
  select.value = PRESETS[state.frame] ? state.frame : DEFAULT;
  state.frame = select.value;
  select.onchange = () => { state.frame = select.value; };

  handleInput = document.createElement('input');
  handleInput.type = 'text';
  handleInput.placeholder = '@handle';
  handleInput.maxLength = 30;
  handleInput.setAttribute('aria-label', 'Handle text');

  tb.append(select, handleInput);
}

export function update(state) {
  const p = preset(state);

  // main.js resizes #out to the window on resize; keep it at the output size.
  if (out.width !== p.w || out.height !== p.h) { out.width = p.w; out.height = p.h; }
  layoutPreview(p);
  if (select) select.disabled = state.recording; // size is locked while recording

  const v = state.video;
  if (!v || v.readyState < 2) return;
  const g = cover(p, v);

  // Crop: slide the mirrored video so the face centre (or the middle of two faces) sits at the
  // middle of the frame. face.js rewrites every visible box each frame, so box.cx/box.cy are unshifted here.
  drawL = g.x0;
  drawT = g.y0;
  const box = state.face.box;
  const second = state.faces?.[1];
  if (state.face.visible) {
    if (box.cx !== lastBoxCx) rawCx = box.cx;
    if (box.cy !== lastBoxCy) rawCy = box.cy;
    const centreX = second?.visible ? (rawCx + second.box.cx) / 2 : rawCx;
    const centreY = second?.visible ? (rawCy + second.box.cy) / 2 : rawCy;
    drawL = Math.min(0, Math.max(p.w - g.w, p.w / 2 - centreX + g.x0));
    drawT = Math.min(0, Math.max(p.h - g.h, p.h / 2 - centreY + g.y0));
    box.cx = rawCx + (drawL - g.x0); // move the cat into the same space as the video
    box.cy = rawCy + (drawT - g.y0);
    lastBoxCx = box.cx;
    lastBoxCy = box.cy;
  } else if (second?.visible) {
    drawL = Math.min(0, Math.max(p.w - g.w, p.w / 2 - second.box.cx + g.x0));
    drawT = Math.min(0, Math.max(p.h - g.h, p.h / 2 - second.box.cy + g.y0));
  }
  if (second?.visible) {
    second.box.cx += drawL - g.x0;
    second.box.cy += drawT - g.y0;
  }
}

/** Left/top edge of the drawn (mirrored) video in #out pixels, after the crop. Valid after update(). */
export const videoLeft = () => drawL;
export const videoTop = () => drawT;

// Maps a MediaPipe landmark (normalized, unmirrored video coords) to #out pixels, after the crop.
export function toOutput(state, lm) {
  const v = state.video;
  if (!v || !v.videoWidth) return null;
  const g = cover(preset(state), v);
  return { x: drawL + g.w * (1 - lm.x), y: drawT + g.h * lm.y };
}

export function draw(ctx, state) {
  const p = preset(state);
  const v = state.video;

  // The video at the face-centred offset (main.js does not draw it: drawsVideo).
  if (showVideo && v && v.readyState >= 2) {
    const g = cover(p, v);
    ctx.save();
    ctx.translate(drawL + g.w, 0);
    ctx.scale(-1, 1); // mirror
    ctx.drawImage(v, 0, drawT, g.w, g.h);
    ctx.restore();
  }
}

// The @handle text. Its own pass (modules.js, after background) so a replaced background can't cover it.
export function drawHandle(ctx, state) {
  const p = preset(state);
  const handle = handleInput?.value.trim().replace(/^@+/, '');
  if (handle) {
    const y = p.h - (p.safeBottom ? p.safeBottom + 40 : 60); // inside the safe zone
    const size = Math.round(p.w * 0.05);
    ctx.save();
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.round(size / 4);
    ctx.strokeStyle = 'rgba(0,0,0,.55)';
    ctx.fillStyle = '#fff';
    ctx.strokeText(`@${handle}`, p.w / 2, y, p.w * 0.9);
    ctx.fillText(`@${handle}`, p.w / 2, y, p.w * 0.9);
    ctx.restore();
  }
}
