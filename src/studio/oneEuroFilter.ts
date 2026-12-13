/**
 * Clean-room One-Euro adaptive low-pass filter (Casiez et al., CHI 2012).
 * Minimizes jitter at rest while eliminating lag during fast head/eye motion.
 */

export interface OneEuroOptions {
  minCutoff?: number;
  beta?: number;
  dCutoff?: number;
}

function alphaFromCutoff(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * Math.max(1e-4, cutoffHz));
  return 1 / (1 + tau / Math.max(1e-5, dtSec));
}

export class OneEuroFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private initialized = false;
  private prevTimeSec = 0;
  private prevX = 0;
  private prevDx = 0;

  constructor(opts: OneEuroOptions = {}) {
    this.minCutoff = opts.minCutoff ?? 1.2;
    this.beta = opts.beta ?? 0.04;
    this.dCutoff = opts.dCutoff ?? 1.0;
  }

  filter(x: number, tSec: number): number {
    if (!Number.isFinite(x)) return this.prevX;
    if (!this.initialized || !Number.isFinite(tSec) || tSec <= this.prevTimeSec) {
      this.initialized = true;
      this.prevTimeSec = Number.isFinite(tSec) ? tSec : 0;
      this.prevX = x;
      this.prevDx = 0;
      return x;
    }

    const dt = Math.max(1e-4, Math.min(0.2, tSec - this.prevTimeSec));
    this.prevTimeSec = tSec;

    const dx = (x - this.prevX) / dt;
    const alphaD = alphaFromCutoff(this.dCutoff, dt);
    const dxSmooth = this.prevDx + alphaD * (dx - this.prevDx);
    this.prevDx = dxSmooth;

    const cutoff = this.minCutoff + this.beta * Math.abs(dxSmooth);
    const alpha = alphaFromCutoff(cutoff, dt);
    const xSmooth = this.prevX + alpha * (x - this.prevX);
    this.prevX = xSmooth;
    return xSmooth;
  }

  reset(): void {
    this.initialized = false;
    this.prevTimeSec = 0;
    this.prevX = 0;
    this.prevDx = 0;
  }
}

export class OneEuroFilterBank<K extends string> {
  private readonly defaults: OneEuroOptions;
  private readonly filters = new Map<K, OneEuroFilter>();

  constructor(defaults: OneEuroOptions = {}) {
    this.defaults = defaults;
  }

  filter(key: K, value: number, tSec: number): number {
    let f = this.filters.get(key);
    if (!f) {
      f = new OneEuroFilter(this.defaults);
      this.filters.set(key, f);
    }
    return f.filter(value, tSec);
  }

  reset(): void {
    for (const f of this.filters.values()) f.reset();
  }
}
