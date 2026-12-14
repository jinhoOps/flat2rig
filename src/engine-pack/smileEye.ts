/**
 * The eye a smile shows when the art has no drawing for it. The engine fades the whole open eye out,
 * the upper lash included, so it needs a picture to put there: the art's own lash, moved down to where a
 * smiling eye sits and thinned a little, much as a blink leaves it. Nothing new is painted,
 * and the engine arches the result for the smile. Our own code.
 */
import type { Point } from "../types";

/**
 * Where the lash's lower edge is moved to, down the eye opening from its top (0) to its bottom (1). The
 * lash lies mostly above that edge and the engine arches it up a little, so what is seen sits about 0.3
 * down, where a smiling eye belongs.
 */
const LID = 0.55;
/** Thickness kept above and below the lid: strands hanging below shorten most. */
const KEEP_ABOVE = 0.65;
const KEEP_BELOW = 0.4;
/** Past the eye's corners the move dies away over this share of its width, so a lash wing stays put. */
const REACH = 0.3;

/**
 * `lash` and `opening` (eye white or iris) are full-canvas straight RGBA. Returns undefined when either
 * has no visible pixels.
 */
export function lashOnLid(
  lash: Uint8ClampedArray,
  opening: Uint8ClampedArray,
  width: number,
  height: number,
  eyeL: Point,
  eyeR: Point,
): Uint8ClampedArray | undefined {
  // The face's own axes (u across, v down), so a tilted head's lash moves along the face.
  const span = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y);
  const ax = span ? (eyeL.x - eyeR.x) / span : 1,
    ay = span ? (eyeL.y - eyeR.y) / span : 0;
  const eachPixel = (rgba: Uint8ClampedArray, visit: (u: number, v: number) => void) => {
    for (let i = 0; i < width * height; i++) {
      if (rgba[i * 4 + 3] <= 128) continue;
      const x = (i % width) + 0.5,
        y = Math.floor(i / width) + 0.5;
      visit(x * ax + y * ay, y * ax - x * ay);
    }
  };

  // The opening's top and bottom edge in each column across the face.
  const columns = new Map<number, [number, number]>();
  eachPixel(opening, (u, v) => {
    const at = columns.get(Math.round(u));
    if (!at) columns.set(Math.round(u), [v, v]);
    else (at[0] = Math.min(at[0], v)), (at[1] = Math.max(at[1], v));
  });
  if (!columns.size) return undefined;
  const first = Math.min(...columns.keys()),
    last = Math.max(...columns.keys());
  const wide = last - first + 1;
  const edges = [...columns.values()];
  const top = Math.min(...edges.map((e) => e[0]));
  const lid = top + LID * (Math.max(...edges.map((e) => e[1])) - top);
  // The top edge, averaged over neighbouring columns so single pixels do not ripple the lash.
  const smooth = Math.max(1, Math.round(wide * 0.05));
  const tops = new Map<number, number>();
  for (let c = first; c <= last; c++) {
    let sum = 0,
      n = 0;
    for (let d = -smooth; d <= smooth; d++) {
      const at = columns.get(c + d);
      if (at) (sum += at[0]), n++;
    }
    tops.set(c, n ? sum / n : top);
  }
  /** Where column `u` of the lash sits now, where it goes, and how much thickness it keeps. */
  const column = (u: number) => {
    const inside = Math.max(first, Math.min(last, u));
    const from = tops.get(Math.round(inside))!;
    const reach = Math.max(0, 1 - Math.abs(u - inside) / (REACH * wide));
    return {
      from,
      to: from + (lid - from) * reach,
      above: 1 - (1 - KEEP_ABOVE) * reach,
      below: 1 - (1 - KEEP_BELOW) * reach,
    };
  };

  let u0 = Infinity,
    u1 = -Infinity,
    v0 = Infinity,
    v1 = -Infinity;
  eachPixel(lash, (u, v) => {
    const c = column(u);
    const moved = c.to + (v - c.from) * (v < c.from ? c.above : c.below);
    (u0 = Math.min(u0, u)), (u1 = Math.max(u1, u));
    (v0 = Math.min(v0, moved)), (v1 = Math.max(v1, moved));
  });
  if (u1 < u0) return undefined;

  /** The lash at a point of the canvas, between pixels, with the colour weighted by alpha. */
  const sample = (x: number, y: number, into: number[]) => {
    const px = Math.floor(x - 0.5),
      py = Math.floor(y - 0.5);
    const fx = x - 0.5 - px,
      fy = y - 0.5 - py;
    for (const [dx, dy, share] of [
      [0, 0, (1 - fx) * (1 - fy)],
      [1, 0, fx * (1 - fy)],
      [0, 1, (1 - fx) * fy],
      [1, 1, fx * fy],
    ]) {
      const cx = px + dx,
        cy = py + dy;
      if (cx < 0 || cy < 0 || cx >= width || cy >= height) continue;
      const i = (cy * width + cx) * 4;
      const a = lash[i + 3] * share;
      into[0] += lash[i] * a;
      into[1] += lash[i + 1] * a;
      into[2] += lash[i + 2] * a;
      into[3] += a;
    }
  };

  const out = new Uint8ClampedArray(width * height * 4);
  const corners = [u0 - 1, u1 + 1].flatMap((u) =>
    [v0 - 1, v1 + 1].map((v) => ({ x: u * ax - v * ay, y: u * ay + v * ax })),
  );
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.x)))),
    x1 = Math.min(width - 1, Math.ceil(Math.max(...corners.map((c) => c.x))));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.y)))),
    y1 = Math.min(height - 1, Math.ceil(Math.max(...corners.map((c) => c.y))));
  // A few samples down each pixel, so thinned strands do not break into dots.
  const offsets = [-1 / 3, 0, 1 / 3];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const u = (x + 0.5) * ax + (y + 0.5) * ay,
        v = (y + 0.5) * ax - (x + 0.5) * ay;
      const c = column(u);
      const sum = [0, 0, 0, 0];
      for (const offset of offsets) {
        const down = v + offset - c.to;
        const source = c.from + down / (down < 0 ? c.above : c.below);
        sample(u * ax - source * ay, u * ay + source * ax, sum);
      }
      if (sum[3] < 1) continue;
      out.set([sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3], sum[3] / offsets.length], (y * width + x) * 4);
    }
  }
  return out;
}
