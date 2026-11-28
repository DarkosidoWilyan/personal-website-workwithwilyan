// Register a module by adding ONE import line and listing it below.
// Draw order = list order. Each module exports init(state), update(state, now), optionally draw(ctx, state).
import * as face from './tracking/face.js';
import * as frame from './frame.js';
import * as head2d from './render/head2d.js';
import * as scene3d from './render/scene3d.js';
import * as expressions from './expressions.js';
import * as background from './background.js';
import * as hands from './tracking/hands.js';
import * as gestures from './gestures.js';
import * as paws from './render/paws.js';
import * as record from './record.js';
import * as offline from './offline.js';
import * as livelink from './livelink.js';
import './obs-output.js';

// Head wrappers: 2D is hidden while 3D is on (toolbar toggle); both hold the last pose
// when the face is lost and fade out/in (see expressions.js). Closed_Fist hides both (gestures.js).
// fade=false: the module fades each head itself (scene3d, one head per person).
const headDraw = (m, show, fade = true) => ({
  ...m,
  draw(ctx, state) {
    if (!fade) { if (show() && gestures.headVisible()) m.draw(ctx, state); return; }
    const a = expressions.headAlpha();
    if (!show() || !gestures.headVisible() || a <= 0) return;
    const was = state.face.visible;
    state.face.visible = was || expressions.isHeld(); // draw the last known pose
    ctx.save();
    ctx.globalAlpha *= a;
    m.draw(ctx, state);
    ctx.restore();
    state.face.visible = was;
  },
});

// Open_Palm toggles paws following the hands: off means they rest beside the head.
// The "Paws" toolbar button hides them completely (hand tracking keeps running for gestures).
const PAWS_KEY = 'catcam.pawsShown';
let pawsShown = true;
try { pawsShown = localStorage.getItem(PAWS_KEY) !== 'off'; } catch { /* storage blocked: default on */ }
const pawsGated = {
  ...paws,
  async init(state) {
    await paws.init(state);
    const tb = document.getElementById('toolbar');
    if (!tb) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btn-paws';
    const label = () => { btn.textContent = `Paws: ${pawsShown ? 'on' : 'off'}`; btn.setAttribute('aria-pressed', String(pawsShown)); };
    btn.onclick = () => {
      pawsShown = !pawsShown;
      label();
      try { localStorage.setItem(PAWS_KEY, pawsShown ? 'on' : 'off'); } catch { /* storage blocked */ }
    };
    label();
    tb.appendChild(btn);
  },
  update(state, now) { paws.update(gestures.pawsFollow() ? state : { ...state, hands: [] }, now); },
  draw(ctx, state) { if (pawsShown) paws.draw(ctx, state); },
};

// Order: video, head (2D or 3D), paws on top. gestures runs after hands (it reads state.hands).
// background.js is split: update() must run before frame.update, draw() after frame.draw.
const bgUpdate = { init: background.init, update: background.update };
const bgDraw = { draw: background.draw };
const handleDraw = { draw: frame.drawHandle }; // @handle text, above any replaced background

export const modules = [
  face, livelink, bgUpdate, frame, bgDraw, handleDraw, expressions,
  headDraw(head2d, () => !scene3d.isActive()),
  headDraw(scene3d, () => true, false),
  hands, gestures, pawsGated, record, offline,
];
// Labels for the timing readout in main.js (press P), same order as the list above.
export const moduleNames = ['face', 'iphone', 'bg segment', 'frame', 'bg draw', 'handle', 'expressions', 'head 2D', 'head 3D', 'hands', 'gestures', 'paws', 'record', 'offline'];
