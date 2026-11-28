// Records #out (+ mic). The countdown and REC indicator live on their own overlay canvas
// (never captured), because main.js owns #ui and clears it every frame.
import { transparent } from './background.js';

const MIME = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4',
  'video/webm;codecs=vp9,opus',
];
// Transparent background: MP4 (H.264) has no alpha channel. Chrome's VP8 WebM keeps it;
// its VP9 encoder drops it (tested: background came out black), so VP8 only.
const MIME_ALPHA = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp8'];
let state_, out, ov, octx, btn;
let recorder, chunks = [], micStream, mime = '', ext = 'webm';
let countdownStart = 0, recStart = 0, counting = false, ovDirty = true;

export function init(state) {
  state_ = state;
  out = document.getElementById('out');
  ov = document.createElement('canvas');
  ov.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1';
  document.body.appendChild(ov);
  octx = ov.getContext('2d');
  const tb = document.getElementById('toolbar');
  if (tb) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btn-record';
    btn.textContent = 'Record';
    btn.onclick = toggle;
    tb.appendChild(btn);
  }
}

export function start() {
  if (counting || state_.recording) return;
  counting = true;
  countdownStart = performance.now();
}

async function begin() {
  const stream = out.captureStream(30);
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    micStream.getAudioTracks().forEach((t) => stream.addTrack(t));
  } catch (e) { console.warn('No microphone, recording video only:', e.message); }
  mime = (transparent() ? MIME_ALPHA : MIME).find((m) => MediaRecorder.isTypeSupported(m)) || '';
  ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
  chunks = [];
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = save;
  recorder.start(1000);
  recStart = performance.now();
  state_.recording = true;
  if (btn) { btn.textContent = 'Stop'; btn.dataset.recording = 'true'; }
}

export function stop() {
  if (counting) { counting = false; return; }
  if (!state_.recording) return;
  state_.recording = false;
  if (btn) { btn.textContent = 'Record'; btn.dataset.recording = 'false'; }
  recorder.stop();
  micStream?.getTracks().forEach((t) => t.stop());
}

export function toggle() { (state_.recording || counting) ? stop() : start(); }

function save() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  const name = `catcam-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
  const url = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType || mime }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function update(state, now) {
  const dpr = window.devicePixelRatio || 1;
  if (ov.width !== Math.round(innerWidth * dpr)) {
    ov.width = Math.round(innerWidth * dpr);
    ov.height = Math.round(innerHeight * dpr);
  }
  // Clearing an empty full-screen canvas still makes the browser recomposite it: skip when idle.
  const busy = counting || state.recording;
  if (!busy && !ovDirty) return;
  octx.clearRect(0, 0, ov.width, ov.height);
  ovDirty = busy;
  if (counting) {
    const n = 3 - Math.floor((now - countdownStart) / 1000);
    if (n <= 0) { counting = false; begin(); }
    else {
      // Big serif number that pops in each second (ease-out from 1.25x), clay disc behind it.
      const into = ((now - countdownStart) % 1000) / 1000, k = 1 - Math.pow(1 - Math.min(1, into * 3), 3);
      const cx = ov.width / 2, cy = ov.height / 2, r = 96 * dpr;
      octx.save();
      octx.globalAlpha = 0.35 + 0.65 * k;
      octx.translate(cx, cy); octx.scale(1.25 - 0.25 * k, 1.25 - 0.25 * k);
      octx.fillStyle = 'rgba(227,121,88,.92)';
      octx.shadowColor = 'rgba(27,22,18,.35)'; octx.shadowBlur = 40 * dpr; octx.shadowOffsetY = 12 * dpr;
      octx.beginPath(); octx.arc(0, 0, r, 0, Math.PI * 2); octx.fill();
      octx.shadowColor = 'transparent';
      octx.fillStyle = '#fff'; octx.textAlign = 'center'; octx.textBaseline = 'alphabetic';
      octx.font = `${110 * dpr}px 'Young Serif', Georgia, serif`;
      octx.fillText(n, 0, 38 * dpr);
      octx.restore();
    }
  }
  if (state.recording) { // REC pill, bottom centre (the toolbar owns the top)
    const sec = Math.floor((now - recStart) / 1000), p = (n) => String(n).padStart(2, '0');
    const text = `${p(Math.floor(sec / 60))}:${p(sec % 60)}`;
    octx.font = `600 ${15 * dpr}px 'Instrument Sans', system-ui, sans-serif`;
    octx.textAlign = 'left'; octx.textBaseline = 'alphabetic';
    const w = 40 * dpr + octx.measureText(text).width + 22 * dpr, h = 38 * dpr;
    const x = (ov.width - w) / 2, y = ov.height - h - 24 * dpr;
    octx.fillStyle = 'rgba(27,22,18,.78)';
    octx.beginPath(); octx.roundRect(x, y, w, h, h / 2); octx.fill();
    octx.fillStyle = '#e37958';
    octx.globalAlpha = 0.55 + 0.45 * Math.abs(Math.sin((now - recStart) / 1000 * Math.PI)); // slow pulse
    octx.beginPath(); octx.arc(x + 22 * dpr, y + h / 2, 5 * dpr, 0, Math.PI * 2); octx.fill();
    octx.globalAlpha = 1;
    octx.fillStyle = '#fef9f4';
    octx.fillText(text, x + 38 * dpr, y + h / 2 + 5 * dpr);
  }
}
