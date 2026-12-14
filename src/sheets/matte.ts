/**
 * Lifting a part off what it was drawn on. Nothing is painted here: a pixel's colour is only separated
 * from the known background (a flat sheet colour, or the smooth skin around a boxed part).
 */
import { createRaster, distanceTo, components, maskFrom, type Mask, type Raster, type Rgb } from "./raster";

/** Colour distance within which a pixel counts as the flat background. */
const NEAR = 60;
/** On a key colour only this close: a faint blush is within NEAR of it, and unmixing gives its alpha. */
const NEAR_KEY = 24;
/** Within this a pixel is the flat background itself, and a patch this large of it is a gap. */
const FLAT = 5;
const GAP = 24;
/** Key colour showing through by more than this is a see-through stroke, not shading. */
const CAST = 40;
/** How far in from the background an edge pixel can still be mixed with it. */
const RIM = 3;
/** How much more of the key's channel than its surroundings makes a pixel a speck, and the least worth looking at. */
const SPECK = 14;
const SPECK_FLOOR = -20;

const distanceRgb = (d: Uint8ClampedArray, k: number, c: Rgb) => Math.hypot(d[k] - c[0], d[k + 1] - c[1], d[k + 2] - c[2]);

/** Is the colour a saturated key colour (green, magenta, blue) rather than white or grey? */
const isKey = (c: Rgb) => Math.max(...c) - Math.min(...c) > 120;

/**
 * Removes a flat background. A key colour goes everywhere (the character does not contain it, so gaps
 * between strands clear too). On white or grey only what connects to the picture's edge goes, unless
 * `everywhere`, so eye whites and highlights survive; with `gaps`, enclosed patches of exactly the
 * background go too (white between strands of hair). Edge pixels are un-mixed from the background and
 * key spill is taken out of them.
 */
export function keyFlat(source: Raster, background: Rgb, { everywhere = isKey(background), gaps = false } = {}): Raster {
  const { width, height, data } = source;
  const key = isKey(background);
  const near = maskFrom(width, height, (i) => data[i * 4 + 3] < 128 || distanceRgb(data, i * 4, background) < (key ? NEAR_KEY : NEAR));
  let back = near;
  if (!everywhere) {
    const { labels, list } = components(near);
    const outside = new Set(
      list.filter((c) => c.bounds.x === 0 || c.bounds.y === 0 || c.bounds.x + c.bounds.w === width || c.bounds.y + c.bounds.h === height).map((c) => c.label),
    );
    if (gaps) {
      const flat = components(maskFrom(width, height, (i) => distanceRgb(data, i * 4, background) < FLAT));
      for (const c of flat.list)
        if (c.size >= GAP) {
          // The whole soft-edged patch around the flat one.
          const at = flat.labels.indexOf(c.label);
          if (at >= 0) outside.add(labels[at]);
        }
    }
    back = maskFrom(width, height, (i) => outside.has(labels[i]));
  }
  const solid: Mask = { width, height, data: back.data.map((v) => 255 - v) };
  const depth = distanceTo(back);
  const out = createRaster(width, height);
  // The colour of the part's inside near each edge pixel: what the mix is solved against.
  const inside = (i: number): number => {
    let at = i,
      best = depth[i];
    for (let step = 0; step < RIM; step++) {
      let next = at;
      for (const j of [at - 1, at + 1, at - width, at + width]) {
        if (j < 0 || j >= solid.data.length || !solid.data[j] || depth[j] <= best) continue;
        best = depth[j];
        next = j;
      }
      if (next === at) break;
      at = next;
    }
    return at;
  };
  const purest = (i: number): number => {
    const x = i % width,
      y = (i - x) / width;
    let least = 255;
    for (let yy = Math.max(0, y - RIM); yy <= Math.min(height - 1, y + RIM); yy++)
      for (let xx = Math.max(0, x - RIM); xx <= Math.min(width - 1, x + RIM); xx++) {
        const j = yy * width + xx;
        if (solid.data[j]) least = Math.min(least, keyExcess([data[j * 4], data[j * 4 + 1], data[j * 4 + 2]], background));
      }
    return least;
  };
  for (let i = 0; i < back.data.length; i++) {
    const k = i * 4;
    if (!solid.data[i]) continue;
    let r = data[k],
      g = data[k + 1],
      b = data[k + 2],
      a = data[k + 3] / 255;
    if (key) {
      // The character has none of the key colour, so how much of it shows says how much is background,
      // also on strokes too thin to have an inside. Away from the edge only a clear cast counts.
      const excess = keyExcess([r, g, b], background);
      // The strongest pixels next to it say where the drawing's green (say) normally lies: blue hair sits
      // well under its blue, and must come back to that rather than to teal. A thin stroke has no inside,
      // so they are looked for around the pixel, not inwards from it.
      const own = depth[i] <= RIM ? Math.min(0, purest(i)) : 0;
      if (excess > (depth[i] <= RIM ? own : CAST)) {
        const full = keyExcess(background, background);
        // With nothing to go by, a warm colour (blush, lip shine) had as little green as its blue.
        const warm = !own && warmUnder([r, g, b], background);
        const share = warm ? Math.max(0, 1 - (g - b) / full) : Math.max(0, Math.min(1, (full - excess) / (full - own)));
        a *= share;
        if (share > 0.05) {
          r = (r - (1 - share) * background[0]) / share;
          g = (g - (1 - share) * background[1]) / share;
          b = (b - (1 - share) * background[2]) / share;
        }
      }
      if (depth[i] <= RIM || excess > CAST) [r, g, b] = despill([r, g, b], background, own);
    } else if (depth[i] <= RIM) {
      const f = inside(i) * 4;
      const span = [data[f] - background[0], data[f + 1] - background[1], data[f + 2] - background[2]];
      const length = span[0] ** 2 + span[1] ** 2 + span[2] ** 2;
      if (length > NEAR ** 2) {
        const mix = ((r - background[0]) * span[0] + (g - background[1]) * span[1] + (b - background[2]) * span[2]) / length;
        const share = Math.max(0, Math.min(1, mix));
        // A drawn line can be darker than what is inside it: only paler-than-inside pixels are mixes.
        if (share < 0.98) {
          a *= share;
          if (share > 0.05) {
            r = (r - (1 - share) * background[0]) / share;
            g = (g - (1 - share) * background[1]) / share;
            b = (b - (1 - share) * background[2]) / share;
          }
        }
      }
    }
    out.data.set([r, g, b, a * 255], k);
  }
  return key ? unspeckled(out, background) : out;
}

/**
 * A pixel or two of key colour can sit enclosed in the drawing, too deep to be read as an edge. A pixel
 * that shows clearly more of the key's channel than most around it is held to theirs.
 */
function unspeckled(image: Raster, key: Rgb): Raster {
  const { width, height, data } = image;
  const excess = new Float32Array(width * height);
  for (let i = 0; i < excess.length; i++) if (data[i * 4 + 3]) excess[i] = keyExcess([data[i * 4], data[i * 4 + 1], data[i * 4 + 2]], key);
  const strong = key.map((v) => v > 128);
  const out = { ...image, data: data.slice() };
  const around: number[] = [];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      // Nothing under this can stick out of anything by enough to matter.
      if (!data[i * 4 + 3] || excess[i] <= SPECK_FLOOR) continue;
      around.length = 0;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(height - 1, y + 2); yy++)
        for (let xx = Math.max(0, x - 2); xx <= Math.min(width - 1, x + 2); xx++) if (data[(yy * width + xx) * 4 + 3]) around.push(excess[yy * width + xx]);
      const over = excess[i] - around.sort((a, b) => a - b)[around.length >> 1];
      if (over > SPECK) for (let c = 0; c < 3; c++) if (strong[c]) out.data[i * 4 + c] -= over;
    }
  return out;
}

/** How far the key colour's strong channels stick out over the others. */
export function keyExcess(c: Rgb, key: Rgb): number {
  const strong = key.map((v) => v > 128);
  return Math.min(...c.filter((_, i) => strong[i])) - Math.max(...c.filter((_, i) => !strong[i]));
}

/** A green screen over a colour that is red more than blue, but not yellow or orange. */
const warmUnder = ([r, , b]: Rgb, key: Rgb) => key[1] > 128 && key[0] <= 128 && key[2] <= 128 && r >= b && r - b < 100;

/** Holds the key colour's strong channels down to the others (less `own`, what is normal for the drawing). */
function despill(c: Rgb, key: Rgb, own = 0): Rgb {
  const strong = key.map((v) => v > 128);
  const rest = c.filter((_, i) => !strong[i]);
  // With nothing to go by, green over a cool colour (blue hair) belongs between its red and blue, over a
  // warm one (blush, skin) with its blue, and over a strong yellow or orange just under its red.
  const most = own ? Math.max(...rest) : warmUnder(c, key) ? c[2] : rest.length === 2 && rest[0] < rest[1] ? (rest[0] + rest[1]) / 2 : Math.max(...rest);
  const excess = Math.min(...c.filter((_, i) => strong[i])) - most - own;
  if (excess <= 0) return c;
  return c.map((v, i) => (strong[i] ? v - excess : v)) as Rgb;
}

/** The picture with anything that crosses the box's border painted out of the reading of the ground. */
function bareBorder({ width, height, data }: Raster): Uint8ClampedArray {
  const border: number[] = [];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x += y === 0 || y === height - 1 ? 1 : Math.max(1, width - 1)) border.push(y * width + x);
  const ground = [0, 1, 2].map((c) => border.map((i) => data[i * 4 + c]).sort((a, b) => a - b)[border.length >> 1]) as Rgb;
  const out = data.slice();
  for (const i of border) if (distanceRgb(data, i * 4, ground) > 80) out.set(ground, i * 4);
  return out;
}

/** The smooth continuation of the box's border across its inside (a membrane stretched over it). */
function stretched(source: Raster): Float32Array {
  const { width, height } = source;
  const data = bareBorder(source);
  const out = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 3; c++) {
        const at = (xx: number, yy: number) => data[(yy * width + xx) * 4 + c];
        const u = x / Math.max(1, width - 1),
          v = y / Math.max(1, height - 1);
        // Start from the four sides' blend, so the relaxation has little left to do.
        out[(y * width + x) * 3 + c] = (at(0, y) * (1 - u) + at(width - 1, y) * u + at(x, 0) * (1 - v) + at(x, height - 1) * v) / 2;
      }
  const border = (x: number, y: number) => x === 0 || y === 0 || x === width - 1 || y === height - 1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (border(x, y)) for (let c = 0; c < 3; c++) out[(y * width + x) * 3 + c] = data[(y * width + x) * 4 + c];
  const rounds = Math.min(600, Math.max(width, height) * 2);
  for (let n = 0; n < rounds; n++)
    for (let y = 1; y < height - 1; y++)
      for (let x = 1; x < width - 1; x++)
        for (let c = 0; c < 3; c++) {
          const i = (y * width + x) * 3 + c;
          const mean = (out[i - 3] + out[i + 3] + out[i - width * 3] + out[i + width * 3]) / 4;
          out[i] += 1.9 * (mean - out[i]);
        }
  return out;
}

/**
 * Cuts what a box holds off the skin (or any smooth ground) around it. The box's border must be on the
 * ground. Pixels that differ clearly stay as drawn; faint ones keep the share of them that is not skin.
 * Marks that touch the box's border belong to something else and are left out.
 */
export function keyLocal(box: Raster, floor = 9, strong = 55): Raster {
  const { width, height, data } = box;
  const under = stretched(box);
  const out = createRaster(width, height);
  const alpha = new Float32Array(width * height);
  for (let i = 0; i < alpha.length; i++) {
    let diff = 0,
      need = 0;
    for (let c = 0; c < 3; c++) {
      const v = data[i * 4 + c],
        u = under[i * 3 + c];
      const d = Math.abs(v - u);
      diff = Math.max(diff, d);
      // Near white or black there is little room left, and faint noise would read as solid.
      need = Math.max(need, v > u ? (v - u) / Math.max(70, 255 - u) : (u - v) / Math.max(70, u));
    }
    let a = Math.max(0, Math.min(1, (diff - floor) / (strong - floor)));
    if (diff > floor) a = Math.max(a, Math.min(1, need));
    alpha[i] = a * (data[i * 4 + 3] / 255);
  }
  const { labels, list } = components(maskFrom(width, height, (i) => alpha[i] > 0.06));
  const whole = width * height;
  const kept = new Set(
    list
      .filter((c) => c.bounds.x > 0 && c.bounds.y > 0 && c.bounds.x + c.bounds.w < width && c.bounds.y + c.bounds.h < height && c.size > Math.max(6, whole * 0.0008))
      .map((c) => c.label),
  );
  for (let i = 0; i < alpha.length; i++) {
    if (!kept.has(labels[i])) continue;
    const a = alpha[i];
    for (let c = 0; c < 3; c++) out.data[i * 4 + c] = (data[i * 4 + c] - (1 - a) * under[i * 3 + c]) / a;
    out.data[i * 4 + 3] = a * 255;
  }
  return out;
}
