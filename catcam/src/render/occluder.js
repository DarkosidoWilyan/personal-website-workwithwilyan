// Invisible face mesh: writes depth but no colour, so parts of the cat that are behind the
// real face (the far side of the head) never show through.
import * as THREE from 'three';
import { FaceLandmarker } from '@mediapipe/tasks-vision';

const PUSH_CM = 1.5; // nudge back so the cat's rim does not get sliced by the mesh

export function createOccluder() {
  // Triangles = 3-cycles of the tessellation edge graph.
  const adj = new Map();
  const link = (a, b) => { (adj.get(a) ?? adj.set(a, new Set()).get(a)).add(b); };
  for (const { start, end } of FaceLandmarker.FACE_LANDMARKS_TESSELATION) { link(start, end); link(end, start); }
  const idx = [];
  for (const [a, na] of adj) for (const b of na) {
    if (b <= a) continue;
    for (const c of adj.get(b)) if (c > b && na.has(c)) idx.push(a, b, c);
  }
  const count = Math.max(...adj.keys()) + 1;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;

  return {
    mesh,
    // lm: normalized video landmarks. d: face distance (cm). Camera looks down -z, vertical FOV tanHalf.
    update(lm, { d, tanHalf, aspect, vw, vh, cropX = 0, cropY = 0 }) {
      const P = geo.attributes.position.array;
      const cmPerPx = (2 * tanHalf * d) / vh;
      const n = Math.min(lm.length, count);
      for (let i = 0; i < n; i++) {
        const depth = d + lm[i].z * vw * cmPerPx + PUSH_CM; // smaller z = closer to camera
        P[i * 3] = (2 * (lm[i].x - cropX) - 1) * tanHalf * aspect * depth;
        P[i * 3 + 1] = (1 - 2 * (lm[i].y + cropY)) * tanHalf * depth;
        P[i * 3 + 2] = -depth;
      }
      geo.attributes.position.needsUpdate = true;
    },
  };
}
