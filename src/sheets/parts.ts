/** Splitting a cut-out drawing into the pieces the engine moves separately. */
import {
  alphaMask,
  and,
  area,
  close,
  components,
  createRaster,
  cut,
  dilate,
  drawOver,
  erode,
  fillHoles,
  keepComponents,
  luminance,
  maskBounds,
  maskFrom,
  medianColor,
  or,
  subtract,
  type Mask,
  type Raster,
  type Rect,
  type Rgb,
} from "./raster";

export interface Piece {
  image: Raster;
  /** Where its pixels are, within the cut picture. */
  bounds: Rect;
}

const piece = (image: Raster): Piece | undefined => {
  const bounds = maskBounds(alphaMask(image, 8));
  return bounds && { image, bounds };
};

/** The viewer's-left and viewer's-right halves of a drawing of two: the widest empty column parts them. */
export function splitPair(cutout: Raster): [Piece, Piece] | undefined {
  const { width, height } = cutout;
  const filled = new Uint8Array(width);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (cutout.data[(y * width + x) * 4 + 3] > 24) filled[x] = 1;
  const first = filled.indexOf(1),
    last = filled.lastIndexOf(1);
  let best = { at: -1, size: 0 };
  for (let x = first, run = 0; x <= last; x++) {
    run = filled[x] ? 0 : run + 1;
    if (run > best.size) best = { at: x - Math.floor(run / 2), size: run };
  }
  if (first < 0 || best.at < 0) return undefined;
  const half = (test: (x: number) => boolean) => piece(cut(cutout, maskFrom(width, height, (_, x) => test(x))));
  const left = half((x) => x < best.at),
    right = half((x) => x >= best.at);
  return left && right ? [left, right] : undefined;
}

export interface MouthPieces {
  /** The whole inside, in its own dark colour: teeth and tongue are clipped to it. */
  inner: Raster;
  teeth?: Raster;
  tongue?: Raster;
  lip: Raster;
}

/**
 * An open mouth's inside, teeth, tongue and lip line, told apart by their colours. `drawn` is the
 * picture before the cut: inside the lip line its pixels are used whole, since white teeth are close to
 * the skin around and must not turn see-through.
 */
export function splitMouth(cutout: Raster, drawn: Raster = cutout): MouthPieces | undefined {
  const { width, height } = cutout;
  const data = drawn.data;
  const lum = (i: number) => luminance(data, i * 4);
  const seen = keepComponents(alphaMask(cutout, 100), (_, n) => n === 0);
  const bounds = maskBounds(seen);
  if (!bounds) return undefined;
  const shape = fillHoles(close(seen, Math.max(1, bounds.h * 0.06)));
  const rim = Math.max(1.5, bounds.h * 0.09);
  const core = erode(shape, rim);
  if (area(core) < 9) return undefined;
  const where = (test: (i: number, y: number) => boolean) => maskFrom(width, height, (i, _, y) => core.data[i] > 0 && test(i, y));
  // Teeth are white, not merely pale: a toothless mouth's light pink is its tongue.
  const white = (i: number) => lum(i) > 215 && Math.max(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) - Math.min(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) < 35;
  const teethSeed = where((i, y) => white(i) && y < bounds.y + bounds.h * 0.5);
  const teeth = keepComponents(teethSeed, (c) => c.size > bounds.w * bounds.h * 0.01);
  const rest = subtract(core, dilate(teeth, 1));
  const tones = [...rest.data.keys()].filter((i) => rest.data[i]).map(lum).sort((a, b) => a - b);
  const deep = tones[Math.floor(tones.length * 0.2)] ?? 0;
  const tongueSeed = and(where((i, y) => lum(i) > deep + 22 && y > bounds.y + bounds.h * 0.35), rest);
  const tongue = keepComponents(tongueSeed, (c, n) => n === 0 && c.size > bounds.w * bounds.h * 0.04);
  const dark = medianColor(drawn, subtract(rest, tongue)) ?? medianColor(drawn, rest) ?? ([140, 60, 70] as Rgb);
  const inner = createRaster(width, height);
  for (let i = 0; i < shape.data.length; i++) if (shape.data[i]) inner.data.set([...dark, 255], i * 4);
  // The inside's own shading shows where neither teeth nor tongue lie.
  drawOver(inner, cut(drawn, subtract(core, or(teeth, tongue))));
  const lip = cut(cutout, subtract(dilate(seen, 1), core));
  const some = (m: Mask) => (area(m) ? cut(drawn, m) : undefined);
  return { inner, teeth: some(teeth), tongue: some(tongue), lip };
}

/** Largest first: the marks a drawing is made of. */
export const marks = (image: Raster) => components(alphaMask(image, 40)).list;
