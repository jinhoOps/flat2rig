/**
 * Fits a drawing onto the working canvas: the scale and shift, near the crop it was drawn from, where
 * its line work (or its outline) correlates best with the original's, inside a mask that says which
 * part of the original the drawing should agree with. Coarse to fine; the score is the correlation.
 */
import type { Mask, Placement, Pt, Raster } from "./raster";

export type EdgeKind = "lines" | "outline";

export interface Registration {
  placement: Placement;
  /** Normalised correlation of the edges, 1 for a perfect copy. */
  score: number;
}

export interface Field {
  data: Float32Array;
  width: number;
  height: number;
  /** Field pixels per image pixel. */
  res: number;
}

/** Luminance on white (lines) or alpha (outline), reduced by `factor`. */
export function reduce(r: Raster, factor: number, kind: EdgeKind): Field {
  const width = Math.max(3, Math.floor(r.width / factor)),
    height = Math.max(3, Math.floor(r.height / factor));
  const data = new Float32Array(width * height);
  const count = new Float32Array(width * height);
  for (let y = 0; y < r.height; y++) {
    const yy = Math.min(height - 1, Math.floor(y / factor));
    for (let x = 0; x < r.width; x++) {
      const i = (y * r.width + x) * 4;
      const a = r.data[i + 3] / 255;
      const v =
        kind === "outline" ? a * 255 : (0.299 * r.data[i] + 0.587 * r.data[i + 1] + 0.114 * r.data[i + 2]) * a + 255 * (1 - a);
      const j = yy * width + Math.min(width - 1, Math.floor(x / factor));
      data[j] += v;
      count[j]++;
    }
  }
  for (let j = 0; j < data.length; j++) data[j] /= count[j] || 1;
  return { data, width, height, res: 1 / factor };
}

/** Gradient magnitude after a small blur, so near-misses still correlate. */
export function edges(f: Field): Field {
  const { width: w, height: h } = f;
  const blur = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++)
          sum +=
            f.data[Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))] * (2 - Math.abs(dx)) * (2 - Math.abs(dy));
      blur[y * w + x] = sum / 16;
    }
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      out[i] = Math.hypot(blur[i + 1] - blur[i - 1], blur[i + w] - blur[i - w]);
    }
  return { ...f, data: out };
}

function sample(f: Field, x: number, y: number): number {
  const u = x * f.res - 0.5,
    v = y * f.res - 0.5;
  const u0 = Math.floor(u),
    v0 = Math.floor(v);
  if (u0 < 0 || v0 < 0 || u0 >= f.width - 1 || v0 >= f.height - 1) return 0;
  const fu = u - u0,
    fv = v - v0,
    i = v0 * f.width + u0;
  return (
    (f.data[i] * (1 - fu) + f.data[i + 1] * fu) * (1 - fv) + (f.data[i + f.width] * (1 - fu) + f.data[i + f.width + 1] * fu) * fv
  );
}

/** Up to `limit` evenly spread pixels of the mask. */
function maskPoints(mask: Mask, limit: number): Pt[] {
  let n = 0;
  for (let i = 0; i < mask.data.length; i++) if (mask.data[i] > 127) n++;
  const stride = Math.max(1, n / limit);
  const out: Pt[] = [];
  let seen = 0,
    next = 0;
  for (let i = 0; i < mask.data.length; i++) {
    if (mask.data[i] <= 127) continue;
    if (seen++ < next) continue;
    next += stride;
    out.push({ x: (i % mask.width) + 0.5, y: Math.floor(i / mask.width) + 0.5 });
  }
  return out;
}

export interface RegisterOptions {
  /** Shifts tried, in canvas pixels either way. */
  reach: number;
  /** Relative scale range either way. */
  spread?: number;
  kind?: EdgeKind;
  /** The canvas length the coarse search should see as about 40 pixels (the eye distance). */
  unit: number;
}

export function register(source: Raster, target: Raster, mask: Mask, initial: Placement, options: RegisterOptions): Registration {
  const { reach, unit, spread = 0.06, kind = "lines" } = options;
  const points = maskPoints(mask, 9000);
  if (points.length < 50) return { placement: initial, score: 0 };
  const centre = points.reduce((c, p) => ({ x: c.x + p.x / points.length, y: c.y + p.y / points.length }), { x: 0, y: 0 });
  const anchor = { x: (centre.x - initial.dx) / initial.scale, y: (centre.y - initial.dy) / initial.scale };

  let scale = initial.scale,
    shiftX = 0,
    shiftY = 0,
    score = -1;
  const factors = [unit / 40, unit / 90, unit / 200].map((f) => Math.max(1, f));
  let scaleStep = (spread * initial.scale) / 5,
    scaleSteps = 5,
    radius = Math.ceil(reach / factors[0]);
  for (const [level, factor] of factors.entries()) {
    const t = edges(reduce(target, factor, kind));
    const s = edges(reduce(source, Math.max(1, factor / initial.scale), kind));
    const tv = Float64Array.from(points, (p) => sample(t, p.x, p.y));
    const mean = tv.reduce((a, b) => a + b, 0) / tv.length;
    let norm = 0;
    for (let i = 0; i < tv.length; i++) {
      tv[i] -= mean;
      norm += tv[i] * tv[i];
    }
    if (!norm) return { placement: initial, score: 0 };
    let best = { score: -Infinity, scale, x: shiftX, y: shiftY };
    for (let k = -scaleSteps; k <= scaleSteps; k++) {
      const sc = scale + k * scaleStep;
      // The mask centre stays put while scaling.
      const u = Float64Array.from(points, (p) => (p.x - centre.x) / sc + anchor.x);
      const v = Float64Array.from(points, (p) => (p.y - centre.y) / sc + anchor.y);
      for (let j = -radius; j <= radius; j++)
        for (let i = -radius; i <= radius; i++) {
          const ox = shiftX + i * factor,
            oy = shiftY + j * factor;
          let sum = 0,
            sq = 0,
            dot = 0;
          for (let n = 0; n < points.length; n++) {
            const value = sample(s, u[n] - ox / sc, v[n] - oy / sc);
            sum += value;
            sq += value * value;
            dot += value * tv[n];
          }
          const variance = sq - (sum * sum) / points.length;
          const c = variance > 0 ? dot / Math.sqrt(variance * norm) : 0;
          if (c > best.score) best = { score: c, scale: sc, x: ox, y: oy };
        }
    }
    ({ scale, x: shiftX, y: shiftY, score } = best);
    if (level + 1 < factors.length) {
      radius = Math.ceil((factor * 1.5) / factors[level + 1]);
      scaleStep /= 3;
      scaleSteps = 2;
    }
  }
  return {
    placement: { scale, dx: centre.x + shiftX - anchor.x * scale, dy: centre.y + shiftY - anchor.y * scale },
    score,
  };
}
