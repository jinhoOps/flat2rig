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
  /** Smoothed centre of the stroke per column, from x0. */
  centre: number[];
}

/** The stroke's centre line, column by column, smoothed so lash tips do not pull it about. */
function centreLine(r: Raster): Line | undefined {
  const raw: (number | undefined)[] = [];
  for (let x = 0; x < r.width; x++) {
    let sum = 0,
      weight = 0;
    for (let y = 0; y < r.height; y++) {
      const a = r.data[(y * r.width + x) * 4 + 3];
      sum += y * a;
      weight += a;
    }
    raw.push(weight > 255 ? sum / weight : undefined);
  }
  const x0 = raw.findIndex((v) => v !== undefined);
  if (x0 < 0) return undefined;
  let x1 = x0;
  raw.forEach((v, x) => v !== undefined && (x1 = x));
  const filled: number[] = [];
  for (let x = x0, last = raw[x0]!; x <= x1; x++) filled.push((last = raw[x] ?? last));
  const reach = Math.max(1, Math.round((x1 - x0) * 0.1));
  const centre = filled.map((_, i) => {
    const near = filled.slice(Math.max(0, i - reach), i + reach + 1);
    return near.reduce((a, b) => a + b, 0) / near.length;
  });
  return { x0, x1, centre };
}

/** How high the stroke arches: its ends' height over its highest point, per width. Negative sags. */
export function archOf(r: Raster): number {
  const line = centreLine(r);
  if (!line || line.x1 - line.x0 < 4) return 0;
  const { centre } = line;
  const edge = Math.max(1, Math.round(centre.length * 0.08));
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const ends = (mean(centre.slice(0, edge)) + mean(centre.slice(-edge))) / 2;
  const middle = mean(centre.slice(Math.floor(centre.length * 0.4), Math.ceil(centre.length * 0.6)));
  return (ends - middle) / (line.x1 - line.x0);
}

/**
 * Moves each column of the stroke onto a parabola: ends at `baseline`, middle `arch` widths above it.
 */
export function bendTo(r: Raster, baseline: number, arch: number = ARCH.target): Raster {
  const line = centreLine(r);
  const out = createRaster(r.width, r.height);
  if (!line) return out;
  const { x0, x1, centre } = line;
  const w = Math.max(1, x1 - x0);
  for (let x = x0; x <= x1; x++) {
    const u = ((x - x0) / w) * 2 - 1;
    const shift = baseline - arch * w * (1 - u * u) - centre[x - x0];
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
