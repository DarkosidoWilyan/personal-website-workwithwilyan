// Shared state object. Contract: see CLAUDE.md.
export const state = {
  video: null,
  face: {
    visible: false,
    landmarks: null,
    matrix: null,
    blendshapes: null,
    box: { cx: 0, cy: 0, w: 0, h: 0, roll: 0 },
  },
  // Up to two people: faces[0] === face (main person, wears `cat`), faces[1] wears the other cat.
  // Each: {id, cat, visible, landmarks, matrix, blendshapes, box}. Filled by tracking/face.js.
  faces: [],
  hands: [], // [{side, landmarks, gesture, score}]
  cat: 'night', // 'night' | 'blush'
  headScale: 1,
  recording: false,
  rendering: false, // offline.js is rendering an uploaded video: the live loop pauses, state.video is that video's frame
  frame: '16:9', // '9:16' | '1:1' | '16:9'
};
