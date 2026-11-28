// One Euro filter (Casiez et al.). Smooths jitter when still, stays responsive when moving.
export const MIN_CUTOFF = 1.0;
export const BETA = 0.01;
const D_CUTOFF = 1.0;

const alpha = (cutoff, dt) => 1 / (1 + 1 / (2 * Math.PI * cutoff) / dt);

export class OneEuro {
  constructor(minCutoff = MIN_CUTOFF, beta = BETA) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.reset();
  }
  reset() { this.x = null; this.dx = 0; this.t = null; }
  // x: value, t: time in seconds
  filter(x, t) {
    if (this.x === null) { this.x = x; this.t = t; return x; }
    const dt = Math.max(t - this.t, 1e-3);
    const dRaw = (x - this.x) / dt;
    this.dx += alpha(D_CUTOFF, dt) * (dRaw - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (x - this.x);
    this.t = t;
    return this.x;
  }
}
