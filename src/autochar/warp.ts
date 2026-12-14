/**
 * Bends a drawing onto the original's lines: a smooth displacement field, measured where the two can be
 * compared, so the drawing can be used whole instead of being patched with the original's pixels.
 */
import { createRaster, type Mask, type Raster } from "./raster";
import { edges, reduce, type Field } from "./register";

interface Grid {
  cols: number;
  rows: number;
  /** Canvas pixels between nodes. */
  step: number;
  dx: Float32Array;
  dy: Float32Array;
}

/** Fewer line pixels than this in a window say nothing about its shift. */
const MIN_LINES = 30;
const LINE = 12;

function match(t: Field, s: Field, trust: Uint8Array, cx: number, cy: number, half: number, reach: number) {
  const points: number[] = [];
  for (let y = Math.max(1, cy - half); y < Math.min(t.height - 1, cy + half); y++)
    for (let x = Math.max(1, cx - half); x < Math.min(t.width - 1, cx + half); x++)
      if (trust[y * t.width + x]) points.push(y * t.width + x);
  if (points.filter((i) => t.data[i] > LINE).length < MIN_LINES) return undefined;
  let mean = 0;
  for (const i of points) mean += t.data[i];
  mean /= points.length;
  let norm = 0;
  for (const i of points) norm += (t.data[i] - mean) ** 2;
  if (!norm) return undefined;
  const score = (ox: number, oy: number) => {
    let sum = 0,
      sq = 0,
      dot = 0;
    for (const i of points) {
      const x = (i % t.width) + ox,
        y = Math.floor(i / t.width) + oy;
      const v = x >= 0 && y >= 0 && x < s.width && y < s.height ? s.data[y * s.width + x] : 0;
      sum += v;
      sq += v * v;
      dot += v * (t.data[i] - mean);
    }
    const variance = sq - (sum * sum) / points.length;
    return variance > 0 ? dot / Math.sqrt(variance * norm) : 0;
  };
  const still = score(0, 0);
  let best = { x: 0, y: 0, score: still };
  for (let y = -reach; y <= reach; y++)
    for (let x = -reach; x <= reach; x++) {
      const c = score(x, y);
      if (c > best.score) best = { x, y, score: c };
    }
  if (best.score < 0.4) return undefined;
  // A shift that barely beats standing still is noise.
  return best.score - still < 0.02 ? { x: 0, y: 0, score: still } : best;
}

/** Median over neighbouring matches, then a weighted blur that fades to no movement far from any. */
function smooth(cols: number, rows: number, found: ({ x: number; y: number; score: number } | undefined)[]) {
  const dx = new Float32Array(cols * rows),
    dy = new Float32Array(cols * rows),
    weight = new Float32Array(cols * rows);
  const around = (i: number, r: number) => {
    const x = i % cols,
      y = Math.floor(i / cols),
      out: [number, number][] = [];
    for (let yy = Math.max(0, y - r); yy <= Math.min(rows - 1, y + r); yy++)
      for (let xx = Math.max(0, x - r); xx <= Math.min(cols - 1, x + r); xx++)
        out.push([yy * cols + xx, Math.hypot(xx - x, yy - y)]);
    return out;
  };
  const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)];
  for (let i = 0; i < found.length; i++) {
    if (!found[i]) continue;
    const near = around(i, 1).flatMap(([j]) => (found[j] ? [found[j]!] : []));
    dx[i] = median(near.map((m) => m.x));
    dy[i] = median(near.map((m) => m.y));
    weight[i] = found[i]!.score;
  }
  const outX = new Float32Array(cols * rows),
    outY = new Float32Array(cols * rows);
  for (let i = 0; i < found.length; i++) {
    let sx = 0,
      sy = 0,
      sw = 0.15;
    for (const [j, d] of around(i, 3)) {
      const w = weight[j] * Math.exp(-(d * d) / 2);
      sx += dx[j] * w;
      sy += dy[j] * w;
      sw += w;
    }
    outX[i] = sx / sw;
    outY[i] = sy / sw;
  }
  return { dx: outX, dy: outY };
}

function measure(drawing: Raster, target: Raster, trust: Mask, g: number): Grid {
  const factor = Math.max(1, g / 65);
  const t = edges(reduce(target, factor, "lines")),
    s = edges(reduce(drawing, factor, "lines"));
  const small = new Uint8Array(t.width * t.height);
  for (let y = 0; y < t.height; y++)
    for (let x = 0; x < t.width; x++)
      small[y * t.width + x] = trust.data[Math.min(trust.height - 1, Math.floor((y + 0.5) * factor)) * trust.width + Math.min(trust.width - 1, Math.floor((x + 0.5) * factor))] > 127 ? 1 : 0;
  const step = g * 0.3;
  const cols = Math.floor(target.width / step) + 2,
    rows = Math.floor(target.height / step) + 2;
  const half = Math.round((g * 0.28) / factor),
    reach = Math.max(1, Math.ceil((g * 0.09) / factor));
  const found = Array.from({ length: cols * rows }, (_, i) => {
    const cx = Math.round(((i % cols) * step) / factor),
      cy = Math.round((Math.floor(i / cols) * step) / factor);
    return match(t, s, small, cx, cy, half, reach);
  });
  const { dx, dy } = smooth(cols, rows, found);
  return { cols, rows, step, dx: dx.map((v) => v * factor), dy: dy.map((v) => v * factor) };
}

/** `drawing` moved so that its lines lie on those of `target`, inside `trust`; elsewhere it follows along. */
export function warpOnto(drawing: Raster, target: Raster, trust: Mask, g: number): Raster {
  const grid = measure(drawing, target, trust, g);
  const { width, height, data } = drawing;
  const out = createRaster(width, height);
  const at = (field: Float32Array, x: number, y: number) => {
    const u = x / grid.step,
      v = y / grid.step;
    const u0 = Math.min(grid.cols - 2, Math.floor(u)),
      v0 = Math.min(grid.rows - 2, Math.floor(v)),
      fu = u - u0,
      fv = v - v0,
      i = v0 * grid.cols + u0;
    return (field[i] * (1 - fu) + field[i + 1] * fu) * (1 - fv) + (field[i + grid.cols] * (1 - fu) + field[i + grid.cols + 1] * fu) * fv;
  };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const sx = x + at(grid.dx, x, y),
        sy = y + at(grid.dy, x, y);
      const x0 = Math.floor(sx),
        y0 = Math.floor(sy);
      if (x0 < -1 || y0 < -1 || x0 >= width || y0 >= height) continue;
      const fx = sx - x0,
        fy = sy - y0;
      let r = 0,
        g2 = 0,
        b = 0,
        a = 0;
      for (let k = 0; k < 4; k++) {
        const xx = x0 + (k & 1),
          yy = y0 + (k >> 1);
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const j = (yy * width + xx) * 4;
        const w = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy) * data[j + 3];
        r += data[j] * w;
        g2 += data[j + 1] * w;
        b += data[j + 2] * w;
        a += w;
      }
      if (a < 0.5) continue;
      out.data.set([r / a, g2 / a, b / a, a], (y * width + x) * 4);
    }
  return out;
}
