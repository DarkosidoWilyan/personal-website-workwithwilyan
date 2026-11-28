// "Render video": put the cat on an uploaded video, frame by frame (not in real time), and save it.
// Uses whatever is selected in the toolbar: cat, frame size, background (green screen / transparent /
// real / blur / colour / image), head size, paws, @handle. Everything runs locally (MediaPipe + WebCodecs).
//
// Two passes over the file:
//  1. Analyse: every frame goes through the face model in its own worker (no frames skipped).
//     Then the whole clip is cleaned up with hindsight, which a live camera can't do:
//     faces are linked into people across frames, one-frame glitches and flickers are dropped,
//     gaps up to GAP_S are filled in, and motion is smoothed over a centred window (no lag).
//  2. Render: each frame drives the normal modules (face -> frame -> background -> heads -> paws),
//     and #out is encoded with Mediabunny. The audio is kept. Transparent -> WebM with alpha,
//     anything else -> MP4 (H.264).
// Hands are not tracked here, so gestures in the video can't switch or hide the cat by accident.
//
// Mirroring: the live pipeline expects a raw selfie camera and mirrors it. The uploaded video is
// flipped on decode, so the pipeline's mirror puts it back: the output faces the same way as the file.
import { Input, Output, Conversion, BlobSource, BufferSource, BufferTarget, ALL_FORMATS, Mp4OutputFormat, WebMOutputFormat, CanvasSink } from 'mediabunny';
import * as registry from './modules.js';
import * as face from './tracking/face.js';
import * as background from './background.js';

const ANALYSE_MAX_W = 1280; // frames are analysed at most this wide (landmarks are normalized anyway)
const GAP_S = 0.6;          // fill gaps in a person's track up to this long
const MIN_RUN = 3;          // drop detections that last fewer frames than this (flicker)
const SPIKE = 0.35;         // a one-frame jump bigger than this many face widths is a glitch
const MATCH = 1.0;          // link a detection to a person within this many face widths
const SIGMA = 1.2, RADIUS = 3; // smoothing window, in frames
const SKIP = new Set(['hands', 'record', 'offline', 'iphone']); // modules not run while rendering

let state_, out, ctx, btn, fileInput, overlay, statusEl, bar, cancelBtn;
let job = null; // { cancelled, conversion }

export function init(state) {
  state_ = state;
  out = document.getElementById('out');
  ctx = out.getContext('2d');
  const tb = document.getElementById('toolbar');
  if (!tb) return;
  btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'btn-render';
  btn.textContent = 'Render video';
  btn.title = 'Put the cat on a video file and save the result';
  fileInput = document.createElement('input');
  fileInput.type = 'file'; fileInput.accept = 'video/*'; fileInput.style.display = 'none';
  btn.onclick = () => { if (!job && !state.recording) fileInput.click(); };
  fileInput.onchange = () => { const f = fileInput.files[0]; fileInput.value = ''; if (f) render(f); };
  tb.append(btn, fileInput);
  buildOverlay();
}

function buildOverlay() {
  overlay = document.createElement('div');
  overlay.className = 'sheet'; // styled in index.html (shown with display:flex)
  const panel = document.createElement('div');
  panel.className = 'card';
  statusEl = document.createElement('div');
  statusEl.setAttribute('role', 'status');
  bar = document.createElement('progress');
  bar.max = 1; bar.value = 0;
  cancelBtn = document.createElement('button');
  cancelBtn.type = 'button'; cancelBtn.textContent = 'Cancel';
  cancelBtn.onclick = cancel;
  panel.append(statusEl, bar, cancelBtn);
  overlay.append(panel);
  document.body.append(overlay);
}

function show(text, progress) {
  overlay.style.display = 'flex';
  statusEl.textContent = text;
  if (progress != null) bar.value = progress;
}

async function cancel() {
  if (!job) { overlay.style.display = 'none'; return; }
  job.cancelled = true;
  await job.conversion?.cancel().catch(() => {});
}

// ---------- tracking worker (its own instance: frame-exact, no hands) ----------

function startWorker() {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./tracking/worker.js', import.meta.url));
    let pending = null;
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') resolve({
        seg: m.seg,
        run(msg, transfer) { return new Promise((res) => { pending = res; w.postMessage(msg, transfer); }); },
        stop() { w.terminate(); },
      });
      else if (m.type === 'error') { w.terminate(); reject(new Error(m.message)); }
      else if (m.type === 'result' && pending) { const p = pending; pending = null; p(m); }
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'tracking worker failed')); };
    w.postMessage({ type: 'init', hands: false });
  });
}

// ---------- pass 1 helpers: pack, link, clean, smooth ----------

const NL = 478 * 3;
let bsNames = null;

function pack(f) {
  const lm = new Float32Array(NL);
  f.landmarks.forEach((p, i) => { lm[i * 3] = p.x; lm[i * 3 + 1] = p.y; lm[i * 3 + 2] = p.z; });
  if (f.blendshapes && !bsNames) bsNames = f.blendshapes.map((c) => c.categoryName);
  return {
    lm,
    mx: f.matrix ? Float32Array.from(f.matrix) : null,
    bs: f.blendshapes ? Float32Array.from(f.blendshapes, (c) => c.score) : null,
  };
}

const nose = (p) => ({ x: p.lm[3], y: p.lm[4] });
// face width (cheek to cheek, landmarks 234 / 454) in the same units as nose x * aspect
const widthOf = (p, aspect) => Math.hypot((p.lm[234 * 3] - p.lm[454 * 3]) * aspect, p.lm[234 * 3 + 1] - p.lm[454 * 3 + 1]) || 0.1;

function lerpArr(a, b, u) {
  if (!a || !b) return a ? a.slice() : b ? b.slice() : null;
  const r = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) r[i] = a[i] + (b[i] - a[i]) * u;
  return r;
}

// frames: [{t, faces:[packed]}] -> per frame, the cleaned faces of up to two people
function clean(frames, aspect, fps) {
  const gap = Math.max(1, Math.round(GAP_S * fps));
  const dist = (a, b, w) => Math.hypot((a.x - b.x) * aspect, a.y - b.y) / w;

  // 1. link detections into people (greedy nearest, per frame)
  const tracks = []; // { at: Map(frameIndex -> packed), last, n:{x,y}, w }
  frames.forEach((fr, i) => {
    const pairs = [];
    fr.faces.forEach((p, k) => {
      for (const tr of tracks) if (i - tr.last <= gap + 1) {
        const d = dist(nose(p), tr.n, tr.w);
        if (d < MATCH) pairs.push([d, tr, k]);
      }
    });
    pairs.sort((a, b) => a[0] - b[0]);
    const used = new Set(), took = new Set();
    for (const [, tr, k] of pairs) {
      if (used.has(tr) || took.has(k)) continue;
      used.add(tr); took.add(k);
      const p = fr.faces[k];
      tr.at.set(i, p); tr.last = i; tr.n = nose(p); tr.w = widthOf(p, aspect);
    }
    fr.faces.forEach((p, k) => {
      if (took.has(k)) return;
      tracks.push({ at: new Map([[i, p]]), last: i, n: nose(p), w: widthOf(p, aspect) });
    });
  });

  const result = frames.map(() => []);
  for (const tr of tracks) {
    const at = tr.at;
    // 2. one-frame glitches: a frame far from both neighbours, which agree with each other
    for (const [i, p] of [...at]) {
      const a = at.get(i - 1), b = at.get(i + 1);
      if (!a || !b) continue;
      const w = widthOf(p, aspect), mid = { x: (nose(a).x + nose(b).x) / 2, y: (nose(a).y + nose(b).y) / 2 };
      if (dist(nose(p), mid, w) > SPIKE && dist(nose(a), nose(b), w) < SPIKE) at.delete(i);
    }
    // 3. runs of consecutive frames; drop flicker
    const idx = [...at.keys()].sort((a, b) => a - b);
    let runs = [];
    for (const i of idx) {
      const r = runs[runs.length - 1];
      if (r && i === r[1] + 1) r[1] = i; else runs.push([i, i]);
    }
    for (const [s, e] of runs) if (e - s + 1 < MIN_RUN) for (let i = s; i <= e; i++) at.delete(i);
    runs = runs.filter(([s, e]) => e - s + 1 >= MIN_RUN);
    if (!runs.length) continue;
    // 4. fill short gaps between runs
    for (let r = 1; r < runs.length; r++) {
      const e = runs[r - 1][1], s = runs[r][0], g = s - e - 1;
      if (g > gap) continue;
      const A = at.get(e), B = at.get(s);
      for (let k = 1; k <= g; k++) {
        const u = k / (g + 1);
        at.set(e + k, { lm: lerpArr(A.lm, B.lm, u), mx: lerpArr(A.mx, B.mx, u), bs: lerpArr(A.bs, B.bs, u) });
      }
    }
    // 5. smooth over a centred Gaussian window (blinks stay sharp)
    const kern = Array.from({ length: 2 * RADIUS + 1 }, (_, j) => Math.exp(-((j - RADIUS) ** 2) / (2 * SIGMA * SIGMA)));
    const blink = new Set(['eyeBlinkLeft', 'eyeBlinkRight'].map((n) => bsNames?.indexOf(n)).filter((j) => j >= 0));
    const smooth = (i, key, keep) => {
      const src = at.get(i)[key];
      if (!src) return null;
      const acc = new Float32Array(src.length);
      let wsum = 0;
      for (let j = -RADIUS; j <= RADIUS; j++) {
        const q = at.get(i + j)?.[key];
        if (!q) continue;
        const w = kern[j + RADIUS];
        wsum += w;
        for (let c = 0; c < acc.length; c++) acc[c] += q[c] * w;
      }
      for (let c = 0; c < acc.length; c++) acc[c] = keep?.has(c) ? src[c] : acc[c] / wsum;
      return acc;
    };
    const out = new Map();
    for (const i of at.keys()) out.set(i, { lm: smooth(i, 'lm'), mx: smooth(i, 'mx'), bs: smooth(i, 'bs', blink) });
    for (const [i, p] of out) result[i].push({ p, len: at.size });
  }
  // up to two people per frame, the longest-lasting first
  return result.map((list) => list.sort((a, b) => b.len - a.len).slice(0, 2).map(({ p }) => p));
}

function unpack(p) {
  const landmarks = new Array(478);
  for (let i = 0; i < 478; i++) landmarks[i] = { x: p.lm[i * 3], y: p.lm[i * 3 + 1], z: p.lm[i * 3 + 2] };
  return {
    landmarks,
    matrix: p.mx ? Array.from(p.mx) : null,
    blendshapes: p.bs && bsNames ? bsNames.map((categoryName, j) => ({ categoryName, score: p.bs[j] })) : null,
  };
}

function nearest(frames, t) {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (frames[mid].t < t) lo = mid + 1; else hi = mid; }
  return lo > 0 && Math.abs(frames[lo - 1].t - t) < Math.abs(frames[lo].t - t) ? lo - 1 : lo;
}

// ---------- the job ----------

async function pickAlphaCodec(w, h) {
  // Chrome's WebCodecs can't encode alpha itself; Mediabunny encodes the alpha plane separately
  // (WebM "BlockAdditional" side data), so plain VP9 / VP8 support is what matters.
  for (const [codec, wc] of [['vp9', 'vp09.00.10.08'], ['vp8', 'vp8']]) {
    try {
      const r = await VideoEncoder.isConfigSupported({ codec: wc, width: w, height: h, bitrate: 8e6 });
      if (r.supported) return codec;
    } catch { /* try the next one */ }
  }
  return null;
}

function step(now) {
  const { modules, moduleNames } = registry;
  modules.forEach((m, i) => { if (m.update && !SKIP.has(moduleNames[i])) m.update(state_, now); });
  modules.forEach((m, i) => { if (m.draw && !SKIP.has(moduleNames[i])) m.draw(ctx, state_); });
}

async function render(file) {
  if (typeof VideoEncoder === 'undefined') { show('This browser cannot encode video (WebCodecs missing). Use Chrome or Edge.', 0); return; }
  const state = state_;
  const liveVideo = state.video;
  job = { cancelled: false, conversion: null };
  state.rendering = true; // pauses the live loop
  btn.disabled = true;
  let worker = null;
  const t0 = performance.now();
  // Chrome reclaims video encoders/decoders of background tabs, which can leave the file without video.
  let wasHidden = document.hidden;
  const onVis = () => { if (document.hidden) wasHidden = true; };
  document.addEventListener('visibilitychange', onVis);
  try {
    show('Loading the tracking model…', 0);
    worker = await startWorker();

    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('No video track in this file.');
    if (!(await track.canDecode())) throw new Error('This browser cannot decode this video format. Try an MP4 (H.264) file.');
    const duration = (await track.computeDuration()) || 1;
    const srcW = track.displayWidth || ANALYSE_MAX_W, srcH = track.displayHeight || Math.round(ANALYSE_MAX_W * 9 / 16);

    // ---- pass 1: analyse every frame
    const frames = [];
    bsNames = null;
    const sink = new CanvasSink(track, { width: Math.min(ANALYSE_MAX_W, srcW), flip: true, poolSize: 2 });
    let ts = 0;
    for await (const wc of sink.canvases()) {
      if (job.cancelled) break;
      const bitmap = await createImageBitmap(wc.canvas);
      ts = Math.max(ts + 1, Math.round(wc.timestamp * 1000));
      const r = await worker.run({ type: 'frame', bitmap, ts, hands: false, seg: false }, [bitmap]);
      frames.push({ t: wc.timestamp, faces: (r.face?.faces ?? []).map(pack) });
      show(`Tracking faces: frame ${frames.length}`, (wc.timestamp / duration) * 0.4);
    }
    if (job.cancelled) throw new DOMException('cancelled', 'AbortError');
    if (!frames.length) throw new Error('Could not read any frames from this video.');

    const fps = frames.length > 1 ? (frames.length - 1) / Math.max(1e-3, frames[frames.length - 1].t - frames[0].t) : 30;
    const found = frames.filter((f) => f.faces.length).length;
    const cleaned = clean(frames, srcW / srcH, fps);
    const kept = cleaned.filter((f) => f.length).length;

    // ---- pass 2: render and encode
    const transparent = background.transparent();
    const W = out.width, H = out.height;
    const alphaCodec = transparent ? await pickAlphaCodec(W, H) : null;
    if (transparent && !alphaCodec) throw new Error('This browser cannot encode transparent video. Use the green screen background instead.');
    const frameCanvas = document.createElement('canvas');
    const fctx = frameCanvas.getContext('2d');
    state.video = frameCanvas; // modules draw and measure it like the camera <video>
    Object.assign(frameCanvas, { readyState: 4, currentTime: 0 });
    const replacing = background.replacing();
    let n = 0;

    // One encode of the whole clip. Returns the Output, or null if it came out without video.
    const encode = async (hardwareAcceleration) => {
      const output = new Output({
        format: transparent ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }),
        target: new BufferTarget(),
      });
      face.reset();
      state.hands = [];
      const baseNow = performance.now() + 1000; // after any live timestamp, so filters only see time moving forward
      n = 0;
      const conversion = await Conversion.init({
        input, output,
        video: {
          flip: true,
          forceTranscode: true,
          hardwareAcceleration,
          codec: transparent ? alphaCodec : 'avc',
          alpha: transparent ? 'keep' : 'discard',
          processedWidth: W, processedHeight: H,
          process: async (sample) => {
            if (job.cancelled) return null;
            const w = sample.displayWidth, h = sample.displayHeight;
            if (frameCanvas.width !== w || frameCanvas.height !== h) {
              frameCanvas.width = w; frameCanvas.height = h;
              frameCanvas.videoWidth = w; frameCanvas.videoHeight = h;
            }
            sample.draw(fctx, 0, 0, w, h);
            frameCanvas.currentTime = sample.timestamp;
            const faces = cleaned[nearest(frames, sample.timestamp)];
            face.inject(faces.map(unpack));
            if (replacing) {
              const bitmap = await createImageBitmap(frameCanvas);
              const nz = faces[0] ? { x: faces[0].lm[3], y: faces[0].lm[4] } : null;
              const r = await worker.run({ type: 'frame', bitmap, ts: ++ts, hands: false, seg: true, face: false, segAll: true, nose: nz }, [bitmap]);
              if (r.mask) background.injectMask(r.mask);
            }
            step(baseNow + sample.timestamp * 1000);
            n++;
            return out;
          },
        },
      });
      if (!conversion.isValid) throw new Error('Cannot convert this file: ' + conversion.discardedTracks.map((d) => d.reason).join(', '));
      job.conversion = conversion;
      conversion.onProgress = (p) => show(`Rendering: frame ${n} of about ${frames.length}. Keep this tab in front.`, 0.4 + p * 0.6);
      await conversion.execute();
      if (job.cancelled) throw new DOMException('cancelled', 'AbortError');
      const check = new Input({ source: new BufferSource(output.target.buffer), formats: ALL_FORMATS });
      return (await check.getPrimaryVideoTrack()) ? output : null;
    };

    // The encoder can fail without an error (seen once with the hardware H.264 encoder on the first
    // render after loading): the file then has no video track. Retry once with the software encoder.
    let output = await encode('no-preference');
    if (!output) {
      console.warn('Render: no video in the output, retrying with the software encoder');
      output = await encode('prefer-software');
    }
    if (!output) {
      throw new Error(wasHidden
        ? 'Chrome stopped the video encoder because this tab went to the background. Keep this tab in front while rendering, then try again.'
        : 'The video encoder produced no video. Try again, or a different frame size.');
    }

    const ext = transparent ? 'webm' : 'mp4';
    const blob = new Blob([output.target.buffer], { type: transparent ? 'video/webm' : 'video/mp4' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${file.name.replace(/\.[^.]+$/, '')}-catcam.${ext}`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    const secs = ((performance.now() - t0) / 1000).toFixed(0);
    show(`Saved ${a.download} (${frames.length} frames in ${secs} s). Face found in ${found} frames, ${kept} after clean-up.`, 1);
    console.info('offline render', { frames: frames.length, found, kept, fps: +fps.toFixed(2), seconds: +secs, codec: transparent ? alphaCodec : 'avc' });
  } catch (e) {
    if (e?.name === 'AbortError' || e?.name === 'ConversionCanceledError' || job.cancelled) show('Cancelled.', 0);
    else { console.error('Render failed:', e); show('Render failed: ' + (e?.message || e), 0); }
  } finally {
    document.removeEventListener('visibilitychange', onVis);
    worker?.stop();
    state.video = liveVideo;
    face.reset();
    state.rendering = false;
    btn.disabled = false;
    job = null;
    cancelBtn.textContent = 'Close';
    cancelBtn.onclick = () => { overlay.style.display = 'none'; cancelBtn.textContent = 'Cancel'; cancelBtn.onclick = cancel; };
  }
}
