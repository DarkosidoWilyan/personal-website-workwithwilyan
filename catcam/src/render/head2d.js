// Draws the layered 2D cat head over the tracked face. Paws are left to the hand-tracking task.
const CATS = ['night', 'blush'];
const LAYERS = ['head', 'eye-whites', 'pupils'];
const DEFAULT_HEAD_SCALE = 2.0;
const HEAD_LIFT = 0.1; // fraction of face height
const art = {};

const loadImg = (src) => new Promise((res, rej) => {
  const i = new Image();
  i.onload = () => res(i);
  i.onerror = () => rej(new Error('Failed to load ' + src));
  i.src = src;
});

// Width of the head at eye level (longest solid run), so whiskers and paws do not count.
function headWidthAtEyes(img, y) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = 1;
  const x = c.getContext('2d');
  x.drawImage(img, 0, -Math.round(y));
  const d = x.getImageData(0, 0, c.width, 1).data;
  let best = 0, run = 0;
  for (let i = 0; i < c.width; i++) {
    if (d[i * 4 + 3] > 128) { run++; best = Math.max(best, run); } else run = 0;
  }
  return best;
}

export async function init(state) {
  if (state.headScale == null || state.headScale === 1) state.headScale = DEFAULT_HEAD_SCALE;
  await Promise.all(CATS.map(async (name) => {
    const base = `assets/cats/${name}/`;
    const anchors = await (await fetch(base + 'anchors.json')).json();
    const imgs = {};
    await Promise.all(LAYERS.map(async (l) => { imgs[l] = await loadImg(`${base}${l}.png`); }));
    const eyeY = (anchors.eyeLeft[1] + anchors.eyeRight[1]) / 2;
    art[name] = { anchors, imgs, headW: headWidthAtEyes(imgs.head, eyeY) };
  }));
}

export function update() {}

// Expression setters (shared interface with head3d). 2D only shows blink and look;
// jaw and smile are accepted so callers can treat both heads the same.
const expr = { lookX: 0, lookY: 0, blinkL: 0, blinkR: 0, jaw: 0, smile: 0 };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export function setLook(x, y) { expr.lookX = clamp(x, -1, 1); expr.lookY = clamp(y, -1, 1); }
export function setBlink(l, r = l) { expr.blinkL = clamp(l, 0, 1); expr.blinkR = clamp(r, 0, 1); }
export function setJaw(v) { expr.jaw = clamp(v, 0, 1); }
export function setSmile(v) { expr.smile = clamp(v, 0, 1); }

// Draw one eye (white + pupil) squashed by `blink` around its centre; pupil shifted by the look.
function drawEye(ctx, a, side, blink) {
  const [fx] = a.anchors.faceCenter;
  const [ex, ey] = side === 0 ? a.anchors.eyeLeft : a.anchors.eyeRight;
  const r = (a.anchors.eyeRight[0] - a.anchors.eyeLeft[0]) * 0.39;
  const sy = 1 - 0.92 * blink;
  ctx.save();
  ctx.beginPath();
  if (side === 0) ctx.rect(-1e5, -1e5, 1e5 + fx, 2e5); else ctx.rect(fx, -1e5, 1e5, 2e5);
  ctx.clip();
  ctx.translate(ex, ey);
  ctx.scale(1, sy);
  ctx.translate(-ex, -ey);
  ctx.drawImage(a.imgs['eye-whites'], 0, 0);
  ctx.translate(expr.lookX * 0.22 * r, -expr.lookY * 0.22 * r);
  ctx.drawImage(a.imgs.pupils, 0, 0);
  ctx.restore();
}

export function draw(ctx, state) {
  const a = art[state.cat];
  if (!a || !state.face.visible) return;
  const { cx, cy, w, roll } = state.face.box;
  const s = (w * state.headScale) / a.headW;
  const [ax, ay] = a.anchors.faceCenter;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(roll);
  ctx.translate(0, -HEAD_LIFT * state.face.box.h); // cover forehead and hair
  ctx.scale(s, s);
  ctx.translate(-ax, -ay);
  ctx.imageSmoothingQuality = 'medium'; // 'high' on these 1720px layers drops the app to ~10 FPS in Chrome
  ctx.drawImage(a.imgs.head, 0, 0);
  drawEye(ctx, a, 0, expr.blinkL);
  drawEye(ctx, a, 1, expr.blinkR);
  ctx.restore();
}
