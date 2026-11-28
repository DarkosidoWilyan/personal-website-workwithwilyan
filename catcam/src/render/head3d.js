// 3D mascot cat head (T05), built from the vector art.
//
// Sources: assets/cats/night/pocatto.svg (Pocatto, black) and assets/cats/blush/coneco.svg (Coneco, pink).
// The SVG is read at load time: the head outline, ears, inner ears, eyes, pupils, nose, cheeks and
// whiskers become separate 3D pieces, so the front view matches the drawing and side/back views read
// as the same cat. Re-export the SVG from Affinity and reload to update the head; no other step needed.
// Layer order the parser expects: head outline = largest shape; each eye = a group of 3 paths
// (white, pupil, shine); whiskers = long thin shapes; pink shapes above the eyes = inner ears,
// below = cheeks; the remaining small shape = nose.
//
// Not a loop module: T06 (scene3d.js) owns the scene and drives the head with the face pose;
// T07 (expressions.js) calls the setters.
//
// Usage:
//   import { createCatHead, createCatLights } from './render/head3d.js';
//   scene.add(createCatLights());
//   const head = await createCatHead('night');   // or 'blush'
//   scene.add(head.group);
//   head.setLook(x, y); head.setBlink(l, r); head.setJaw(v); head.setSmile(v); head.setPucker(v);
//
// Mouth: the art has none, so one is drawn in the same style under the nose. It stays hidden while the
// real mouth is closed and opens with jawOpen, widens with mouthSmile, rounds with mouthPucker.
//
// Head space (head.group local coordinates):
//   origin = middle of the round head (ears excluded), 1 unit = half the head width (ears and
//   whiskers excluded), +x = viewer's right when the cat faces you, +y = up, +z = out of the face.
//   head.metrics gives eye and nose positions in these units, for fitting the head to a real face.

import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';

export const CATS = {
  night: { label: 'Pocatto', file: 'night/pocatto.svg' },
  blush: { label: 'Coneco', file: 'blush/coneco.svg' },
};
export const CAT_NAMES = Object.keys(CATS);

const FRONT_DEPTH = 0.82;   // face bulge toward the viewer
const BACK_DEPTH = 1.1;     // helmet depth behind the face plane, hides hair and ears in profile
const EAR_DEPTH = 0.08;
const EAR_Z = 0.06;         // ears sit slightly in front of the face plane
const EAR_TAPER = 4;        // ear is (1 + taper) times thicker where it leaves the head than at the tip
const EAR_LEAN = 0.14;      // how far the ear tip leans back
const EAR_SINK = 0.14;      // how far the ear base reaches into the head
const OUTLINE = 0.014;      // back-face outline thickness
const LIFT = { cheek: 0.004, mouth: 0.006, eye: 0.008, nose: 0.009, pupil: 0.016, lid: 0.024, lash: 0.03 };
const BODY_PX = 2;          // body texture pixels per SVG unit
const FEATURE_PX = 4;       // eye/nose texture pixels per SVG unit
const BACK_UV = [0.002, 0.998]; // texture corner, always head colour

const ASSET_BASE = new URL('../../assets/cats/', import.meta.url);

// ---------- small maths ----------

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return [x0, y0, x1, y1];
}
const pad = ([x0, y0, x1, y1], p) => [x0 - p, y0 - p, x1 + p, y1 + p];
const rectOf = ([x0, y0, x1, y1]) => [x0, y0, x1 - x0, y1 - y0];
const centerOf = ([x0, y0, x1, y1]) => [(x0 + x1) / 2, (y0 + y1) / 2];

// principal axis of a point cloud: endpoints, length, and how elongated it is
function axisOf(pts) {
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= pts.length; my /= pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(ang), uy = Math.sin(ang);
  let lo = Infinity, hi = -Infinity, wlo = Infinity, whi = -Infinity;
  for (const p of pts) {
    const dx = p.x - mx, dy = p.y - my, a = dx * ux + dy * uy, b = -dx * uy + dy * ux;
    lo = Math.min(lo, a); hi = Math.max(hi, a); wlo = Math.min(wlo, b); whi = Math.max(whi, b);
  }
  return { a: [mx + ux * lo, my + uy * lo], b: [mx + ux * hi, my + uy * hi], length: hi - lo, width: whi - wlo,
    elongation: (hi - lo) / Math.max(1e-6, whi - wlo) };
}

function solve(A, b) { // Gaussian elimination, small dense systems
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

// ---------- read the SVG ----------

function styleOf(node, key, fallback) {
  const s = node.getAttribute('style') || '';
  const m = s.match(new RegExp(`(?:^|;)\\s*${key}\\s*:\\s*([^;]+)`));
  return (m ? m[1] : node.getAttribute(key) || fallback).trim();
}

function hexOf(color) {
  const c = color.toLowerCase();
  if (c === 'black') return '#000000';
  if (c === 'white') return '#ffffff';
  if (/^#[0-9a-f]{3}$/.test(c)) return '#' + [...c.slice(1)].map(h => h + h).join('');
  return c;
}
const rgbOf = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const lumOf = hex => rgbOf(hex).reduce((a, b) => a + b, 0) / 3;

function parseCat(text) {
  const data = new SVGLoader().parse(text);
  const svg = data.xml.documentElement ?? data.xml;
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const items = data.paths.map(p => {
    const node = p.userData.node;
    const pts = p.subPaths.flatMap(sp => sp.getPoints(12));
    return {
      node, d: node.getAttribute('d'), pts, box: bboxOf(pts),
      fill: hexOf(styleOf(node, 'fill', '#000000')),
      stroke: styleOf(node, 'stroke', 'none'),
      strokeWidth: parseFloat(styleOf(node, 'stroke-width', '1')),
      outline: p.subPaths[0].getPoints(24),
    };
  });
  const area = b => (b[2] - b[0]) * (b[3] - b[1]);
  const head = items.reduce((a, b) => (area(b.box) > area(a.box) ? b : a));

  // eyes: groups whose children are exactly three paths (white, pupil, shine)
  const eyes = [];
  for (const g of svg.querySelectorAll('g')) {
    const kids = [...g.children];
    if (kids.length === 3 && kids.every(k => k.tagName.toLowerCase() === 'path')) {
      const [white, pupil, shine] = kids.map(k => items.find(i => i.node === k));
      eyes.push({ white, pupil, shine });
    }
  }
  if (eyes.length !== 2) throw new Error(`Expected 2 eye groups in the SVG, found ${eyes.length}`);
  eyes.sort((a, b) => a.white.box[0] - b.white.box[0]);

  const used = new Set([head, ...eyes.flatMap(e => [e.white, e.pupil, e.shine])]);
  const rest = items.filter(i => !used.has(i));
  const whiskers = rest.filter(i => axisOf(i.pts).elongation > 5);
  const others = rest.filter(i => !whiskers.includes(i));
  const eyeTop = Math.min(...eyes.map(e => e.white.box[1]));
  const eyeBottom = Math.max(...eyes.map(e => e.white.box[3]));
  const headCx = (head.box[0] + head.box[2]) / 2;
  const colored = others.filter(i => i.fill !== head.fill && lumOf(i.fill) > 60 && lumOf(i.fill) < 250);
  const innerEars = colored.filter(i => centerOf(i.box)[1] < eyeTop);
  const cheeks = colored.filter(i => centerOf(i.box)[1] >= eyeTop && Math.abs(centerOf(i.box)[0] - headCx) > 0.15 * (head.box[2] - head.box[0]));
  const noseCands = others.filter(i => !innerEars.includes(i) && !cheeks.includes(i));
  const nose = noseCands.sort((a, b) =>
    Math.hypot(centerOf(a.box)[0] - headCx, centerOf(a.box)[1] - eyeBottom) -
    Math.hypot(centerOf(b.box)[0] - headCx, centerOf(b.box)[1] - eyeBottom))[0];
  if (!nose) throw new Error('Could not find the nose in the SVG');

  return { size: [vb[2] || 1000, vb[3] || 1000], head, eyes, whiskers, innerEars, cheeks, nose };
}

// body outline without the ears, as radius per angle, plus the ears' own outlines
function measureHead(cat) {
  const P = cat.head.outline;
  const [hx0, hy0, hx1, hy1] = cat.head.box;
  const cx = (hx0 + hx1) / 2;
  const topY = Math.min(...P.filter(p => Math.abs(p.x - cx) < 0.08 * (hx1 - hx0)).map(p => p.y));
  const cy = (topY + hy1) / 2;

  // farthest crossing of the outline along each ray (angle ccw from +x, +y up)
  const N = 360, th = [], r = [];
  for (let k = 0; k < N; k++) {
    const t = 2 * Math.PI * k / N, dx = Math.cos(t), dy = -Math.sin(t);
    let best = 0;
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length];
      const ex = b.x - a.x, ey = b.y - a.y, den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) continue;
      const ax = a.x - cx, ay = a.y - cy;
      const s = (ax * dy - ay * dx) / den, u = (ax * ey - ay * ex) / den;
      if (s >= 0 && s <= 1 && u > best) best = u;
    }
    th.push(t); r.push(best);
  }
  // smooth conic fit through the round part, ignoring the ears
  let keep = r.map(() => true), fit = r.slice();
  for (let it = 0; it < 6; it++) {
    const A = Array.from({ length: 5 }, () => Array(5).fill(0)), B = Array(5).fill(0);
    for (let k = 0; k < N; k++) if (keep[k]) {
      const c = Math.cos(th[k]), s = Math.sin(th[k]), row = [c * c, s * s, c * s, c, s], y = 1 / (r[k] * r[k]);
      for (let i = 0; i < 5; i++) { B[i] += row[i] * y; for (let j = 0; j < 5; j++) A[i][j] += row[i] * row[j]; }
    }
    const co = solve(A, B);
    fit = th.map(t => { const c = Math.cos(t), s = Math.sin(t);
      return 1 / Math.sqrt(Math.max(1e-12, co[0] * c * c + co[1] * s * s + co[2] * c * s + co[3] * c + co[4] * s)); });
    keep = r.map((v, k) => v < fit[k] * 1.04);
  }
  const ear = r.map((v, k) => v > fit[k] * 1.06);
  const earD = ear.map((v, k) => v || ear[(k + 1) % N] || ear[(k + N - 1) % N]);
  const body0 = r.map((v, k) => (earD[k] ? fit[k] : v));
  const body = body0.map((_, k) => { let s = 0; for (let j = -3; j <= 3; j++) s += body0[(k + j + N) % N]; return s / 7; });
  const hw = (body[0] + body[N / 2]) / 2;
  const bodyAt = (t) => { let f = ((t / (2 * Math.PI)) % 1 + 1) % 1 * N; const i = Math.floor(f); f -= i; return body[i % N] * (1 - f) + body[(i + 1) % N] * f; };

  // ears = runs of outline points outside the round body, closed by two points sunk into the head
  const outside = P.map(p => { const t = Math.atan2(-(p.y - cy), p.x - cx); return Math.hypot(p.x - cx, p.y - cy) > bodyAt(t) * 1.01; });
  let start = outside.findIndex(v => !v);
  const runs = [];
  let cur = null;
  for (let n = 0; n < P.length; n++) {
    const i = (start + n) % P.length;
    if (outside[i]) (cur ??= []).push(P[i]);
    else if (cur) { runs.push(cur); cur = null; }
  }
  if (cur) runs.push(cur);
  const sink = (p) => { const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy), f = (d - EAR_SINK * hw) / d; return { x: cx + dx * f, y: cy + dy * f }; };
  const ears = runs
    .filter(run => run.length >= 4 && Math.max(...run.map(p => Math.hypot(p.x - cx, p.y - cy) - bodyAt(Math.atan2(-(p.y - cy), p.x - cx)))) > 0.12 * hw)
    .map(run => [sink(run[0]), ...run, sink(run[run.length - 1])])
    .sort((a, b) => a[0].x - b[0].x);

  return { center: [cx, cy], halfWidth: hw, radius: Array.from({ length: 120 }, (_, i) => body[i * 3] / hw), ears };
}

// ---------- geometry helpers ----------

function radiusAt(spec, theta) {
  const r = spec.radius, n = r.length;
  let t = (theta / (2 * Math.PI)) % 1; if (t < 0) t += 1;
  t *= n;
  const i = Math.floor(t), f = t - i;
  return r[i % n] * (1 - f) + r[(i + 1) % n] * f;
}

// z of the front of the head at head-space (x, y); 0 outside the outline
function surfaceZ(spec, x, y) {
  const rb = radiusAt(spec, Math.atan2(y, x));
  const s = Math.hypot(x, y) / rb;
  return s >= 1 ? 0 : FRONT_DEPTH * Math.sqrt(1 - s * s);
}

const toHead = (spec, px, py) => [(px - spec.center[0]) / spec.halfWidth, -(py - spec.center[1]) / spec.halfWidth];

function bodyGeometry(spec, segs = 120, rings = 64) {
  const [W, H] = spec.size, [cx, cy] = spec.center, hw = spec.halfWidth;
  const pos = [], uv = [], idx = [];
  const push = (x, y, z, front) => {
    pos.push(x, y, z);
    if (front) uv.push((cx + x * hw) / W, 1 - (cy - y * hw) / H);
    else uv.push(BACK_UV[0], BACK_UV[1]);
  };
  push(0, 0, FRONT_DEPTH, true);
  for (let j = 1; j < rings; j++) {
    const phi = Math.PI * j / rings, s = Math.sin(phi), c = Math.cos(phi);
    for (let i = 0; i < segs; i++) {
      const th = 2 * Math.PI * i / segs, rb = radiusAt(spec, th);
      const z = c >= 0 ? FRONT_DEPTH * c : BACK_DEPTH * c;
      push(rb * s * Math.cos(th), rb * s * Math.sin(th), z, c >= -1e-6);
    }
  }
  push(0, 0, -BACK_DEPTH, false);
  const back = pos.length / 3 - 1;
  const v = (j, i) => 1 + (j - 1) * segs + (i % segs);
  for (let i = 0; i < segs; i++) idx.push(0, v(1, i), v(1, i + 1));
  for (let j = 1; j < rings - 1; j++) for (let i = 0; i < segs; i++) {
    const a = v(j, i), b = v(j, i + 1), c = v(j + 1, i), d = v(j + 1, i + 1);
    idx.push(a, c, d, a, d, b);
  }
  for (let i = 0; i < segs; i++) idx.push(v(rings - 1, i), back, v(rings - 1, i + 1));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const shapeOf = (spec, pts) => new THREE.Shape(pts.map(p => new THREE.Vector2(...toHead(spec, p.x, p.y))));

// A grid that hugs the front of the head. box = SVG rect it covers, tex = SVG rect the texture spans,
// (dx, dy) = shift in head units (moves the patch over the surface, texture follows).
function makePatch(nx = 14, ny = 14) {
  const g = new THREE.BufferGeometry(), n = (nx + 1) * (ny + 1);
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  const idx = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  g.setIndex(idx);
  g.userData = { nx, ny };
  return g;
}

function setPatch(spec, g, box, tex, lift, dx = 0, dy = 0) {
  const { nx, ny } = g.userData;
  const P = g.attributes.position.array, U = g.attributes.uv.array;
  const [x0, y0, x1, y1] = box, [tx, ty, tw, th] = tex;
  let k = 0, u = 0;
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const px = x0 + (x1 - x0) * i / nx, py = y0 + (y1 - y0) * j / ny;
    const [hx, hy] = toHead(spec, px, py);
    const x = hx + dx, y = hy + dy;
    P[k++] = x; P[k++] = y; P[k++] = surfaceZ(spec, x, y) + lift;
    U[u++] = (px - tx) / tw; U[u++] = 1 - (py - ty) / th;
  }
  g.attributes.position.needsUpdate = true;
  g.attributes.uv.needsUpdate = true;
  g.computeVertexNormals();
  g.computeBoundingSphere();
}

// ---------- textures (drawn straight from the SVG path data) ----------

function canvas(w, h) {
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c;
}

// draw SVG paths into a canvas covering `box` (SVG units) at `px` pixels per unit
function draw(box, px, items, opts = {}) {
  const [x0, y0, x1, y1] = box;
  const c = canvas((x1 - x0) * px, (y1 - y0) * px), x = c.getContext('2d');
  if (opts.background) { x.fillStyle = opts.background; x.fillRect(0, 0, c.width, c.height); }
  x.setTransform(px, 0, 0, px, -x0 * px, -y0 * px);
  if (opts.blur) x.filter = `blur(${opts.blur * px}px)`;
  // faint bleed of the same colour around each shape: texture filtering at the cut-out edge then
  // blends with this colour instead of black, so no dark ring shows
  if (!opts.blur) {
    x.globalAlpha = 0.03;
    for (const it of items) {
      x.strokeStyle = opts.color ?? it.fill;
      x.lineWidth = ((opts.grow ?? 0) + 3) * 2;
      x.lineJoin = 'round';
      x.stroke(new Path2D(it.d));
    }
    x.globalAlpha = 1;
  }
  for (const it of items) {
    const path = new Path2D(it.d);
    x.fillStyle = opts.color ?? it.fill;
    x.fill(path, 'evenodd');
    const grow = opts.grow ?? 0;
    if (grow > 0 || (it.stroke !== 'none' && !opts.color)) {
      x.strokeStyle = opts.color ?? it.stroke;
      x.lineWidth = grow > 0 ? grow * 2 : it.strokeWidth;
      x.lineJoin = 'round';
      x.stroke(path);
    }
  }
  return c;
}

function texture(src) {
  const t = new THREE.CanvasTexture(src);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

let gradient = null;
function toonGradient() {
  if (!gradient) {
    gradient = new THREE.DataTexture(new Uint8Array([150, 255]), 2, 1, THREE.RedFormat);
    gradient.minFilter = gradient.magFilter = THREE.NearestFilter;
    gradient.generateMipmaps = false;
    gradient.needsUpdate = true;
  }
  return gradient;
}
const toon = (opts) => new THREE.MeshToonMaterial({ gradientMap: toonGradient(), ...opts });

function outlineMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(color) }, thickness: { value: OUTLINE } },
    vertexShader: `uniform float thickness;
      void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position + normal * thickness, 1.0); }`,
    fragmentShader: `uniform vec3 color;
      void main() { gl_FragColor = vec4(color, 1.0);
      #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
  });
}

function shade(hex, f) {
  return '#' + rgbOf(hex).map(v => Math.round(v * f).toString(16).padStart(2, '0')).join('');
}

// ---------- lights ----------

// Toon lighting tuned so surfaces facing the camera keep the drawing's exact colours.
// Add once to the scene, not to the head (lights stay fixed while the head turns).
export function createCatLights() {
  const g = new THREE.Group();
  g.name = 'cat-lights';
  g.add(new THREE.AmbientLight(0xffffff, Math.PI * 0.3));
  const key = new THREE.DirectionalLight(0xffffff, Math.PI * 0.7);
  key.position.set(-0.25, 0.25, 1);
  g.add(key);
  return g;
}

// ---------- the head ----------

export async function createCatHead(name = 'night') {
  const meta = CATS[name];
  if (!meta) throw new Error(`Unknown cat "${name}". Use one of: ${CAT_NAMES.join(', ')}`);
  const url = new URL(meta.file, ASSET_BASE).href;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  const cat = parseCat(await res.text());
  const spec = { size: cat.size, ...measureHead(cat) };

  const headColor = cat.head.fill;
  const dark = lumOf(headColor) < 128;
  const colors = {
    head: headColor,
    earInner: cat.innerEars[0]?.fill ?? null,
    whisker: cat.whiskers[0]?.fill ?? (dark ? '#ffffff' : '#000000'),
    outline: dark ? '#000000' : shade(headColor, 0.8),
    cheek: cat.cheeks[0]?.fill ?? '#ff9fb1',
  };
  const group = new THREE.Group();
  group.name = `cat-head-${name}`;
  const disposables = [];
  const keep = (...xs) => { disposables.push(...xs); return xs[0]; };

  // body: head colour with the cheeks painted on
  const [W, H] = spec.size;
  const faceTex = keep(texture(draw([0, 0, W, H], BODY_PX, cat.cheeks, { background: headColor })));
  const bodyGeo = keep(bodyGeometry(spec));
  const body = new THREE.Mesh(bodyGeo, keep(toon({ map: faceTex })));
  body.name = 'body';
  const outlineMat = keep(outlineMaterial(colors.outline));
  group.add(body, new THREE.Mesh(bodyGeo, outlineMat));

  // ears: exact outline from the SVG, thick where they leave the head, thin and leaning back at the tip
  const earMat = keep(toon({ color: headColor }));
  const innerMat = colors.earInner ? keep(toon({ color: colors.earInner, side: THREE.DoubleSide })) : null;
  const earShapers = spec.ears.map(pts => {
    const hp = pts.map(p => toHead(spec, p.x, p.y));
    const yHi = Math.max(...hp.map(p => p[1]));
    const xMid = hp.reduce((a, p) => a + p[0], 0) / hp.length;
    let yExit = 0;
    for (let k = 0; k <= 180; k++) {
      const t = Math.PI * k / 180, rr = radiusAt(spec, t);
      if (Math.abs(rr * Math.cos(t) - xMid) < 0.02) yExit = Math.max(yExit, rr * Math.sin(t));
    }
    const shape = (g, zOffset = 0) => {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const h = clamp((p.getY(i) - yExit) / (yHi - yExit), 0, 1);
        p.setZ(i, (p.getZ(i) + zOffset) * (1 + EAR_TAPER * (1 - h)) + EAR_Z - EAR_LEAN * h);
      }
      p.needsUpdate = true;
      g.computeVertexNormals();
    };
    const geo = keep(new THREE.ExtrudeGeometry(shapeOf(spec, pts), {
      depth: EAR_DEPTH, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.008, bevelSegments: 3, curveSegments: 6,
    }));
    geo.translate(0, 0, -EAR_DEPTH / 2);
    shape(geo);
    group.add(new THREE.Mesh(geo, earMat), new THREE.Mesh(geo, outlineMat));
    return { xMid, shape };
  });
  for (const inner of cat.innerEars) {
    const [ix] = toHead(spec, ...centerOf(inner.box));
    const ear = earShapers.reduce((a, b) => (Math.abs(b.xMid - ix) < Math.abs(a.xMid - ix) ? b : a), earShapers[0]);
    if (!ear) break;
    const ig = keep(new THREE.ShapeGeometry(shapeOf(spec, inner.outline), 6));
    ear.shape(ig, EAR_DEPTH / 2 + 0.024);
    group.add(new THREE.Mesh(ig, innerMat));
  }

  // whiskers: tubes along each whisker shape's centre line, sweeping slightly back
  const whiskerMat = keep(new THREE.MeshBasicMaterial({ color: colors.whisker }));
  for (const w of cat.whiskers) {
    const ax = axisOf(w.pts);
    let [p0, p1] = [ax.a, ax.b];
    const d0 = Math.hypot(p0[0] - spec.center[0], p0[1] - spec.center[1]);
    const d1 = Math.hypot(p1[0] - spec.center[0], p1[1] - spec.center[1]);
    if (d0 > d1) [p0, p1] = [p1, p0]; // p0 = end on the cheek
    const [x0, y0] = toHead(spec, ...p0), [x1, y1] = toHead(spec, ...p1);
    const z0 = surfaceZ(spec, x0, y0) + 0.02;
    const pts = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
      pts.push(new THREE.Vector3(x, y, Math.max(z0 * (1 - 0.25 * t), surfaceZ(spec, x, y) + 0.02)));
    }
    const radius = (ax.width / 2) / spec.halfWidth;
    group.add(new THREE.Mesh(keep(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, radius, 6, false)), whiskerMat));
  }

  // decals that hug the face
  const decal = (opts) => keep(toon({ transparent: true, alphaTest: 0.5, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, ...opts }));
  const patchMesh = (mat, order) => {
    const m = new THREE.Mesh(keep(makePatch()), mat);
    m.renderOrder = order;
    group.add(m);
    return m;
  };

  // cheek glow for smiling (on top of the painted cheeks)
  const cheekPatches = cat.cheeks.map(ch => {
    const box = pad(ch.box, 18);
    const mat = decal({ map: keep(texture(draw(box, FEATURE_PX, [ch], { blur: 4 }))), alphaTest: 0, opacity: 0 });
    const m = patchMesh(mat, 1);
    setPatch(spec, m.geometry, box, rectOf(box), LIFT.cheek);
    return m;
  });

  // mouth: not in the drawing, so it is drawn here in the same style. Hidden while the real mouth is
  // closed (the face stays exactly like the art), opens with the jaw, widens with a smile, rounds with a pucker.
  const nb = cat.nose.box, nw = nb[2] - nb[0], ncx = (nb[0] + nb[2]) / 2;
  const mouthBox = [ncx - 1.6 * nw, nb[3] - 0.3 * nw, ncx + 1.6 * nw, nb[3] + 2.4 * nw];
  const mouthCanvas = canvas((mouthBox[2] - mouthBox[0]) * FEATURE_PX, (mouthBox[3] - mouthBox[1]) * FEATURE_PX);
  const mouthTex = keep(texture(mouthCanvas));
  const mouth = patchMesh(decal({ map: mouthTex }), 2);
  const mouthStyle = {
    line: colors.whisker,
    inside: dark ? '#b8324a' : '#4a1520',
    tongue: '#ff8ea0',
    width: Math.max(4, ...cat.whiskers.map(w => axisOf(w.pts).width)) * 0.8,
  };

  // nose
  const noseBox = pad(cat.nose.box, 3);
  const nose = patchMesh(decal({ map: keep(texture(draw(noseBox, FEATURE_PX, [cat.nose]))) }), 2);

  // eyes: white, pupil (+shine), lid and lash line per eye
  const lashMat = keep(new THREE.MeshBasicMaterial({ color: colors.whisker, transparent: true, opacity: 0, depthWrite: false }));
  const lashW = 0.017;
  const eyes = cat.eyes.map(e => {
    const whiteBox = pad(e.white.box, 3);
    const white = patchMesh(decal({ map: keep(texture(draw(whiteBox, FEATURE_PX, [e.white]))) }), 2);
    setPatch(spec, white.geometry, whiteBox, rectOf(whiteBox), LIFT.eye);
    const pupilBox = pad(bboxOf([...e.pupil.pts, ...e.shine.pts]), 3);
    const pupil = patchMesh(decal({ map: keep(texture(draw(pupilBox, FEATURE_PX, [e.pupil, e.shine]))) }), 3);
    const lidBox = pad(e.white.box, 10);
    const lid = patchMesh(decal({ map: keep(texture(draw(lidBox, FEATURE_PX, [e.white], { color: headColor, grow: 5 }))) }), 4);
    const N = 16;
    const lashGeo = keep(new THREE.BufferGeometry());
    lashGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((N + 1) * 2 * 3), 3));
    const li = [];
    for (let k = 0; k < N; k++) { const a = 2 * k; li.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    lashGeo.setIndex(li);
    const lash = new THREE.Mesh(lashGeo, lashMat);
    lash.renderOrder = 5;
    group.add(lash);
    return { box: e.white.box, pupilBox, lidBox, white, pupil, lid, lash, N };
  });

  // metrics for T06 (fitting to a real face)
  const eyeCenters = cat.eyes.map(e => toHead(spec, ...centerOf(e.white.box)));
  const metrics = {
    eyeLeft: eyeCenters[0], eyeRight: eyeCenters[1],
    eyeDistance: Math.hypot(eyeCenters[1][0] - eyeCenters[0][0], eyeCenters[1][1] - eyeCenters[0][1]),
    nose: toHead(spec, ...centerOf(cat.nose.box)),
    top: Math.max(...spec.ears.flat().map(p => toHead(spec, p.x, p.y)[1]), radiusAt(spec, Math.PI / 2)),
    bottom: -radiusAt(spec, -Math.PI / 2),
    frontDepth: FRONT_DEPTH, backDepth: BACK_DEPTH,
  };
  // where the SVG canvas sits in head space (for lining the drawing up in the preview)
  const frame = { size: spec.size, origin: spec.center, unit: spec.halfWidth, url };

  // ---------- expressions ----------
  const st = { lookX: 0, lookY: 0, blinkL: 0, blinkR: 0, jaw: 0, smile: 0, pucker: 0 };

  let mouthKey = '';
  function drawMouth() {
    const open = st.jaw, smile = st.smile, pucker = st.pucker;
    const show = open > 0.04 || smile > 0.35;
    mouth.visible = show;
    const key = show ? [open, smile, pucker].map(v => v.toFixed(2)).join() : 'off';
    if (key === mouthKey) return;
    mouthKey = key;
    const x = mouthCanvas.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, mouthCanvas.width, mouthCanvas.height);
    if (!show) return;
    x.setTransform(FEATURE_PX, 0, 0, FEATURE_PX, -mouthBox[0] * FEATURE_PX, -mouthBox[1] * FEATURE_PX);
    x.translate(ncx, nb[3] + 0.06 * nw);                    // just under the nose
    const W = nw * 0.62 * (1 + 0.45 * smile - 0.45 * pucker); // half width
    const lift = W * 0.35 * smile * (1 - pucker);             // corners go up when smiling
    const dip = nw * 0.18;                                    // the two bumps of the "ω"
    const D = dip * 1.6 + open * nw * 1.35 * (1 + 0.25 * pucker);
    const top = (p) => {
      p.moveTo(-W, -lift);
      p.quadraticCurveTo(-W * 0.5, dip * 1.6, 0, 0);
      p.quadraticCurveTo(W * 0.5, dip * 1.6, W, -lift);
    };
    x.lineWidth = mouthStyle.width; x.lineCap = 'round'; x.lineJoin = 'round';
    x.strokeStyle = mouthStyle.line;
    if (open > 0.04) {
      const m = new Path2D();
      top(m);
      m.bezierCurveTo(W * (1 - 0.3 * pucker), D * 1.33, -W * (1 - 0.3 * pucker), D * 1.33, -W, -lift);
      m.closePath();
      x.fillStyle = mouthStyle.inside;
      x.fill(m);
      x.save();
      x.clip(m);
      x.fillStyle = mouthStyle.tongue;
      x.beginPath();
      x.ellipse(0, D * 0.95, W * 0.6, Math.max(dip, D * 0.35), 0, 0, Math.PI * 2);
      x.fill();
      x.restore();
      x.stroke(m);
    } else {
      const p = new Path2D();
      top(p);
      x.stroke(p);
    }
    // short line from the nose down to the mouth
    x.beginPath(); x.moveTo(0, -0.08 * nw); x.lineTo(0, 0); x.stroke();
    mouthTex.needsUpdate = true;
  }

  function updateEye(e, blink) {
    const [x0, y0, x1, y1] = e.box;
    const rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
    // pupils shift up to 15% of the eye size (they are big in this art)
    const dx = st.lookX * 0.15 * rx / spec.halfWidth, dy = st.lookY * 0.15 * ry / spec.halfWidth;
    setPatch(spec, e.pupil.geometry, e.pupilBox, rectOf(e.pupilBox), LIFT.pupil, dx, dy);
    // lid covers from above the eye down to yb
    const b = clamp(blink, 0, 1);
    const [, ly0, , ly1] = e.lidBox;
    const yb = ly0 + (ly1 - ly0) * b;
    e.lid.visible = b > 0.01;
    if (e.lid.visible) setPatch(spec, e.lid.geometry, [e.lidBox[0], ly0, e.lidBox[2], yb], rectOf(e.lidBox), LIFT.lid);
    // lash line along the lid edge, a soft smile curve when closed
    e.lash.visible = b > 0.2;
    if (e.lash.visible) {
      const cy = (y0 + y1) / 2, t = Math.min(1, Math.abs(yb - cy) / ry);
      const half = rx * 0.9 * Math.max(Math.sqrt(Math.max(0, 1 - t * t)), 0.8 * b);
      const P = e.lash.geometry.attributes.position.array, cxp = (x0 + x1) / 2;
      const ybl = Math.min(yb, y1) - ry * 0.12 * b;
      let k = 0;
      for (let i = 0; i <= e.N; i++) {
        const u = i / e.N * 2 - 1;
        const [hx, hy] = toHead(spec, cxp + u * half, ybl + (1 - u * u) * ry * 0.16 * b);
        const z = surfaceZ(spec, hx, hy) + LIFT.lash;
        P[k++] = hx; P[k++] = hy + lashW / 2; P[k++] = z;
        P[k++] = hx; P[k++] = hy - lashW / 2; P[k++] = z;
      }
      e.lash.geometry.attributes.position.needsUpdate = true;
      e.lash.geometry.computeBoundingSphere();
    }
  }

  // Rebuild only what changed: each patch rebuild re-projects a grid and recomputes normals.
  const done = { lookX: NaN, lookY: NaN, blinkL: NaN, blinkR: NaN, jaw: NaN };
  function apply() {
    const look = st.lookX !== done.lookX || st.lookY !== done.lookY;
    if (look || st.blinkL !== done.blinkL) updateEye(eyes[0], st.blinkL);
    if (look || st.blinkR !== done.blinkR) updateEye(eyes[1], st.blinkR);
    lashMat.opacity = clamp((Math.max(st.blinkL, st.blinkR) - 0.2) / 0.3, 0, 1);
    if (st.jaw !== done.jaw) {
      const jawDrop = -0.02 * st.jaw;
      setPatch(spec, nose.geometry, noseBox, rectOf(noseBox), LIFT.nose, 0, jawDrop);
      setPatch(spec, mouth.geometry, mouthBox, rectOf(mouthBox), LIFT.mouth, 0, jawDrop);
    }
    drawMouth();
    for (const m of cheekPatches) m.material.opacity = 0.6 * st.smile;
    for (const k in done) done[k] = st[k];
  }
  apply();

  return {
    name, label: meta.label, group, metrics, colors, frame,
    /** x, y in -1..1: where the pupils look (+x = viewer's right, +y = up) */
    setLook(x, y) { st.lookX = clamp(x, -1, 1); st.lookY = clamp(y, -1, 1); apply(); },
    /** 0 = open, 1 = closed. Left/right as seen by the viewer. */
    setBlink(l, r = l) { st.blinkL = clamp(l, 0, 1); st.blinkR = clamp(r, 0, 1); apply(); },
    /** 0..1 mouth open (blendshape jawOpen): the cat's mouth opens, nose bounces a little */
    setJaw(v) { st.jaw = clamp(v, 0, 1); apply(); },
    /** 0..1 smile (mouthSmileLeft/Right): mouth widens into a "ω", cheeks glow */
    setSmile(v) { st.smile = clamp(v, 0, 1); apply(); },
    /** 0..1 pucker / "ooh" (mouthPucker or mouthFunnel): mouth gets narrow and round */
    setPucker(v) { st.pucker = clamp(v, 0, 1); apply(); },
    /** all mouth values at once: { open, smile, pucker } */
    setMouth({ open = st.jaw, smile = st.smile, pucker = st.pucker } = {}) {
      st.jaw = clamp(open, 0, 1); st.smile = clamp(smile, 0, 1); st.pucker = clamp(pucker, 0, 1); apply();
    },
    /** everything in one call (one rebuild): { lookX, lookY, blinkL, blinkR, open, smile, pucker } */
    setExpression(e) {
      const c = (v, lo, hi, d) => (v === undefined ? d : clamp(v, lo, hi));
      st.lookX = c(e.lookX, -1, 1, st.lookX); st.lookY = c(e.lookY, -1, 1, st.lookY);
      st.blinkL = c(e.blinkL, 0, 1, st.blinkL); st.blinkR = c(e.blinkR, 0, 1, st.blinkR);
      st.jaw = c(e.open, 0, 1, st.jaw); st.smile = c(e.smile, 0, 1, st.smile); st.pucker = c(e.pucker, 0, 1, st.pucker);
      apply();
    },
    dispose() {
      group.removeFromParent();
      for (const d of disposables) d.dispose?.();
    },
  };
}
