/**
 * Draws the closed eye a smile swaps in, for art that has none: a low upward arc with the width, colour
 * and line weight of the eye's own upper lash, between the eye's centre and the line where the lids meet.
 * Fine at the inner corner, heaviest towards the outer one, fading out past it. Our own drawing code.
 */
import type { Point } from "../types";

/** The arc's height as a share of the lash width: higher reads as a forced, round smile. */
const RISE = 0.155;
/** The middle of the arc's height, down the eye opening: the centre is 0.5, a blink's lid line about 0.8. */
const DEPTH = 0.65;
/** Line weight limits as shares of the lash width: spikes and single-layer eyes read thicker than they are. */
const WEIGHT = [0.04, 0.085] as const;
/** Where the line is heaviest, from the inner corner (0) to the outer (1). */
const HEAVIEST = 0.65;
/** The line's share of its full weight at the two tips. */
const TIP_INNER = 0.15;
const TIP_OUTER = 0.12;
/** The outer stretch over which the line also turns faint, and how faint its very end is. */
const FADE = 0.16;
const FAINTEST = 0.45;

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
  const rise = RISE * w;
  const apex = top + DEPTH * depth - rise / 2;
  const uc = (u0 + u1) / 2;
  // `eyeL` lies further along the across axis, so its inner corner is the arc's start and the other's its end.
  const midU = ((eyeL.x + eyeR.x) * ax + (eyeL.y + eyeR.y) * ay) / 2;
  const outward = uc < midU ? -1 : 1;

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
      // 0 at the inner corner, 1 at the outer one.
      const t = (1 + outward * n) / 2;
      const tip = t < HEAVIEST ? TIP_INNER : TIP_OUTER;
      const towards = t < HEAVIEST ? t / HEAVIEST : (1 - t) / (1 - HEAVIEST);
      // Swelling evenly from the inner corner; full for longer, then quickly away, past the heaviest point.
      const body = t < HEAVIEST ? towards : Math.sin((towards * Math.PI) / 2);
      const half = (weight / 2) * (tip + (1 - tip) * body);
      const fade = Math.min(1, FAINTEST + ((1 - FAINTEST) * (1 - t)) / FADE);
      const coverage = Math.max(0, Math.min(1, half - distance + 0.5)) * fade;
      if (coverage) out.set([colour[0], colour[1], colour[2], Math.round(coverage * 255)], (y * width + x) * 4);
    }
  }
  return out;
}
