/** Cutting a picture, or a drawing made on a plain ground, out of its background. */
import { luminance,
  alphaMask,
  area,
  colorDistance,
  components,
  createMask,
  createRaster,
  distanceTo,
  erode,
  invert,
  keepComponents,
  type Mask,
  type Raster,
  type Rgb,
} from "./raster";

/** Grounds the image model is asked to draw on; the one least like the figure keys best. */
export const GROUNDS = {
  white: [255, 255, 255],
  green: [40, 120, 60],
  magenta: [220, 30, 200],
  grey: [128, 128, 128],
} as const satisfies Record<string, Rgb>;
export type GroundName = keyof typeof GROUNDS;

const KEY_TOLERANCE = 34;

/** The ground with the fewest figure pixels near its colour; `prefer` wins when it is nearly as good. */
export function pickGround(figure: Raster, prefer: GroundName = "white"): GroundName {
  const share = (c: Rgb) => {
    let near = 0,
      n = 0;
    for (let i = 0; i < figure.data.length; i += 16) {
      if (figure.data[i + 3] <= 200) continue;
      n++;
      if (colorDistance(figure.data, i, c) < KEY_TOLERANCE * 1.6) near++;
    }
    return n ? near / n : 0;
  };
  const best = (Object.keys(GROUNDS) as GroundName[])
    .filter((g) => g !== "grey")
    .map((g) => ({ g, s: share(GROUNDS[g]) }))
    .sort((a, b) => a.s - b.s);
  const wanted = best.find((b) => b.g === prefer);
  return wanted && wanted.s <= best[0].s + 0.01 ? prefer : best[0].g;
}

/** Median colour of the outermost pixels: the ground the model really drew. */
export function borderColor(r: Raster): Rgb {
  const samples: number[][] = [[], [], []];
  const take = (x: number, y: number) => {
    const i = (y * r.width + x) * 4;
    for (let c = 0; c < 3; c++) samples[c].push(r.data[i + c]);
  };
  for (let x = 0; x < r.width; x += 2) (take(x, 0), take(x, r.height - 1));
  for (let y = 0; y < r.height; y += 2) (take(0, y), take(r.width - 1, y));
  return samples.map((s) => s.sort((a, b) => a - b)[s.length >> 1]) as Rgb;
}

export interface Keyed {
  image: Raster;
  ground: Rgb;
}

/**
 * Removes a plain ground: what is near its colour and reachable from the border (for a coloured
 * ground also the enclosed gaps), specks dropped, and the rim recoloured from just inside.
 */
export function keyOut(r: Raster, tolerance = KEY_TOLERANCE): Keyed {
  const { width: w, height: h } = r;
  const ground = borderColor(r);
  const near = createMask(w, h);
  for (let i = 0; i < w * h; i++) if (colorDistance(r.data, i * 4, ground) < tolerance) near.data[i] = 255;
  const coloured = Math.max(...ground) - Math.min(...ground) > 60;
  const bg = keepComponents(near, (c) => {
    const b = c.bounds;
    const border = b.x === 0 || b.y === 0 || b.x + b.w === w || b.y + b.h === h;
    return border || (coloured && c.size > 30);
  });
  let solid = invert(bg);
  const minSpeck = Math.max(60, w * h * 0.0001);
  solid = keepComponents(solid, (c) => c.size >= minSpeck);
  return { image: recolourRim(r, solid, ground), ground };
}

/** Alpha from `solid` with a one-pixel soft edge; edge pixels that carry the ground colour take the inside's. */
export function recolourRim(r: Raster, solid: Mask, ground: Rgb): Raster {
  const { width: w, height: h } = r;
  const core = erode(solid, 2);
  const inward = nearestIndex(core);
  const soft = erode(solid, 1);
  const out = createRaster(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!solid.data[i]) continue;
      let from = i;
      if (!core.data[i]) {
        const j = inward[i];
        // Only pixels that look more like the ground than the inside does were tinted by it.
        if (j >= 0 && colorDistance(r.data, i * 4, ground) < colorDistance(r.data, j * 4, ground) - 12) from = j;
      }
      out.data.set(r.data.subarray(from * 4, from * 4 + 3), i * 4);
      let sum = 0,
        n = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx,
            yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          sum += soft.data[yy * w + xx];
          n++;
        }
      out.data[i * 4 + 3] = soft.data[i] ? Math.max(160, sum / n) : sum / n;
    }
  return out;
}

/** For each pixel, the index of the nearest pixel inside `m` (-1 when `m` is empty), within 8 pixels. */
function nearestIndex(m: Mask): Int32Array {
  const { width: w, height: h } = m;
  const out = new Int32Array(w * h).fill(-1);
  let frontier: number[] = [];
  for (let i = 0; i < out.length; i++)
    if (m.data[i]) {
      out[i] = i;
      frontier.push(i);
    }
  for (let ring = 0; ring < 8 && frontier.length; ring++) {
    const next: number[] = [];
    for (const i of frontier) {
      const x = i % w,
        y = (i - x) / w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1])
        if (j >= 0 && out[j] < 0) {
          out[j] = out[i];
          next.push(j);
        }
    }
    frontier = next;
  }
  return out;
}

/**
 * The input picture as a cut-out: its own transparency when it has some, else the plain background
 * keyed away. Loose specks far smaller than the figure are dropped.
 */
export function cutOut(input: Raster): Raster {
  let transparent = 0;
  for (let i = 3; i < input.data.length; i += 4) if (input.data[i] < 16) transparent++;
  const image = transparent > input.width * input.height * 0.02 ? input : keyOut(input, 22).image;
  const solid = alphaMask(image, 8);
  const { list } = components(solid);
  if (!list.length) throw new Error("그림에서 인물을 찾지 못했습니다. 단색이나 투명 배경의 그림을 넣어 주세요.");
  const kept = keepComponents(solid, (c) => c.size >= list[0].size * 0.002);
  const out = createRaster(input.width, input.height);
  for (let i = 0; i < kept.data.length; i++)
    if (kept.data[i]) out.data.set(image.data.subarray(i * 4, i * 4 + 4), i * 4);
  return out;
}

/** True when the figure reaches the picture's edge on a side other than the bottom (it is cut off). */
export function touchesTopOrSides(figure: Raster): boolean {
  const m = alphaMask(figure);
  const { width: w, height: h } = m;
  let n = 0;
  for (let x = 0; x < w; x++) if (m.data[x]) n++;
  for (let y = 0; y < h; y++) n += (m.data[y * w] ? 1 : 0) + (m.data[y * w + w - 1] ? 1 : 0);
  return n > Math.sqrt(area(m)) * 0.1;
}

export { distanceTo };

/**
 * Removes a pale sticker edge left outside a figure's own outline: light pixels near the background
 * that have the dark line further in.
 */
export function removeRim(figure: Raster, g: number): Raster {
  const { width, height, data } = figure;
  const outside = createMask(width, height);
  for (let i = 0; i < outside.data.length; i++) if (data[i * 4 + 3] <= 40) outside.data[i] = 255;
  const depth = distanceTo(outside);
  const reach = Math.max(3, Math.round(g * 0.05));
  const lum = (i: number) => luminance(data, i * 4);
  const out = { width, height, data: data.slice() };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!depth[i] || depth[i] > reach || lum(i) < 170) continue;
      // Walk inward, toward greater depth, looking for the line.
      let j = i;
      for (let step = 0; step < reach * 2; step++) {
        const jx = j % width,
          jy = (j - jx) / width;
        let next = j;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = jx + dx,
              yy = jy + dy;
            if (xx >= 0 && yy >= 0 && xx < width && yy < height && depth[yy * width + xx] > depth[next]) next = yy * width + xx;
          }
        if (next === j) break;
        j = next;
        if (lum(j) < 120) {
          out.data[i * 4 + 3] = 0;
          break;
        }
      }
    }
  return out;
}
