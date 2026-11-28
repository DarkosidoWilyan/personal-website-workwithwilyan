import { state } from './state.js';
import * as registry from './modules.js';
import { openCamera } from './camera.js';
import * as tracker from './tracking/tracker.js';

const out = document.getElementById('out');
const ui = document.getElementById('ui');
const ctx = out.getContext('2d');
const uictx = ui.getContext('2d');
const errBox = document.getElementById('error');

// Switch cat button: toggles between the two cats (same as the Thumb_Up gesture)
const CAT_LABELS = { night: 'Pocatto', blush: 'Coneco' };
const catBtn = document.getElementById('btn-cat');
function labelCatButton() {
  if (catBtn) catBtn.textContent = `Cat: ${CAT_LABELS[state.cat] ?? state.cat}`;
}
catBtn?.addEventListener('click', () => {
  state.cat = state.cat === 'night' ? 'blush' : 'night';
  labelCatButton();
});
labelCatButton();

const loadingEl = document.getElementById('loading');
function hideLoading() {
  if (!loadingEl) return;
  loadingEl.classList.add('done');
  setTimeout(() => loadingEl.remove(), 500);
}

function fail(msg) {
  hideLoading();
  errBox.textContent = msg;
  errBox.style.display = 'flex';
}

let uiDirty = true; // #ui needs a full clear (after a resize)
function resize() {
  const dpr = window.devicePixelRatio || 1;
  for (const c of [out, ui]) {
    c.width = Math.round(innerWidth * dpr);
    c.height = Math.round(innerHeight * dpr);
  }
  uiDirty = true;
}
addEventListener('resize', resize);
resize();

let fps = 0, last = performance.now();
const { modules } = registry;
const videoByModule = modules.some((m) => m.drawsVideo); // frame.js redraws the video; don't draw it twice

// Timing readout (press P): average ms per module, so slow parts are easy to spot. #ui is never recorded.
const NAMES = registry.moduleNames ?? [];
let showPerf = false;
try { showPerf = localStorage.getItem('catcam.perf') === 'on'; } catch { /* storage blocked */ }
addEventListener('keydown', (e) => {
  if (e.key !== 'p' && e.key !== 'P') return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  showPerf = !showPerf;
  try { localStorage.setItem('catcam.perf', showPerf ? 'on' : 'off'); } catch { /* storage blocked */ }
});
const perf = new Map(); // label -> ms (EMA)
globalThis.catcamPerf = perf; // for the console: Object.fromEntries(catcamPerf)
function timed(label, fn) {
  if (!showPerf) return fn();
  const t0 = performance.now();
  fn();
  const ms = performance.now() - t0;
  perf.set(label, (perf.get(label) ?? ms) * 0.95 + ms * 0.05);
}
const labelOf = (m, i) => NAMES[i] ?? `module ${i}`;

function drawVideo() {
  const v = state.video, W = out.width, H = out.height;
  const s = Math.max(W / v.videoWidth, H / v.videoHeight); // cover
  const w = v.videoWidth * s, h = v.videoHeight * s;
  ctx.save();
  ctx.translate(W, 0);
  ctx.scale(-1, 1); // mirror
  ctx.drawImage(v, (W - w) / 2, (H - h) / 2, w, h);
  ctx.restore();
}

function frame(now) {
  if (state.rendering) { last = now; requestAnimationFrame(frame); return; } // offline.js drives the modules
  const dt = now - last; last = now;
  if (dt > 0) fps = fps ? fps * 0.9 + (1000 / dt) * 0.1 : 1000 / dt;

  const t0 = performance.now();
  modules.forEach((m, i) => { if (m.update) timed(labelOf(m, i) + ' upd', () => m.update(state, now)); });
  if (catBtn && !catBtn.textContent.endsWith(CAT_LABELS[state.cat])) labelCatButton(); // gesture may switch too
  if (!videoByModule) { ctx.clearRect(0, 0, out.width, out.height); drawVideo(); }
  modules.forEach((m, i) => { if (m.draw) timed(labelOf(m, i) + ' draw', () => m.draw(ctx, state)); });
  const total = performance.now() - t0;
  perf.set('total$', (perf.get('total$') ?? total) * 0.95 + total * 0.05);

  drawUi();
  requestAnimationFrame(frame);
}

// #ui is a full-window canvas: redraw only the corner text, at most 4 times a second.
let uiNext = 0;
function drawUi() {
  const now = performance.now();
  if (now < uiNext) return;
  uiNext = now + 250;
  const dpr = window.devicePixelRatio || 1;
  if (uiDirty) { uictx.clearRect(0, 0, ui.width, ui.height); uiDirty = false; }
  const lines = [`${fps.toFixed(0)} FPS`];
  if (showPerf) {
    lines[0] += `  ·  ${(perf.get('total$') ?? 0).toFixed(1)} ms JS/frame`;
    [...perf].filter(([k]) => k !== 'total$')
      .sort((a, b) => b[1] - a[1]).slice(0, 8)
      .forEach(([k, v]) => lines.push(`${v.toFixed(1).padStart(5)} ms  ${k}`));
    lines.push(tracker.active() ? `${tracker.lastMs.toFixed(1).padStart(5)} ms  tracking (worker)` : 'tracking on main thread');
    lines.push('P hides this');
  }
  // Small dark pill in the bottom-right corner (the toolbar owns the top). Perf mode grows it into a panel.
  const lh = 18 * dpr, pad = 10 * dpr, panelW = 290 * dpr, panelH = lh * 12 + pad * 2 + 8 * dpr, m = 14 * dpr;
  uictx.clearRect(ui.width - panelW - m - 8 * dpr, ui.height - panelH - m - 8 * dpr, panelW + m + 16 * dpr, panelH + m + 16 * dpr);
  uictx.font = showPerf ? `${12 * dpr}px ui-monospace, Consolas, monospace` : `500 ${12 * dpr}px 'Instrument Sans', system-ui, sans-serif`;
  uictx.textAlign = 'left';
  uictx.textBaseline = 'alphabetic';
  const w = Math.ceil(Math.max(...lines.map((t) => uictx.measureText(t).width))) + pad * 2;
  const h = lines.length * lh + pad * 2 - 4 * dpr;
  const x = ui.width - w - m, y = ui.height - h - m;
  uictx.fillStyle = 'rgba(27,22,18,.72)';
  uictx.beginPath(); uictx.roundRect(x, y, w, h, showPerf ? 14 * dpr : h / 2); uictx.fill();
  uictx.fillStyle = showPerf ? '#fef9f4' : '#b3aaa2';
  lines.forEach((t, i) => uictx.fillText(t, x + pad, y + pad + 11 * dpr + i * lh));
}

try {
  state.video = await openCamera();
  for (const m of modules) await m.init?.(state);
  hideLoading();
  requestAnimationFrame(frame);
} catch (e) {
  console.error(e);
  fail(e.message);
}
