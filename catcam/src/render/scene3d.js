// Transparent Three.js layer: a 3D cat head on each person (state.faces, up to two), composited onto #out.
// Orientation comes from MediaPipe's facial transformation matrix. Size and screen position come
// from the (already smoothed) 2D face box so the 3D head matches the 2D one exactly.
// Each person wears the cat named in their view (faces[i].cat), so two people never share a cat.
import * as THREE from 'three';
import { createCatHead, createCatLights } from './head3d.js';
import { createOccluder } from './occluder.js';
import { videoLeft, videoTop } from '../frame.js';
import { OneEuro } from '../filters/oneEuro.js';

const FOV = 63;                       // MediaPipe canonical camera, vertical degrees
const FACE_W_CM = 14;                 // real face width the canonical model assumes
const HEAD_LIFT = 0.1;                // keep equal to head2d.js
const YAW_LIMIT = THREE.MathUtils.degToRad(75);
const SLERP_TAU_MS = 60;
const HOLD_MS = 300, FADE_MS = 200;   // after losing a face: hold the pose, then fade (same as expressions.js)
const tanHalf = Math.tan(THREE.MathUtils.degToRad(FOV) / 2);
// Render only a square around each head (not the whole 1080x1920 frame), at most MAX_RES px.
const REGION = 1.3;                   // half-side of that square, in face-box widths (ears, whiskers, roll)
const MAX_RES = 768, RES_STEP = 128;  // render size is quantized so the GL canvas is rarely resized

let active = true, ready = false;
let out, renderer, camera, scene, btn;
const heads = {};
const occluders = [];
const target = new THREE.Quaternion(), m4 = new THREE.Matrix4();
const tmpP = new THREE.Vector3(), tmpS = new THREE.Vector3(), fwd = new THREE.Vector3();
let lastNow = 0;
const poses = new Map(); // person id -> pose

export const isActive = () => active && ready;
export const getHead = (name) => heads[name];

function newPose() {
  return {
    q: new THREE.Quaternion(), haveQ: false, wasVisible: false, lostFor: 0, alpha: 0, cat: null,
    fx: new OneEuro(2, 0.02), fy: new OneEuro(2, 0.02), fd: new OneEuro(2, 0.02),
    pos: new THREE.Vector3(), scale: 1, landmarks: null, occ: null,
    region: { x: 0, y: 0, s: 0 }, // drawn square in raw (unmirrored) #out pixels
  };
}

export async function init(state) {
  out = document.getElementById('out');
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, premultipliedAlpha: true });
    renderer.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    scene.add(createCatLights());
    camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 1, 1000);
    for (let i = 0; i < 2; i++) {
      const o = createOccluder();
      o.mesh.visible = false;
      scene.add(o.mesh);
      occluders.push(o);
    }
    for (const name of ['night', 'blush']) {
      heads[name] = await createCatHead(name);
      heads[name].group.visible = false;
      scene.add(heads[name].group);
    }
    ready = true;
  } catch (e) {
    console.error('3D head unavailable, staying on the 2D head:', e);
    active = false;
    return;
  }
  const tb = document.getElementById('toolbar');
  if (tb) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '2D head';
    btn.onclick = () => { active = !active; btn.textContent = active ? '2D head' : '3D head'; };
    tb.appendChild(btn);
  }
}

export function update(state, now) {
  if (!ready) return;
  const dt = lastNow ? Math.min(now - lastNow, 100) : 16;
  lastNow = now;
  const v = state.video;
  if (!active || !v || !v.videoWidth) { poses.clear(); return; }

  const faces = state.faces?.length ? state.faces : [state.face];
  for (const id of poses.keys()) if (!faces.some((f) => f.id === id)) poses.delete(id);

  const W = out.width, H = out.height;
  const s = Math.max(W / v.videoWidth, H / v.videoHeight);
  const vwPx = v.videoWidth * s, vhPx = v.videoHeight * s;
  const aspect = v.videoWidth / v.videoHeight;
  const cropX = (videoLeft() - (W - vwPx) / 2) / vwPx;
  const cropY = (videoTop() - (H - vhPx) / 2) / vhPx;
  const t = now / 1000;

  for (const f of faces) {
    if (f.id == null) continue;
    let p = poses.get(f.id);
    if (!p) poses.set(f.id, p = newPose());
    p.cat = f.cat ?? state.cat;

    // fade: in while tracked; after loss hold HOLD_MS, then fade out
    if (f.visible) { p.lostFor = 0; p.alpha = Math.min(1, p.alpha + dt / FADE_MS); }
    else { p.lostFor += dt; if (p.lostFor > HOLD_MS) p.alpha = Math.max(0, p.alpha - dt / FADE_MS); }
    if (!f.visible) { p.wasVisible = false; continue; } // hold the last pose

    if (!p.wasVisible) { p.fx.reset(); p.fy.reset(); p.fd.reset(); }
    p.wasVisible = true;

    // orientation: slerp toward the matrix rotation, hold the last good pose past ~75 deg yaw
    if (f.matrix) {
      m4.fromArray(f.matrix);
      m4.decompose(tmpP, target, tmpS);
      fwd.set(0, 0, 1).applyQuaternion(target);
      if (Math.abs(Math.atan2(fwd.x, fwd.z)) <= YAW_LIMIT) {
        if (!p.haveQ) { p.q.copy(target); p.haveQ = true; }
        else p.q.slerp(target, 1 - Math.exp(-dt / SLERP_TAU_MS));
      }
    }
    if (!p.haveQ) continue;

    // position: face box (canvas px, mirrored) -> video-normalized -> camera space
    const { cx, cy, w, h, roll } = f.box;
    const L = HEAD_LIFT * h;
    const tx = p.fx.filter(cx + Math.sin(roll) * L, t);
    const ty = p.fy.filter(cy - Math.cos(roll) * L, t);
    const d = p.fd.filter((FACE_W_CM * vhPx) / (2 * tanHalf * w), t);
    const u = (W - tx - (W - vwPx) / 2) / vwPx;
    const vv = (ty - (H - vhPx) / 2) / vhPx;
    p.pos.set((2 * u - 1) * tanHalf * aspect * d, (1 - 2 * vv) * tanHalf * d, -d);
    p.scale = (FACE_W_CM / 2) * state.headScale;
    p.landmarks = f.landmarks;
    p.occ = { d, tanHalf, aspect, vw: v.videoWidth, vh: v.videoHeight, cropX, cropY };

    const S = Math.max(16, 2 * REGION * w * state.headScale);
    p.region.s = S; p.region.x = (W - tx) - S / 2; p.region.y = ty - S / 2;
  }
  camera.aspect = aspect;
  camera.userData.view = { vwPx, vhPx, W, H };
}

export function draw(ctx, state) {
  if (!isActive()) return;
  const view = camera.userData.view;
  if (!view) return;
  const { vwPx, vhPx, W, H } = view;
  const shown = [...poses.values()].filter((p) => p.haveQ && p.alpha > 0 && p.region.s && heads[p.cat]);
  if (!shown.length) return;
  // one render size for every head this frame (resizing the GL canvas is expensive)
  const res = Math.min(MAX_RES, Math.ceil(Math.max(...shown.map((p) => p.region.s)) / RES_STEP) * RES_STEP);
  if (renderer.domElement.width !== res) renderer.setSize(res, res, false);
  let i = 0;
  for (const p of shown) {
    // only this person's head and face-occluder in this pass
    for (const k in heads) heads[k].group.visible = k === p.cat;
    const head = heads[p.cat];
    head.group.quaternion.copy(p.q);
    head.group.position.copy(p.pos);
    head.group.scale.setScalar(p.scale);
    const occ = occluders[Math.min(i, occluders.length - 1)];
    for (const o of occluders) o.mesh.visible = o === occ && !!p.landmarks; // no landmarks (iPhone only): no face to hide behind
    if (p.landmarks) occ.update(p.landmarks, p.occ);
    i++;

    const { x, y, s } = p.region;
    camera.setViewOffset(vwPx, vhPx, (vwPx - W) / 2 + x, (vhPx - H) / 2 + y, s, s);
    renderer.render(scene, camera);

    ctx.save();
    ctx.globalAlpha *= p.alpha;
    ctx.translate(out.width, 0);
    ctx.scale(-1, 1); // the video is drawn mirrored; the render is in raw camera orientation
    ctx.drawImage(renderer.domElement, x, y, s, s);
    ctx.restore();
  }
}
