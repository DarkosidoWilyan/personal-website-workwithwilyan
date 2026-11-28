// Face blendshapes -> cat expressions, plus the face-lost hold/fade.
// Drives head2d (main person) and the 3D head each person wears (state.faces[i].cat).
// Fade/hold (headAlpha, isHeld) is for the main person; scene3d fades each head itself.
import * as head2d from './render/head2d.js';
import * as scene3d from './render/scene3d.js';

const HOLD_MS = 300, FADE_MS = 200;
const GAZE_GAIN = 1.8, BLINK_GAIN = 1.3;
const EMA_TAU_MS = 40;

const zero = () => ({ bl: 0, br: 0, lx: 0, ly: 0, jaw: 0, smile: 0, pucker: 0 });
const curFor = new Map(); // person id -> smoothed expression
const sentFor = {}; // per 3D cat: the values it last received
let lastNow = 0, lostFor = 0, alpha = 0;

/** 0..1 opacity for the head: 1 while tracked, holds 0.3 s after loss, fades over 0.2 s, fades in on return. */
export const headAlpha = () => alpha;
export const isHeld = () => alpha > 0;

export function init() {}

export function update(state, now) {
  const dt = lastNow ? Math.min(now - lastNow, 100) : 16;
  lastNow = now;

  if (state.face.visible) { lostFor = 0; alpha = Math.min(1, alpha + dt / FADE_MS); }
  else { lostFor += dt; if (lostFor > HOLD_MS) alpha = Math.max(0, alpha - dt / FADE_MS); }

  const faces = state.faces?.length ? state.faces : [state.face];
  const k = 1 - Math.exp(-dt / EMA_TAU_MS);
  for (const f of faces) {
    if (f.id == null) continue;
    let cur = curFor.get(f.id);
    if (!cur) curFor.set(f.id, cur = zero());
    if (!f.visible || !f.blendshapes) continue;
    const b = {};
    for (const c of f.blendshapes) b[c.categoryName] = c.score;
    const g = (key) => b[key] ?? 0;
    // Mirrored view: the user's left eye is the cat's left (screen left). "In" = toward the nose.
    const t = {
      bl: Math.min(1, g('eyeBlinkLeft') * BLINK_GAIN),
      br: Math.min(1, g('eyeBlinkRight') * BLINK_GAIN),
      lx: ((g('eyeLookInLeft') - g('eyeLookOutLeft')) + (g('eyeLookOutRight') - g('eyeLookInRight'))) / 2 * GAZE_GAIN,
      ly: ((g('eyeLookUpLeft') + g('eyeLookUpRight')) - (g('eyeLookDownLeft') + g('eyeLookDownRight'))) / 2 * GAZE_GAIN,
      jaw: Math.min(1, g('jawOpen') * 1.5),
      smile: Math.min(1, ((g('mouthSmileLeft') + g('mouthSmileRight')) / 2) * 1.8),
      pucker: Math.min(1, Math.max(g('mouthPucker'), g('mouthFunnel')) * 1.4), // "ooh": 3D mouth goes round
    };
    for (const key in t) cur[key] += (t[key] - cur[key]) * (key === 'bl' || key === 'br' ? 1 : k);
  }
  for (const id of curFor.keys()) if (!faces.some((f) => f.id === id)) curFor.delete(id);

  const main = curFor.get(faces[0].id) ?? zero();
  head2d.setBlink(main.bl, main.br); head2d.setLook(main.lx, main.ly);
  head2d.setJaw(main.jaw); head2d.setSmile(main.smile);

  // 3D: each worn cat, only values that moved more than 0.01 (setters rebuild patches).
  if (!scene3d.isActive()) return;
  for (const f of faces) {
    const cur = f.id != null && curFor.get(f.id);
    const h = cur && scene3d.getHead(f.cat);
    if (!h) continue;
    const sent = sentFor[f.cat] ??= { bl: -1, br: -1, lx: -9, ly: -9, jaw: -1, smile: -1, pucker: -1 };
    let changed = false;
    for (const key in cur) if (Math.abs(cur[key] - sent[key]) > 0.01) { sent[key] = cur[key]; changed = true; }
    if (!changed) continue;
    if (h.setExpression) {
      h.setExpression({ lookX: sent.lx, lookY: sent.ly, blinkL: sent.bl, blinkR: sent.br, open: sent.jaw, smile: sent.smile, pucker: sent.pucker });
    } else {
      h.setBlink(sent.bl, sent.br); h.setLook(sent.lx, sent.ly); h.setJaw(sent.jaw); h.setSmile(sent.smile);
    }
  }
}
