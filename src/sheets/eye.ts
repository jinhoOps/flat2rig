/**
 * One drawn open eye: its white and iris, what lies under the lids, and, for an eye drawn with its
 * lashes on, the lashes parted from it. Every visible pixel stays the drawing's own.
 */
import type { Layer } from "./layers";
import {
  alphaMask,
  and,
  area,
  close,
  createRaster,
  dilate,
  cut,
  drawOver,
  fillHoles,
  keepComponents,
  luminance,
  maskBounds,
  maskFrom,
  medianColor,
  place,
  subtract,
  type Mask,
  type Raster,
  type Rect,
  type Rgb,
} from "./raster";

/** A light colour of the masked pixels: three in four of them are darker. */
function litColor(image: Raster, mask: Mask): Rgb | undefined {
  const at: number[] = [];
  for (let i = 0; i < mask.data.length; i++) if (mask.data[i]) at.push(i);
  if (!at.length) return undefined;
  at.sort((a, b) => luminance(image.data, a * 4) - luminance(image.data, b * 4));
  const i = at[Math.floor(at.length * 0.75)] * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

/** The white (filled behind the iris, which covers it at rest) and the iris of one drawn eye. */
export function splitEye(eye: Raster, ids: { white: string; iris: string }, disc?: Mask, inner?: "left" | "right"): Layer[] {
  const { width, height, data } = eye;
  const solid = alphaMask(eye, 100);
  const white = maskFrom(width, height, (i) => {
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    return solid.data[i] > 0 && Math.max(r, g, b) - Math.min(r, g, b) < 45 && r + g + b > 510;
  });
  const size = Math.sqrt(area(solid));
  // Where the iris is known to be round, it is that; otherwise it is told from the white by colour.
  const iris = disc ? and(disc, solid) : fillHoles(close(keepComponents(subtract(solid, white), (_, n) => n === 0), size * 0.05));
  const shape = fillHoles(close(solid, size * 0.1));
  // Behind a known iris the white is seen once the eye looks away, so it gets the white's lit tone, not
  // its shaded middle one, and none of the iris's rim stays behind as a second outline.
  const tone = (disc ? litColor(eye, white) : medianColor(eye, white)) ?? ([245, 242, 245] as Rgb);
  const under = createRaster(width, height);
  for (let i = 0; i < shape.data.length; i++) if (shape.data[i]) under.data.set([...tone, 255], i * 4);
  let kept = subtract(alphaMask(eye, 1), iris);
  if (disc) kept = subtract(kept, and(dilate(disc, 3), maskFrom(width, height, (i) => data[i * 4 + 2] > data[i * 4] + 20)));
  drawOver(under, cut(eye, kept));
  if (inner) roundCorner(under, inner);
  const out: Layer[] = [{ id: ids.white, image: under }];
  if (area(iris) > area(solid) * 0.05) out.push({ id: ids.iris, image: cut(eye, and(iris, alphaMask(eye, 1))) });
  return out;
}

/**
 * The white clips the iris, so the narrow corner it runs out into towards the nose is taken off: an eye
 * looking that way would show the iris there as a blue fang past the eye. Columns are cut from the inner
 * edge until one is at least this share of the eye's tallest.
 */
const CORNER_HEIGHT = 0.6;

function roundCorner(white: Raster, inner: "left" | "right") {
  const { width, height, data } = white;
  const tall = new Array<number>(width).fill(0);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 0) tall[x]++;
  const most = Math.max(...tall);
  if (!most) return;
  const xs = [...tall.keys()].filter((x) => tall[x] > 0);
  for (const x of inner === "left" ? xs : xs.reverse()) {
    if (tall[x] >= most * CORNER_HEIGHT) break;
    for (let y = 0; y < height; y++) data[(y * width + x) * 4 + 3] = 0;
  }
}

/** What is taken off an eye for a lid drawn over it: only what the lid covers. */
export const lidCut = (lid: Raster): Mask => alphaMask(lid, 127);

/**
 * A layer of the eye goes on under its upper lash, where it cannot be seen until it moves. The fill stays
 * strictly under the lash, so it never covers what the drawing shows. The white carries on in its own
 * shade, an iris in its darkest just below, so a catchlight does not streak.
 */
export function underLid(layer: Raster, lash: Raster, reach: number, shade: "own" | "darkest"): Raster {
  const { width, height } = layer;
  const out = { ...layer, data: layer.data.slice() };
  for (let x = 0; x < width; x++) {
    let y = 0;
    while (y < height && layer.data[(y * width + x) * 4 + 3] < 128) y++;
    if (y === height) continue;
    const solid = (row: number) => row >= 0 && lash.data[(row * width + x) * 4 + 3] >= 127;
    let top = y;
    // Up to the lash's last row but one: at that one the fill would edge out over it.
    for (let up = y - 1; y - up <= reach && solid(up); up--) if (solid(up - 1)) top = up;
    if (top === y) continue;
    let source = (y * width + x) * 4;
    const last = Math.min(height - 1, shade === "own" ? y + 1 : Math.floor(y + reach / 3));
    for (let down = y + 1; down <= last; down++) {
      const k = (down * width + x) * 4;
      if (layer.data[k + 3] >= 128 && (shade === "own" || luminance(layer.data, k) < luminance(layer.data, source))) source = k;
    }
    const colour = layer.data.slice(source, source + 3);
    for (let up = y - 1; up >= top; up--) out.data.set([...colour, 255], (up * width + x) * 4);
  }
  return out;
}

/**
 * The iris as far as the upper lash hides it, in the one dark tone of its own upper part. A column by
 * column fill would draw stripes there, seen as soon as the eye looks down.
 */
export function hiddenIris(iris: Raster, disc: Mask, lash: Raster): Raster {
  const { width, height } = iris;
  const seen: number[] = [];
  let top = height,
    bottom = 0;
  for (let i = 0; i < width * height; i++)
    if (iris.data[i * 4 + 3] >= 127) {
      seen.push(i);
      top = Math.min(top, Math.floor(i / width));
      bottom = Math.max(bottom, Math.floor(i / width));
    }
  if (!seen.length) return iris;
  const upper = seen.filter((i) => i < (top + (bottom - top) * 0.3) * width).sort((a, b) => luminance(iris.data, a * 4) - luminance(iris.data, b * 4));
  const tone = upper[Math.floor(upper.length * 0.3)] * 4;
  const colour = [iris.data[tone], iris.data[tone + 1], iris.data[tone + 2]];
  const out = { ...iris, data: iris.data.slice() };
  for (let i = 0; i < width * height; i++)
    if (disc.data[i] > 0 && lash.data[i * 4 + 3] >= 127 && out.data[i * 4 + 3] < 127) out.data.set([...colour, 255], i * 4);
  return out;
}

/** An eye has nothing above its upper lash (a lid crease is not eye) and nothing below its lower one. */
export function betweenLids(eye: Raster, upper?: Raster, lower?: Raster): Raster {
  const { width, height } = eye;
  const out = { ...eye, data: eye.data.slice() };
  const solid = (lid: Raster, x: number, y: number) => lid.data[(y * width + x) * 4 + 3] >= 127;
  const clear = (x: number, from: number, to: number) => {
    for (let y = from; y < to; y++) out.data[(y * width + x) * 4 + 3] = 0;
  };
  for (let x = 0; x < width; x++) {
    if (upper) {
      let y = 0;
      while (y < height && !solid(upper, x, y)) y++;
      if (y < height) clear(x, 0, y);
    }
    if (lower) {
      let y = height - 1;
      while (y >= 0 && !solid(lower, x, y)) y--;
      if (y >= 0) clear(x, y + 1, height);
    }
  }
  return out;
}

/** A lower lash lies along the lower edge of its eye: it is moved there, column by column agreed. */
export function settleLower(lower: Raster, eye: Raster): Raster {
  const { width, height } = lower;
  const offsets: number[] = [];
  for (let x = 0; x < width; x++) {
    let sum = 0,
      weight = 0,
      bottom = -1;
    for (let y = 0; y < height; y++) {
      const a = lower.data[(y * width + x) * 4 + 3];
      sum += y * a;
      weight += a;
      if (eye.data[(y * width + x) * 4 + 3] >= 127) bottom = y;
    }
    if (weight >= 127 && bottom >= 0) offsets.push(bottom - sum / weight);
  }
  if (offsets.length < 4) return lower;
  const dy = Math.round(offsets.sort((a, b) => a - b)[offsets.length >> 1]);
  return dy ? place(lower, { scale: 1, dx: 0, dy }, width, height) : lower;
}

/** The curve y = a + b x + c x² nearest the points, leaving out those far below it. */
function arch(points: { x: number; y: number }[]): (x: number) => number {
  const mid = points.reduce((s, p) => s + p.x, 0) / points.length;
  let kept = points;
  let at = (_: number) => points[0].y;
  for (let round = 0; round < 6; round++) {
    const m = [0, 0, 0, 0, 0],
      v = [0, 0, 0];
    for (const p of kept) {
      const x = p.x - mid;
      for (let k = 0, q = 1; k < 5; k++, q *= x) m[k] += q;
      for (let k = 0, q = 1; k < 3; k++, q *= x) v[k] += q * p.y;
    }
    const det = (a: number[]) =>
      a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6]);
    const full = [m[0], m[1], m[2], m[1], m[2], m[3], m[2], m[3], m[4]];
    const whole = det(full);
    if (!whole) break;
    const [a, b, c] = [0, 1, 2].map((column) => det(full.map((n, i) => (i % 3 === column ? v[(i / 3) | 0] : n))) / whole);
    at = (x: number) => a + b * (x - mid) + c * (x - mid) ** 2;
    // A dark iris joins the lash above it, so only what reaches too far down is doubted.
    const spread = Math.sqrt(kept.reduce((s, p) => s + (p.y - at(p.x)) ** 2, 0) / kept.length);
    const next = points.filter((p) => p.y - at(p.x) <= Math.max(1.5, spread));
    if (next.length < 6) break;
    kept = next;
  }
  return at;
}

/** Darker than this is lash or the deep of an iris, not the lid's shading. */
const INK = 95;

/**
 * Parts an open eye drawn with its lashes on. `cutout` is the eye lifted off its ground, `drawn` the same
 * pixels before that: inside the outline they are used whole, since an eye's white may be its ground.
 * The upper lash takes everything above its lower edge, the lid fold with it, so a blink leaves nothing
 * behind. Returns undefined when no upper lash is found.
 */
export function partLashes(cutout: Raster, drawn: Raster): { upper: Raster; lower?: Raster; eye: Raster; disc?: Mask } | undefined {
  const { width, height } = cutout;
  const ink = alphaMask(cutout, 40);
  const box = maskBounds(keepComponents(ink, (_, n) => n === 0));
  if (!box) return undefined;
  const colour = (i: number) => {
    const k = i * 4;
    const [r, g, b] = [drawn.data[k], drawn.data[k + 1], drawn.data[k + 2]];
    return { light: luminance(drawn.data, k), sat: Math.max(r, g, b) - Math.min(r, g, b) };
  };
  const opening = keepComponents(fillHoles(close(ink, Math.max(1, box.h * 0.06))), (_, n) => n === 0);
  const white = maskFrom(width, height, (i) => opening.data[i] > 0 && colour(i).light > 190 && colour(i).sat < 40);
  const round = irisDisc(fillHoles(subtract(opening, white)), white, box);

  const dark = (x: number, y: number, below: number) => cutout.data[(y * width + x) * 4 + 3] >= 127 && colour(y * width + x).light < below;
  const pale = (x: number, y: number) => y < height && colour(y * width + x).light > 185 && colour(y * width + x).sat < 60;
  const thick = Math.max(2, Math.round(box.h * 0.04));
  const inIris = (x: number) => !!round && Math.abs(x - round.x) < round.r;
  // The lid's lower edge, read beside the iris, where the eye's white begins under the lash (light streaks
  // inside a lash are not white), and carried over the iris as one curve: lash and iris are alike there.
  const edges: { x: number; y: number }[] = [];
  for (let x = box.x; x < box.x + box.w; x++) {
    if (inIris(x)) continue;
    for (let y = box.y, run = 0, lash = false; y < box.y + box.h * 0.75; y++) {
      run = dark(x, y, INK) ? run + 1 : 0;
      lash ||= run >= thick;
      if (lash && pale(x, y) && pale(x, y + 1) && pale(x, y + 2)) {
        edges.push({ x, y: y - 1 });
        break;
      }
    }
  }
  if (edges.length < box.w * 0.15) return undefined;
  const curve = arch(edges);
  const own = new Map(edges.map((p) => [p.x, p.y]));
  // A column that strays from the curve read a light streak in the lash, or a spike.
  const edge = Array.from({ length: width }, (_, x) => {
    const read = own.get(x);
    return read !== undefined && Math.abs(read - curve(x)) <= 2 ? read : curve(x) + 1;
  });
  const above = maskFrom(width, height, (i, x, y) => ink.data[i] > 0 && y <= edge[x]);
  const below = maskFrom(width, height, (_, x, y) => y > edge[x]);

  // Irises are often drawn a little taller than wide, so look up from below for the bottom of its rim.
  const rim = (x: number, y: number) => {
    const k = (y * width + x) * 4;
    return drawn.data[k + 2] > drawn.data[k] + 20 && luminance(drawn.data, k) < 215;
  };
  const bottoms: number[] = [];
  if (round)
    for (let x = Math.ceil(round.x - round.r * 0.15); x <= round.x + round.r * 0.15; x++)
      for (let y = Math.min(height - 1, Math.round(round.y + round.r * 1.15)); y > round.y + round.r * 0.8; y--)
        if (rim(x, y)) {
          bottoms.push(y);
          break;
        }
  const ry = round && Math.max(round.r, (bottoms.sort((a, b) => a - b)[bottoms.length >> 1] ?? 0) - round.y + 0.5);
  /** Within the iris, grown by `spare` pixels. */
  const within = (x: number, y: number, spare: number) => !!round && Math.hypot((x - round.x) / (round.r + spare), (y - round.y) / (ry! + spare)) <= 1;
  // The whole iris, its soft edge included, the part behind the upper lash too.
  const disc = round && maskFrom(width, height, (_, x, y) => within(x, y, 1.2));
  // Within the opening the drawing's own pixels stand, whites and all.
  const eye = createRaster(width, height);
  drawOver(eye, cut(cutout, below));
  drawOver(eye, cut(drawn, and(opening, below)));
  // The lower lash is the ink along the bottom of the eye, outside the iris.
  const inked = (i: number) => cutout.data[i * 4 + 3] >= 40 && (colour(i).light < 215 || colour(i).sat > 45);
  const lash = maskFrom(
    width,
    height,
    (i, x, y) => !!round && below.data[i] > 0 && inked(i) && y > round.y + round.r * 0.55 && !within(x, y, 1.5) && !(within(x, y, 5) && rim(x, y)),
  );
  const lower = area(lash) > box.w * 0.2 ? cut(cutout, lash) : undefined;
  // Nothing of the eye lies under the lash's line. Its spikes hang lower, with the ground between them.
  if (lower) {
    const tops: { x: number; y: number }[] = [];
    for (let x = 0; x < width; x++)
      for (let y = 0; y < height; y++)
        if (lower.data[(y * width + x) * 4 + 3] >= 40) {
          tops.push({ x, y });
          break;
        }
    const line = arch(tops);
    for (let x = 0; x < width; x++)
      for (let y = Math.max(0, Math.round(line(x)) + Math.ceil(thick / 2)); y < height; y++) eye.data[(y * width + x) * 4 + 3] = 0;
  }
  return { upper: cut(cutout, above), lower, eye: lower ? betweenLids(eye, undefined, lower) : eye, disc };
}

/**
 * The iris as a circle: as wide as the runs of colour that have the eye's white on both sides, centred on
 * the rows where it is that wide. Glints inside it are already filled in.
 */
function irisDisc(colour: Mask, white: Mask, box: Rect): { x: number; y: number; r: number } | undefined {
  const { width } = colour;
  const runs: { x: number; y: number; w: number }[] = [];
  for (let y = Math.round(box.y + box.h * 0.35); y < box.y + box.h * 0.85; y++)
    for (let x = box.x, from = -1; x < box.x + box.w; x++) {
      const i = y * width + x;
      if (colour.data[i]) {
        if (from < 0) from = x;
        continue;
      }
      if (from >= 0 && white.data[i] && white.data[y * width + from - 1]) runs.push({ x: (from + x - 1) / 2, y, w: x - from });
      from = -1;
    }
  // The iris sits by the eye's middle. A run much wider than that is lash and iris together, and the few
  // widest of the rest say its width: rows below the centre are narrower.
  const middle = box.x + box.w / 2;
  const central = runs.filter((r) => Math.abs(r.x - middle) < box.w * 0.2 && r.w > box.w * 0.2 && r.w < box.w * 0.65).sort((a, b) => a.w - b.w);
  if (!central.length) return undefined;
  const widest = central[Math.floor(central.length * 0.85)].w;
  const best = central.filter((r) => Math.abs(r.w - widest) <= Math.max(1, widest * 0.04));
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
  return { x: mean(best.map((r) => r.x)), y: mean(best.map((r) => r.y)), r: widest / 2 };
}
