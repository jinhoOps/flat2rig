/**
 * The smiling eye: the closed lid's line bent into one gentle upward bow. The line keeps its own lash
 * style and taper; only how high it arches and where it sits are set here.
 */
import { createRaster, type Raster, type Rect } from "./raster";

/** Arch height as a share of the line's width, and the range a drawing may have to count as good. */
export const ARCH = { target: 0.18, min: 0.15, max: 0.22 } as const;

interface Line {
  x0: number;
  x1: number;
  /** Height of the stroke's bow at a column: a parabola through its centre of weight. */
  at: (x: number) => number;
}

/** A least-squares parabola through the stroke, so single lash tips do not pull it about. */
function bow(r: Raster): Line | undefined {
  let x0 = r.width,
    x1 = -1;
  const columns: { x: number; y: number; w: number }[] = [];
  for (let x = 0; x < r.width; x++) {
    let sum = 0,
      w = 0;
    for (let y = 0; y < r.height; y++) {
      const a = r.data[(y * r.width + x) * 4 + 3];
      sum += y * a;
      w += a;
    }
    if (w <= 255) continue;
    columns.push({ x, y: sum / w, w });
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
  }
  if (columns.length < 3) return undefined;
  const mid = (x0 + x1) / 2,
    half = Math.max(1, (x1 - x0) / 2);
  // Normal equations for y = a + b·u + c·u².
  const m = [0, 0, 0, 0, 0],
    v = [0, 0, 0];
  for (const { x, y, w } of columns) {
    const u = (x - mid) / half;
    for (let k = 0; k < 5; k++) m[k] += w * u ** k;
    for (let k = 0; k < 3; k++) v[k] += w * y * u ** k;
  }
  const det = (a: number[][]) =>
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) -
    a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
    a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const system = [0, 1, 2].map((row) => [m[row], m[row + 1], m[row + 2]]);
  const whole = det(system);
  if (!whole) return undefined;
  const [a, b, q] = [0, 1, 2].map((col) => det(system.map((line, row) => line.map((n, i) => (i === col ? v[row] : n)))) / whole);
  return { x0, x1, at: (x) => a + b * ((x - mid) / half) + q * ((x - mid) / half) ** 2 };
}

/** How high the stroke arches: its ends' height over its middle, per width. Negative sags. */
export function archOf(r: Raster): number {
  const line = bow(r);
  if (!line || line.x1 - line.x0 < 4) return 0;
  const { x0, x1, at } = line;
  return ((at(x0) + at(x1)) / 2 - at((x0 + x1) / 2)) / (x1 - x0);
}

/**
 * Re-bows the stroke: each column moves by the difference between its own bow and a parabola with the
 * ends at `baseline` and the middle `arch` widths above it, so lashes and taper stay as drawn.
 */
export function bendTo(r: Raster, baseline: number, arch: number = ARCH.target): Raster {
  const line = bow(r);
  const out = createRaster(r.width, r.height);
  if (!line) return out;
  const { x0, x1, at } = line;
  const w = Math.max(1, x1 - x0);
  for (let x = x0; x <= x1; x++) {
    const u = ((x - x0) / w) * 2 - 1;
    const shift = baseline - arch * w * (1 - u * u) - at(x);
    for (let y = 0; y < r.height; y++) {
      const source = y - shift,
        y0 = Math.floor(source),
        f = source - y0;
      let a = 0;
      const rgb = [0, 0, 0];
      for (const [yy, share] of [
        [y0, 1 - f],
        [y0 + 1, f],
      ]) {
        if (yy < 0 || yy >= r.height) continue;
        const k = (yy * r.width + x) * 4;
        const weight = share * r.data[k + 3];
        a += weight;
        for (let c = 0; c < 3; c++) rgb[c] += r.data[k + c] * weight;
      }
      if (a >= 1) out.data.set([rgb[0] / a, rgb[1] / a, rgb[2] / a, a], (y * r.width + x) * 4);
    }
  }
  return out;
}

/** Where a smiling lid's ends belong: low enough that its middle stays at or below the eye's centre. */
export function smileBaseline(opening: Rect, width: number): number {
  return opening.y + opening.h / 2 + Math.max(ARCH.target * width, opening.h * 0.15);
}
