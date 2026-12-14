/**
 * Draws the closed eye a smile swaps in, for art that has none: an upward arc with the width, colour
 * and line weight of the eye's own upper lash, at the line where the lids meet. Our own drawing code.
 */
import type { Point } from "../types";

/** Arc apex below the top of the eye opening, and its rise, as shares of the opening and lash width. */
const APEX = 0.25;
const RISE_OF_WIDTH = 0.2;
const RISE_OF_OPENING = 0.45;
/** Line weight limits as shares of the lash width: spikes and single-layer eyes read thicker than they are. */
const WEIGHT = [0.045, 0.11] as const;
/** The line's share of its full weight at the tips. */
const TIP = 0.15;

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

/**
 * `lash` and `opening` are full-canvas straight RGBA; `opening` (eye white or iris) places the arc.
 * Returns undefined when the lash has no visible pixels.
 */
export function drawClosedEye(
  lash: Uint8ClampedArray,
  opening: Uint8ClampedArray | undefined,
  width: number,
  height: number,
  eyeL: Point,
  eyeR: Point,
): Uint8ClampedArray | undefined {
  // The face's own axes, so a tilted head gets a tilted eye.
  const span = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y);
  const ax = span ? (eyeL.x - eyeR.x) / span : 1,
    ay = span ? (eyeL.y - eyeR.y) / span : 0;
  const measure = (rgba: Uint8ClampedArray) => {
    const us: number[] = [],
      vs: number[] = [],
      at: number[] = [];
    for (let i = 0; i < width * height; i++) {
      if (rgba[i * 4 + 3] <= 128) continue;
      const x = (i % width) + 0.5,
        y = Math.floor(i / width) + 0.5;
      us.push(x * ax + y * ay);
      vs.push(y * ax - x * ay);
      at.push(i);
    }
    return { us, vs, at };
  };

  const line = measure(lash);
  if (!line.at.length) return undefined;
  const sortedU = [...line.us].sort((a, b) => a - b);
  const sortedV = [...line.vs].sort((a, b) => a - b);
  const u0 = percentile(sortedU, 0.01),
    u1 = percentile(sortedU, 0.99);
  const w = Math.max(4, u1 - u0 + 1);

  // Line weight: the usual thickness of the lash, column by column across the face.
  const columns = new Map<number, number>();
  for (const u of line.us) columns.set(Math.floor(u), (columns.get(Math.floor(u)) ?? 0) + 1);
  const counts = [...columns.values()].sort((a, b) => a - b);
  const weight = Math.max(1.5, Math.min(WEIGHT[1] * w, Math.max(WEIGHT[0] * w, percentile(counts, 0.5))));

  // Colour: the darker half of the lash, so highlights and the soft edge do not wash it out.
  const luma = (i: number) => lash[i * 4] * 0.299 + lash[i * 4 + 1] * 0.587 + lash[i * 4 + 2] * 0.114;
  const dark = [...line.at].sort((a, b) => luma(a) - luma(b)).slice(0, Math.ceil(line.at.length / 2));
  const colour = [0, 1, 2].map((c) => Math.round(dark.reduce((sum, i) => sum + lash[i * 4 + c], 0) / dark.length));

  const open = opening ? measure(opening).vs.sort((a, b) => a - b) : [];
  const top = open.length ? percentile(open, 0.01) : percentile(sortedV, 0.01);
  const depth = open.length ? Math.max(1, percentile(open, 0.99) - top) : w * 0.5;
  const rise = Math.min(RISE_OF_WIDTH * w, RISE_OF_OPENING * depth);
  const apex = top + APEX * depth;
  const uc = (u0 + u1) / 2;

  const out = new Uint8ClampedArray(width * height * 4);
  const corners = [u0 - weight, u1 + weight].flatMap((u) =>
    [apex - weight, apex + rise + weight].map((v) => ({ x: u * ax - v * ay, y: u * ay + v * ax })),
  );
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.x)))),
    x1 = Math.min(width - 1, Math.ceil(Math.max(...corners.map((c) => c.x))));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.y)))),
    y1 = Math.min(height - 1, Math.ceil(Math.max(...corners.map((c) => c.y))));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5,
        py = y + 0.5;
      const n = (px * ax + py * ay - uc) / (w / 2);
      if (Math.abs(n) > 1) continue;
      const v = py * ax - px * ay;
      // Distance to the parabola, corrected for its slope.
      const slope = (4 * rise * n) / w;
      const distance = Math.abs(v - (apex + rise * n * n)) / Math.hypot(1, slope);
      const half = (weight / 2) * (TIP + (1 - TIP) * (1 - n * n));
      const coverage = Math.max(0, Math.min(1, half - distance + 0.5));
      if (coverage) out.set([colour[0], colour[1], colour[2], Math.round(coverage * 255)], (y * width + x) * 4);
    }
  }
  return out;
}
