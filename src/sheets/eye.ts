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
  type Rgb,
} from "./raster";

/** The white (filled behind the iris, which covers it at rest) and the iris of one drawn eye. */
export function splitEye(eye: Raster, ids: { white: string; iris: string }): Layer[] {
  const { width, height, data } = eye;
  const solid = alphaMask(eye, 100);
  const white = maskFrom(width, height, (i) => {
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    return solid.data[i] > 0 && Math.max(r, g, b) - Math.min(r, g, b) < 45 && r + g + b > 510;
  });
  const size = Math.sqrt(area(solid));
  const iris = fillHoles(close(keepComponents(subtract(solid, white), (_, n) => n === 0), size * 0.05));
  const shape = fillHoles(close(solid, size * 0.1));
  const tone = medianColor(eye, white) ?? ([245, 242, 245] as Rgb);
  const under = createRaster(width, height);
  for (let i = 0; i < shape.data.length; i++) if (shape.data[i]) under.data.set([...tone, 255], i * 4);
  drawOver(under, cut(eye, subtract(alphaMask(eye, 1), iris)));
  const out: Layer[] = [{ id: ids.white, image: under }];
  if (area(iris) > area(solid) * 0.05) out.push({ id: ids.iris, image: cut(eye, and(iris, alphaMask(eye, 1))) });
  return out;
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
export function partLashes(cutout: Raster, drawn: Raster): { upper: Raster; lower?: Raster; eye: Raster } | undefined {
  const { width, height } = cutout;
  const ink = alphaMask(cutout, 40);
  const stroke = keepComponents(ink, (_, n) => n === 0);
  const box = maskBounds(stroke);
  if (!box) return undefined;
  const dark = (x: number, y: number) => {
    const i = y * width + x;
    return cutout.data[i * 4 + 3] >= 127 && luminance(drawn.data, i * 4) < INK;
  };
  const edges: { x: number; y: number }[] = [];
  const thick = Math.max(2, Math.round(box.h * 0.04));
  for (let x = box.x; x < box.x + box.w; x++)
    for (let y = box.y, run = 0; y < box.y + box.h * 0.6; y++) {
      run = dark(x, y) ? run + 1 : 0;
      if (run >= thick && (y + 1 >= height || !dark(x, y + 1))) {
        edges.push({ x, y });
        break;
      }
    }
  if (edges.length < box.w * 0.3) return undefined;
  const curve = arch(edges);
  const own = new Map(edges.map((p) => [p.x, p.y]));
  const edge = Array.from({ length: width }, (_, x) => Math.min(own.get(x) ?? Infinity, curve(x) + 1));
  const above = maskFrom(width, height, (i, x, y) => ink.data[i] > 0 && y <= edge[x]);
  const below = maskFrom(width, height, (_, x, y) => y > edge[x]);

  // The opening is what the drawing closes round below the lash; there its own pixels stand, whites and all.
  const opening = and(fillHoles(close(ink, Math.max(1, box.h * 0.06))), below);
  const eye = createRaster(width, height);
  drawOver(eye, cut(cutout, below));
  drawOver(eye, cut(drawn, keepComponents(opening, (_, n) => n === 0)));

  const inked = (i: number) => {
    const k = i * 4;
    const [r, g, b] = [drawn.data[k], drawn.data[k + 1], drawn.data[k + 2]];
    return cutout.data[k + 3] >= 40 && (luminance(drawn.data, k) < 215 || Math.max(r, g, b) - Math.min(r, g, b) > 45);
  };
  const body = keepComponents(maskFrom(width, height, (i) => below.data[i] > 0 && opening.data[i] > 0 && inked(i)), (_, n) => n === 0);
  const iris = maskBounds(body);
  // The lower lash is the ink under the eye that is not the iris's own disc.
  const radius = iris ? iris.w / 2 : 0;
  const cx = iris ? iris.x + radius : 0,
    cy = iris ? iris.y + iris.h - radius : 0;
  const lash = maskFrom(width, height, (i, x, y) => !!iris && below.data[i] > 0 && inked(i) && y > cy + radius * 0.35 && Math.hypot(x - cx, y - cy) > radius + 0.5);
  const lower = area(lash) > box.w * 0.2 ? cut(cutout, lash) : undefined;
  return { upper: cut(cutout, above), lower, eye: lower ? cut(eye, subtract(alphaMask(eye, 1), alphaMask(lower, 127))) : eye };
}
