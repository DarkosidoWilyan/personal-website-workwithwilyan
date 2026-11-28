// Cat paws: follow the palm when a hand is visible, otherwise rest beside the head.
const CATS = ['night', 'blush'];
const SIDES = ['left', 'right']; // user's hand; in the mirrored view the left hand is on screen left
const PAW_PALM_RATIO = 1.7;  // paw height relative to palm width
const EASE_MS = 150;         // time to settle between rest and hand positions
const HAND_GRACE_MS = 120;   // keep a hand through short detection dropouts
const HEAD_LIFT = 0.1;       // keep equal to head2d.js

const art = {};
const cur = { left: null, right: null };
const lastHand = { left: null, right: null };
let out, lastNow = 0;

const loadImg = (src) => new Promise((res, rej) => {
  const i = new Image();
  i.onload = () => res(i);
  i.onerror = () => rej(new Error('Failed to load ' + src));
  i.src = src;
});

function alphaBox(img) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  let y0 = c.height, y1 = 0;
  for (let y = 0; y < c.height; y++) for (let xx = 0; xx < c.width; xx += 2) {
    if (d[(y * c.width + xx) * 4 + 3] > 128) { if (y < y0) y0 = y; if (y > y1) y1 = y; break; }
  }
  return { h: y1 - y0 + 1 };
}

// Same head-width measure as head2d.js so rest paws match the drawn head size.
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

export async function init() {
  out = document.getElementById('out');
  await Promise.all(CATS.map(async (name) => {
    const base = `assets/cats/${name}/`;
    const anchors = await (await fetch(base + 'anchors.json')).json();
    const [head, left, right] = await Promise.all(['head', 'paw-left', 'paw-right'].map((l) => loadImg(`${base}${l}.png`)));
    const eyeY = (anchors.eyeLeft[1] + anchors.eyeRight[1]) / 2;
    art[name] = {
      anchors,
      headW: headWidthAtEyes(head, eyeY),
      paws: { left: { img: left, h: alphaBox(left).h, anchor: anchors.pawLeft },
              right: { img: right, h: alphaBox(right).h, anchor: anchors.pawRight } },
    };
  }));
}

// landmarks (normalized video, unmirrored) -> canvas pixels as drawn (cover-fit, mirrored)
function toCanvas(v, lm) {
  const W = out.width, H = out.height;
  const s = Math.max(W / v.videoWidth, H / v.videoHeight);
  const ox = (W - v.videoWidth * s) / 2, oy = (H - v.videoHeight * s) / 2;
  return (i) => ({ x: W - (lm[i].x * v.videoWidth * s + ox), y: lm[i].y * v.videoHeight * s + oy });
}

export function update(state, now) {
  const a = art[state.cat];
  if (!a || !out) return;
  const dt = lastNow ? now - lastNow : 16;
  lastNow = now;
  const k = 1 - Math.exp(-dt / (EASE_MS / 3));

  for (const side of SIDES) {
    const hand = state.hands.find((h) => h.side === side);
    if (hand) lastHand[side] = { hand, t: now };
    const held = lastHand[side] && now - lastHand[side].t < HAND_GRACE_MS ? lastHand[side].hand : null;
    const paw = a.paws[side];

    let target = null;
    if (held && state.video) {
      const P = toCanvas(state.video, held.landmarks);
      const palm = [0, 5, 9, 13, 17].map(P);
      const cx = palm.reduce((s, p) => s + p.x, 0) / palm.length;
      const cy = palm.reduce((s, p) => s + p.y, 0) / palm.length;
      const width = Math.hypot(P(5).x - P(17).x, P(5).y - P(17).y);
      const w = P(0), m = P(9);
      target = { x: cx, y: cy, s: (width * PAW_PALM_RATIO) / paw.h, a: Math.atan2(m.x - w.x, -(m.y - w.y)) };
    } else if (state.face.visible) {
      const { cx, cy, w, h, roll } = state.face.box;
      const s = (w * state.headScale) / a.headW;
      const [fx, fy] = a.anchors.faceCenter;
      const dx = (paw.anchor[0] - fx) * s, dy = (paw.anchor[1] - fy) * s - HEAD_LIFT * h;
      const c = Math.cos(roll), sn = Math.sin(roll);
      target = { x: cx + dx * c - dy * sn, y: cy + dx * sn + dy * c, s, a: roll };
    }
    if (!target) { cur[side] = null; continue; }

    const c = cur[side];
    if (!c) { cur[side] = { ...target }; continue; }
    let da = target.a - c.a;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    c.x += (target.x - c.x) * k;
    c.y += (target.y - c.y) * k;
    c.s += (target.s - c.s) * k;
    c.a += da * k;
  }
}

export function draw(ctx, state) {
  const a = art[state.cat];
  if (!a) return;
  for (const side of SIDES) {
    const c = cur[side];
    if (!c) continue;
    const paw = a.paws[side];
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.a);
    ctx.scale(c.s, c.s);
    ctx.imageSmoothingQuality = 'medium'; // 'high' on 1720px layers is very slow in Chrome
    ctx.drawImage(paw.img, -paw.anchor[0], -paw.anchor[1]);
    ctx.restore();
  }
}
