// Tracking worker: runs the face and hand models off the main thread, so drawing never waits for them.
// Classic worker on purpose: MediaPipe loads its wasm loader with importScripts (missing in module
// workers). The library itself comes in through dynamic import().
// Protocol (see tracker.js):
//   in:  {type:'init', hands?:false}  ->  out: {type:'ready', face:bool, hands:bool, seg:bool, delegate} | {type:'error', message}
//   in:  {type:'frame', bitmap, ts, hands:bool, seg:bool, face?:false, segAll?:true, nose?:{x,y}}  ->  out: {type:'result', ts, face, hands, mask, ms}
// mask (background.js): {w, h, data} RGBA bytes, person = alpha 255, already soft-thresholded.
// Every other frame (live), or every frame with segAll (offline.js renders each frame once).
const VERSION = '0.10.14';
const LIB = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/vision_bundle.mjs`;
const WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const HAND_MODEL = 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';
const SEG_MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';
const BUSY_MS = 30; // if a frame took longer than this, run hands on every other frame only
const MASK_W = 256; // mask width sent back (soft edges come from upscaling on the main thread)

let face = null, hands = null, seg = null, lastTs = -1, slow = false, skipHands = false;
let segTurn = false, invert = false;

async function create(Task, fileset, options) {
  try { return { task: await Task.createFromOptions(fileset, { ...options, baseOptions: { ...options.baseOptions, delegate: 'GPU' } }), delegate: 'GPU' }; }
  catch (e) { console.warn('Worker: GPU delegate failed, using CPU', e); }
  return { task: await Task.createFromOptions(fileset, { ...options, baseOptions: { ...options.baseOptions, delegate: 'CPU' } }), delegate: 'CPU' };
}

async function init({ hands: wantHands = true } = {}) {
  const { FaceLandmarker, GestureRecognizer, ImageSegmenter, FilesetResolver } = await import(LIB);
  const fileset = await FilesetResolver.forVisionTasks(WASM);
  const f = await create(FaceLandmarker, fileset, {
    baseOptions: { modelAssetPath: FACE_MODEL },
    runningMode: 'VIDEO', numFaces: 2,
    outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
  });
  face = f.task;
  if (wantHands) try {
    hands = (await create(GestureRecognizer, fileset, {
      baseOptions: { modelAssetPath: HAND_MODEL }, runningMode: 'VIDEO', numHands: 2,
    })).task;
  } catch (e) { console.error('Worker: hand tracking unavailable', e); }
  try {
    seg = (await create(ImageSegmenter, fileset, {
      baseOptions: { modelAssetPath: SEG_MODEL }, runningMode: 'VIDEO',
      outputConfidenceMasks: true, outputCategoryMask: false,
    })).task;
  } catch (e) { console.error('Worker: background segmentation unavailable', e); }
  postMessage({ type: 'ready', face: true, hands: !!hands, seg: !!seg, delegate: f.delegate });
}

// Confidence mask -> small RGBA image whose alpha is the person (smoothstep 0.35..0.65).
function maskOf(r, nose) {
  const masks = r.confidenceMasks;
  if (!masks?.length) return null;
  const m = masks.length > 1 ? masks[1] : masks[0];
  const data = m.getAsFloat32Array(), w = m.width, h = m.height;
  // The model's polarity is not documented consistently: check the value at the nose.
  if (nose) {
    const val = data[Math.min(h - 1, Math.max(0, Math.round(nose.y * h))) * w + Math.min(w - 1, Math.max(0, Math.round(nose.x * w)))];
    invert = masks.length === 1 ? val < 0.5 : false;
  }
  const mw = MASK_W, mh = Math.round(mw * h / w);
  const px = new Uint8ClampedArray(mw * mh * 4);
  for (let y = 0; y < mh; y++) {
    const row = Math.min(h - 1, Math.floor(y * h / mh)) * w;
    for (let x = 0; x < mw; x++) {
      let c = data[row + Math.min(w - 1, Math.floor(x * w / mw))];
      if (invert) c = 1 - c;
      const t = Math.min(1, Math.max(0, (c - 0.35) / 0.3));
      px[(y * mw + x) * 4 + 3] = t * t * (3 - 2 * t) * 255;
    }
  }
  return { w: mw, h: mh, data: px };
}

function frame({ bitmap, ts, hands: wantHands, seg: wantSeg, face: wantFace = true, segAll = false, nose = null }) {
  const t0 = performance.now();
  if (ts <= lastTs) ts = lastTs + 1; // MediaPipe needs strictly increasing timestamps
  lastTs = ts;
  let faceOut = null, handsOut = null, maskOut = null;
  try {
    const r = wantFace ? face.detectForVideo(bitmap, ts) : { faceLandmarks: [] };
    faceOut = {
      faces: (r.faceLandmarks || []).map((lm, i) => ({
        landmarks: lm.map((p) => ({ x: p.x, y: p.y, z: p.z })),
        matrix: r.facialTransformationMatrixes?.[i]?.data ? Array.from(r.facialTransformationMatrixes[i].data) : null,
        blendshapes: r.faceBlendshapes?.[i]?.categories?.map((c) => ({ categoryName: c.categoryName, score: c.score })) ?? null,
      })),
    };

    if (hands && wantHands) {
      skipHands = slow ? !skipHands : false;
      if (!skipHands) {
        const h = hands.recognizeForVideo(bitmap, ts);
        handsOut = (h.landmarks || []).map((landmarks, i) => ({
          landmarks: landmarks.map((p) => ({ x: p.x, y: p.y, z: p.z })),
          handedness: h.handedness?.[i]?.[0]?.categoryName ?? null,
          gesture: h.gestures?.[i]?.[0]?.categoryName ?? 'None',
          score: h.gestures?.[i]?.[0]?.score ?? 0,
        }));
      }
    }

    // Background segmentation (only when background.js replaces the background), every other frame.
    if (seg && wantSeg && (segAll || (segTurn = !segTurn))) {
      const r = seg.segmentForVideo(bitmap, ts);
      try { maskOut = maskOf(r, faceOut.faces[0]?.landmarks[1] ?? nose); } finally { r.close?.(); }
    }
  } finally {
    bitmap.close();
  }
  const ms = performance.now() - t0;
  slow = ms > BUSY_MS;
  postMessage({ type: 'result', ts, face: faceOut, hands: handsOut, mask: maskOut, ms }, maskOut ? [maskOut.data.buffer] : []);
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') init(m).catch((err) => postMessage({ type: 'error', message: String(err?.stack || err) }));
  else if (m.type === 'frame') {
    if (!face) { m.bitmap?.close(); postMessage({ type: 'result', ts: m.ts, face: null, hands: null, ms: 0 }); return; }
    try { frame(m); } catch (err) { postMessage({ type: 'result', ts: m.ts, face: null, hands: null, ms: 0, error: String(err) }); }
  }
};
