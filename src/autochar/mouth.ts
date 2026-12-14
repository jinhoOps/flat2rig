/**
 * The soft open smile, drawn from a shape instead of a model picture: a shallow curved upper edge with
 * the corners turned up, one round lower edge, a low tongue and a thin even strip of teeth, in the
 * character's own line colour.
 */
import { createRaster, type Raster, type Rgb } from "./raster";

export interface MouthShape {
  /** Middle of the mouth and the height of its corners. */
  cx: number;
  cy: number;
  width: number;
  height: number;
}

export interface MouthPictures {
  inner: Raster;
  tongue: Raster;
  teeth: Raster;
  lip: Raster;
}

const SAMPLES = 4;

export function drawMouth(canvasWidth: number, canvasHeight: number, shape: MouthShape, line: Rgb): MouthPictures {
  const { cx, cy, width, height } = shape;
  const half = width / 2;
  /** Upper and lower edge at u in -1..1; they meet at the corners. */
  const upper = (u: number) => cy + height * 0.16 * (1 - u * u);
  const lower = (u: number) => upper(u) + height * 0.84 * Math.sqrt(Math.max(0, 1 - u * u));
  const inside = (x: number, y: number) => {
    const u = (x - cx) / half;
    return Math.abs(u) <= 1 && y >= upper(u) && y <= lower(u);
  };
  const tooth = (x: number, y: number) => {
    const u = (x - cx) / half;
    return inside(x, y) && Math.abs(u) < 0.72 && y <= upper(u) + height * 0.14;
  };
  const tongue = (x: number, y: number) =>
    inside(x, y) && ((x - cx) / (width * 0.3)) ** 2 + ((y - (lower(0) - height * 0.12)) / (height * 0.26)) ** 2 <= 1;
  const stroke = Math.max(1.2, width * 0.035);
  // The line runs along both edges and ends in fine points just past the corners.
  const outline = (x: number, y: number) => {
    const u = (x - cx) / half;
    if (Math.abs(u) > 1.08) return false;
    const taper = 1 - 0.55 * Math.min(1, u * u);
    const t = stroke * taper;
    if (Math.abs(u) > 1) return Math.abs(y - (cy - (Math.abs(u) - 1) * height * 0.5)) <= t * 0.5;
    if (Math.abs(y - upper(u)) <= t * 0.6) return true;
    // Distance to the lower edge, allowing for its slope near the corners.
    for (let d = -3; d <= 3; d++) {
      const xx = x + (d * stroke) / 3,
        uu = (xx - cx) / half;
      if (Math.abs(uu) <= 1 && Math.hypot(xx - x, lower(uu) - y) <= t * 0.55) return true;
    }
    return false;
  };
  const paint = (test: (x: number, y: number) => boolean, colour: Rgb) => {
    const out = createRaster(canvasWidth, canvasHeight);
    const x0 = Math.max(0, Math.floor(cx - half * 1.2)),
      x1 = Math.min(canvasWidth, Math.ceil(cx + half * 1.2));
    const y0 = Math.max(0, Math.floor(cy - height * 0.3)),
      y1 = Math.min(canvasHeight, Math.ceil(cy + height * 1.2));
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        let n = 0;
        for (let j = 0; j < SAMPLES; j++)
          for (let i = 0; i < SAMPLES; i++) if (test(x + (i + 0.5) / SAMPLES, y + (j + 0.5) / SAMPLES)) n++;
        if (n) out.data.set([...colour, Math.round((255 * n) / SAMPLES ** 2)], (y * canvasWidth + x) * 4);
      }
    return out;
  };
  return {
    inner: paint(inside, [152, 62, 76]),
    tongue: paint(tongue, [232, 130, 134]),
    teeth: paint(tooth, [252, 246, 244]),
    lip: paint(outline, line),
  };
}
