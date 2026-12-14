/**
 * Drawings and visible layers → parts the engine knows, bottom to top. Every region comes from the
 * face points (in eye distances) and from masks of these pictures, never from fixed coordinates.
 *
 * Whatever a turn can uncover is ONE drawing from edge to edge: the body, the rear hair and the face.
 * The original's pixels are used for what rides on top (front hair, features, worn things) and, on the
 * body, only far from any hair.
 */
import type { Face } from "./face";
import { removeRim } from "./cutout";
import { drawMouth } from "./mouth";
import { bendTo, smileBaseline } from "./smile";
import { warpOnto } from "./warp";
import {
  alphaMask,
  and,
  area,
  close,
  colorDistance,
  components,
  createMask,
  createRaster,
  cut,
  dilate,
  distanceTo,
  drawOver,
  ellipseMask,
  erode,
  fillHoles,
  invert,
  keepComponents,
  luminance,
  maskBounds,
  maskFrom,
  medianColor,
  open as morphOpen,
  or,
  polygonMask,
  subtract,
  type Mask,
  type Pt,
  type Raster,
  type Rgb,
} from "./raster";

export interface Drawings {
  /** Body without hair and headwear (head bald). */
  body: Raster;
  /** The same without arms. */
  torso?: Raster;
  arms?: Raster;
  /** Bald face without eyes, brows and mouth. */
  bare: Raster;
  /** The hair seen from behind, fitted to the hair's outline. */
  rear?: Raster;
  closed?: Raster;
}

export interface Layer {
  /** flat2rig part id. */
  id: string;
  image: Raster;
  /** Shown only in some state (closed eyes, open mouth): the engine hides it at rest. */
  state?: boolean;
}

export interface Assembly {
  layers: Layer[];
  /** What could not be built and why, in the user's words. */
  notes: string[];
}

type Side = "L" | "R";
const SIDES: Side[] = ["R", "L"];

export interface AssembleInput {
  figure: Raster;
  face: Face;
  /** Visible head pieces of the original by Ming tag. */
  split: Map<string, Raster>;
  drawings: Drawings;
}

const scalePoints = (pts: readonly Pt[], centre: Pt, factor: number): Pt[] =>
  pts.map((p) => ({ x: centre.x + (p.x - centre.x) * factor, y: centre.y + (p.y - centre.y) * factor }));

const centroid = (pts: readonly Pt[]): Pt => ({
  x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
  y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
});

/** The opening of one eye, from its outline points (sorted around their middle). */
export function eyeOpening(face: Face, side: Side, grow = 1): Pt[] {
  const rim = side === "L" ? face.rimL : face.rimR;
  const c = centroid(rim);
  return scalePoints(
    [...rim].sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x)),
    c,
    grow,
  );
}

/** Figure pixels (the original's own) inside a mask. */
const original = (figure: Raster, m: Mask) => cut(figure, m);

/** Removes pieces smaller than a fraction of the eye distance squared. */
export function dropIslands(r: Raster, g: number, share = 0.012): Raster {
  const m = alphaMask(r, 8);
  const kept = keepComponents(m, (c) => c.size >= g * g * share);
  const out = createRaster(r.width, r.height);
  for (let i = 0; i < kept.data.length; i++) if (kept.data[i]) out.data.set(r.data.subarray(i * 4, i * 4 + 4), i * 4);
  return out;
}

/** Colour of skin: the face layer's, or the pixels below the eyes. */
export function skinColor(input: Pick<AssembleInput, "figure" | "face" | "split">): Rgb {
  const { figure, face, split } = input;
  const layer = split.get("face");
  const cheeks = or(
    ellipseMask(figure.width, figure.height, { x: face.eyeL.x, y: face.eyeL.y + face.g * 0.45 }, face.g * 0.18, face.g * 0.12),
    ellipseMask(figure.width, figure.height, { x: face.eyeR.x, y: face.eyeR.y + face.g * 0.45 }, face.g * 0.18, face.g * 0.12),
  );
  return medianColor(figure, cheeks) ?? (layer && medianColor(layer)) ?? [240, 215, 205];
}

const where = (r: Raster, test: (i: number, x: number, y: number) => boolean): Mask => {
  const d = r.data;
  return maskFrom(r.width, r.height, (i, x, y) => d[i * 4 + 3] > 8 && test(i * 4, x, y));
};

/** The bald head above and inside the jaw line: the face part, with the forehead under the hair. */
export function faceRegion(face: Face, width: number, height: number): Mask {
  const { jaw, g, chin } = face;
  // Grown a little so the outline drawn on the jaw is included.
  const out = scalePoints(jaw, face.mid, 1.07);
  const first = out[0],
    last = out[out.length - 1];
  return polygonMask(width, height, [
    { x: first.x - g * 1.2, y: 0 },
    { x: first.x - g * 1.2, y: first.y },
    ...out,
    { x: last.x + g * 1.2, y: last.y },
    { x: last.x + g * 1.2, y: 0 },
  ].map((p) => ({ x: p.x, y: Math.min(p.y, chin.y + g * 0.12) })));
}

/**
 * The face ends under the front hair without its outline (only jaw and cheeks keep the line), and ears
 * the original does not show are left out so they cannot appear beside the side locks on a turn.
 */
function facePart(input: AssembleInput): Raster {
  const { drawings, face, figure } = input;
  const { g, mid, jaw } = face;
  const { width, height } = figure;
  const skin = skinColor(input);
  const head = and(alphaMask(drawings.bare, 8), faceRegion(face, width, height));
  const whole = fillHoles(keepComponents(head, (_, i) => i === 0));
  const half = Math.max(mid.x - jaw[0].x, jaw[jaw.length - 1].x - mid.x) * 1.05;
  const jawTop = Math.min(jaw[0].y, jaw[jaw.length - 1].y);
  const ears = maskFrom(width, height, (i, x, y) => {
    if (Math.abs(x - mid.x) <= half || y < face.eyeL.y - g * 0.35 || y > face.mouth.y) return false;
    return colorDistance(figure.data, i * 4, skin) > 40 || figure.data[i * 4 + 3] < 128;
  });
  const inset = erode(whole, g * 0.055);
  const shaped = maskFrom(width, height, (i, _, y) => (y < jawTop - g * 0.1 ? inset.data[i] > 0 : whole.data[i] > 0));
  const image = cut(drawings.bare, subtract(shaped, ears));
  // What is left of an ear's lines at the side of the face, under hair, becomes plain skin.
  const core = erode(whole, g * 0.06);
  for (let y = Math.round(face.eyeL.y - g * 0.35); y < face.mouth.y; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        k = i * 4;
      if (Math.abs(x - mid.x) <= half * 0.85 || !core.data[i] || !image.data[k + 3]) continue;
      if (luminance(image.data, k) < 210 && colorDistance(figure.data, k, skin) > 40) image.data.set(skin, k);
    }
  return image;
}

/** Neck skin of the body drawing: what is skin-coloured and reaches up under the chin. */
export function neckMask(body: Raster, face: Face, skin: Rgb): Mask {
  const { g, chin } = face;
  const skinLike = where(body, (i, x, y) => colorDistance(body.data, i, skin) < 48 && y > chin.y - g * 0.5 && Math.abs(x - chin.x) < g * 1.6);
  const column = ellipseMask(body.width, body.height, { x: chin.x, y: chin.y + g * 0.15 }, g * 0.45, g * 0.45);
  const { labels, list } = components(skinLike);
  const wanted = new Set<number>();
  for (let i = 0; i < labels.length; i++) if (labels[i] && column.data[i]) wanted.add(labels[i]);
  const big = new Set(list.filter((c) => wanted.has(c.label) && c.size > g * g * 0.02).map((c) => c.label));
  const neck = maskFrom(body.width, body.height, (i) => big.has(labels[i]));
  // The thin lines inside the neck (jaw shadow, collar bones) belong to it.
  return and(fillHoles(close(neck, g * 0.04)), alphaMask(body, 8));
}

/** The two arms of the arms-only drawing: the largest piece on each side. */
export function armMasks(arms: Raster, face: Face): Partial<Record<Side, Mask>> {
  const { g, mid, chin } = face;
  const { labels, list } = components(alphaMask(arms, 8));
  const out: Partial<Record<Side, Mask>> = {};
  for (const side of SIDES) {
    const hit = list.find(
      (c) =>
        (side === "L" ? c.cx > mid.x + g * 0.4 : c.cx < mid.x - g * 0.4) &&
        c.cy > chin.y &&
        c.size > g * g * 0.6 &&
        c.bounds.h > g,
    );
    if (hit) out[side] = maskFrom(arms.width, arms.height, (i) => labels[i] === hit.label);
  }
  return out;
}

function bodyParts(input: AssembleInput, notes: string[]): Layer[] {
  const { drawings, face, figure } = input;
  const skin = skinColor(input);
  const arms = drawings.arms && drawings.torso ? armMasks(drawings.arms, face) : {};
  const armed = arms.L && arms.R;
  const trunk = armed ? drawings.torso! : drawings.body;
  if (!armed) notes.push("팔을 몸에서 분리하지 못해 팔 움직임 없이 몸통 한 장으로 만들었습니다.");

  const below = maskFrom(figure.width, figure.height, (_, __, y) => y > face.chin.y - face.g * 0.35);
  const neck = neckMask(trunk, face, skin);
  // Under the jaw the neck continues up behind the face, so a turned head never shows a gap there.
  const neckImage = cut(trunk, neck);
  const stub = and(
    and(alphaMask(drawings.bare, 8), ellipseMask(figure.width, figure.height, { x: face.chin.x, y: face.chin.y }, face.g * 0.42, face.g * 0.5)),
    maskFrom(figure.width, figure.height, (_, __, y) => y < face.chin.y - face.g * 0.1),
  );
  const under = cut(drawings.bare, subtract(stub, neck));
  // The drawing's own jaw line and shadow close what the skin colour left out under the chin.
  const beside = and(dilate(neck, face.g * 0.06), maskFrom(figure.width, figure.height, (_, __, y) => y < face.chin.y + face.g * 0.3));
  drawOver(under, cut(trunk, and(beside, alphaMask(trunk, 8))));
  drawOver(under, neckImage);
  const shade = medianColor(neckImage) ?? skin;
  const light = (r: number, gr: number, b: number) => 0.299 * r + 0.587 * gr + 0.114 * b;
  for (let y = Math.round(face.chin.y - face.g * 0.4); y < face.chin.y + face.g * 0.15; y++)
    for (let x = Math.round(face.chin.x - face.g * 0.5); x < face.chin.x + face.g * 0.5; x++) {
      const k = (y * figure.width + x) * 4;
      if (under.data[k + 3] && light(under.data[k], under.data[k + 1], under.data[k + 2]) > light(...shade) + 6) under.data.set(shade, k);
    }

  // The bald head of the drawing is not clothing: everything above the neckline that is not neck goes.
  const headOnly = and(
    alphaMask(trunk, 8),
    or(
      dilate(faceRegion(face, figure.width, figure.height), face.g * 0.08),
      maskFrom(figure.width, figure.height, (_, __, y) => y < face.chin.y - face.g * 0.35),
    ),
  );
  const clothes = subtract(subtract(and(alphaMask(trunk, 8), below), neck), headOnly);
  const out: Layer[] = [
    { id: "neck", image: dropIslands(under, face.g) },
    { id: "clothes", image: dropIslands(cut(trunk, clothes), face.g, 0.05) },
  ];
  if (armed) for (const side of SIDES) out.push({ id: `arm_${side}`, image: cut(drawings.arms!, arms[side]!) });
  return out;
}

/** A small set of the hair's own colours, from the split's hair layers. */
function hairColors(split: Map<string, Raster>): Rgb[] {
  const counts = new Map<number, { n: number; sum: [number, number, number] }>();
  for (const tag of ["front hair", "back hair"]) {
    const layer = split.get(tag);
    if (!layer) continue;
    for (let i = 0; i < layer.data.length; i += 4) {
      if (layer.data[i + 3] < 220) continue;
      const [r, g, b] = [layer.data[i], layer.data[i + 1], layer.data[i + 2]];
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const bin = counts.get(key) ?? { n: 0, sum: [0, 0, 0] };
      bin.n++;
      bin.sum[0] += r;
      bin.sum[1] += g;
      bin.sum[2] += b;
      counts.set(key, bin);
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 24)
    .map((c) => c.sum.map((v) => v / c.n) as Rgb);
}

export const hairLike = (r: Raster, i: number, colors: readonly Rgb[]) => colors.some((c) => colorDistance(r.data, i, c) < 30);

/** True when the picture around this pixel differs from the drawing (a line shifted by a pixel does not). */
function uncovered(figure: Raster, drawing: Raster, x: number, y: number, step: number): boolean {
  const i = (y * figure.width + x) * 4;
  for (let dy = -step; dy <= step; dy += step)
    for (let dx = -step; dx <= step; dx += step) {
      const xx = x + dx,
        yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= figure.width || yy >= figure.height) continue;
      const k = (yy * figure.width + xx) * 4;
      const gap = Math.hypot(
        figure.data[i] - drawing.data[k],
        figure.data[i + 1] - drawing.data[k + 1],
        figure.data[i + 2] - drawing.data[k + 2],
      );
      if (gap < 24) return false;
    }
  return true;
}

/** Pieces of `m` that reach the hair the split found. */
function joinedTo(m: Mask, seed: Mask, g: number): Mask {
  const near = dilate(seed, g * 0.12);
  const { labels, list } = components(m);
  const keep = new Uint8Array(list.length + 1);
  for (let i = 0; i < labels.length; i++) if (labels[i] && near.data[i]) keep[labels[i]] = 1;
  return { ...m, data: Uint8Array.from(labels, (l) => (keep[l] ? 255 : 0)) };
}

/**
 * Where the original is hair in front of the body. Over clothes a pixel counts only when the layer
 * split saw a strand there or it belongs to a wide lock: losing a thin strand is harmless (the whole
 * body lies under it), taking cloth along is not. `rear` is the hair seen beside and behind it.
 */
export function hairMasks(input: Pick<AssembleInput, "figure" | "face" | "split"> & { drawings: Pick<Drawings, "body"> }): {
  front: Mask;
  rear: Mask;
} {
  const { figure, face, split, drawings } = input;
  const { g } = face;
  const { width, height } = figure;
  const colors = hairColors(split);
  const layer = (tag: string) => {
    const r = split.get(tag);
    return r ? alphaMask(r, 60) : createMask(width, height);
  };
  const seen = layer("front hair");
  const all = or(seen, layer("back hair"));
  const body = drawings.body;
  const bodySolid = alphaMask(body, 127);
  const step = Math.max(1, Math.round(g * 0.022));
  const eyes = or(polygonMask(width, height, eyeOpening(face, "L", 1.25)), polygonMask(width, height, eyeOpening(face, "R", 1.25)));
  const lips = ellipseMask(width, height, face.mouth, g * 0.34, g * 0.2);
  const skin = skinColor(input);

  const differs = maskFrom(width, height, (i, x, y) => figure.data[i * 4 + 3] > 8 && uncovered(figure, body, x, y, step));
  const coloured = maskFrom(width, height, (i) => figure.data[i * 4 + 3] > 8 && hairLike(figure, i * 4, colors));
  // Eyes and lips differ from a bald head too, and irises can be hair-coloured: trust only the split there.
  const brows = SIDES.map((side) =>
    polygonMask(width, height, eyeOpening(face, side, 1.5).map((p) => ({ x: p.x, y: p.y - g * 0.34 }))),
  ).reduce(or);
  const features = subtract(or(or(eyes, lips), brows), seen);
  const cloth = dilate(
    maskFrom(width, height, (i) => bodySolid.data[i] > 0 && colorDistance(body.data, i * 4, skin) >= 30),
    g * 0.04,
  );
  const open = invert(cloth);
  const strand = and(coloured, differs);
  const onOpen = and(open, or(strand, and(seen, coloured)));
  const onCloth = and(cloth, and(strand, dilate(seen, g * 0.012)));
  // A lock the split did not see (below its crop) is far wider than any fold or neckline.
  const wide = and(morphOpen(and(cloth, strand), g * 0.035), strand);
  // What the split itself saw in front needs no second opinion, so its locks stay whole on the clothes.
  const certain = and(erode(seen, g * 0.012), coloured);
  // Lashes reach above the eye's opening.
  const lashes = SIDES.map((side) =>
    polygonMask(width, height, eyeOpening(face, side, 1.6).map((p) => ({ x: p.x, y: p.y - g * 0.08 }))),
  ).reduce(or);
  const core = subtract(subtract(or(or(or(onOpen, onCloth), wide), certain), features), subtract(lashes, seen));
  // The strands' own drawn lines are darker than the hair: take what differs right beside it.
  const dark = maskFrom(width, height, (i) => luminance(figure.data, i * 4) < 150);
  const lines = and(and(dilate(core, g * 0.016), differs), or(open, dark));
  const hair = joinedTo(or(core, subtract(lines, features)), all, g);

  // Every strand the original shows is the original's, curls on the open background too: the back view
  // is another drawing with another spread, and it lies whole underneath, so moving a lock only ever
  // uncovers it.
  // Pale highlights and soft edges next to a strand are hair too where only background is behind.
  const air = maskFrom(width, height, (i) => figure.data[i * 4 + 3] > 8 && !bodySolid.data[i]);
  const edged = or(hair, and(dilate(hair, g * 0.02), air));
  const forehead = maskFrom(width, height, (i, _, y) => y < face.eyeL.y && !seen.data[i] && colorDistance(figure.data, i * 4, skin) < 22);
  // The body's own outline differs from the drawing by a hair's width; it is not a strand.
  const outline = subtract(subtract(dilate(bodySolid, g * 0.035), erode(bodySolid, g * 0.035)), seen);
  const skinEdge = and(outline, maskFrom(width, height, (i) => !coloured.data[i] || luminance(figure.data, i * 4) < 150));
  const pieces = components(subtract(subtract(edged, forehead), skinEdge));
  const onBody = new Map<number, number>();
  for (let i = 0; i < pieces.labels.length; i++)
    if (pieces.labels[i] && cloth.data[i]) onBody.set(pieces.labels[i], (onBody.get(pieces.labels[i]) ?? 0) + 1);
  // A loose bit lying on the clothes is more likely a fold than a strand.
  const kept = new Set(
    pieces.list.filter((c) => c.size > g * g * ((onBody.get(c.label) ?? 0) > c.size * 0.6 ? 0.15 : 0.02)).map((c) => c.label),
  );
  const front = maskFrom(width, height, (i) => kept.has(pieces.labels[i]));
  return { front, rear: subtract(edged, front) };
}

/** Matches the drawing's colours to the original's hair and shades it toward the nape. */
function recolour(drawing: Raster, figure: Raster, hair: Mask, face: Face): Raster {
  const stats = (r: Raster, m: Mask | undefined) => {
    const sum = [0, 0, 0],
      sq = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < r.width * r.height; i += 3) {
      if (r.data[i * 4 + 3] < 220 || (m && !m.data[i])) continue;
      n++;
      for (let c = 0; c < 3; c++) {
        sum[c] += r.data[i * 4 + c];
        sq[c] += r.data[i * 4 + c] ** 2;
      }
    }
    const mean = sum.map((v) => v / Math.max(1, n));
    return { mean, spread: sq.map((v, c) => Math.sqrt(Math.max(0, v / Math.max(1, n) - mean[c] ** 2))), n };
  };
  const from = stats(drawing, undefined),
    to = stats(figure, hair);
  if (!from.n || !to.n) return drawing;
  const out = createRaster(drawing.width, drawing.height);
  const { g, mid } = face;
  for (let y = 0; y < drawing.height; y++) {
    const low = Math.max(0, Math.min(1, (y - face.eyeL.y) / (g * 1.5)));
    for (let x = 0; x < drawing.width; x++) {
      const k = (y * drawing.width + x) * 4;
      if (!drawing.data[k + 3]) continue;
      const shade = 1 - 0.2 * low * Math.exp(-(((x - mid.x) / (g * 1.3)) ** 2));
      for (let c = 0; c < 3; c++) {
        const gain = Math.min(1.5, Math.max(0.6, to.spread[c] / Math.max(1, from.spread[c])));
        out.data[k + c] = ((drawing.data[k + c] - from.mean[c]) * gain + to.mean[c]) * shade;
      }
      out.data[k + 3] = drawing.data[k + 3];
    }
  }
  return out;
}

/**
 * The back view as one layer: nothing of the original or of the split is pasted into it. Cloth or
 * headwear colours the model put there become hair, and nothing reaches outside the figure's outline.
 */
function rearParts(input: AssembleInput, hair: Mask, others: Rgb[], notes: string[]): Layer[] {
  const { face, figure, split, drawings } = input;
  const { g } = face;
  let source = drawings.rear ? recolour(drawings.rear, figure, hair, face) : undefined;
  if (!source) {
    const painted = split.get("back hair");
    if (!painted) return [];
    source = painted;
    notes.push("뒷머리 그림이 없어 나눠진 뒷머리를 그대로 썼습니다.");
  }
  const colors = hairColors(split);
  const own = colors[0] ?? medianColor(source) ?? [90, 70, 90];
  const image = createRaster(figure.width, figure.height);
  const outline = fillHoles(alphaMask(figure, 127));
  const lowest = maskBounds(hair);
  const bottom = lowest ? lowest.y + lowest.h + g * 0.25 : figure.height;
  for (let y = 0; y < Math.min(figure.height, bottom); y++)
    for (let x = 0; x < figure.width; x++) {
      const i = y * figure.width + x,
        k = i * 4;
      if (!source.data[k + 3] || !outline.data[i]) continue;
      image.data.set(source.data.subarray(k, k + 4), k);
      const foreign = others.some((c) => colorDistance(source.data, k, c) < 26) && !hairLike(source, k, colors);
      if (foreign) image.data.set(own, k);
    }
  const clean = dropIslands(image, g, 0.08);
  return maskBounds(alphaMask(clean, 8)) ? [{ id: "hair_back", image: clean }] : [];
}

/** Front hair in the original's pixels; side locks below the temple move on their own. */
export function frontParts(input: AssembleInput, front: Mask): Layer[] {
  const { face, figure } = input;
  const { g, mid } = face;
  // The original's own pixels and nothing else.
  const hair = dropIslands(cut(figure, front), g, 0.03);

  // A lock is a whole strand hanging beside the face below the temple; the only cut is across its top.
  const top = mid.y + g * 0.45;
  const line = (x: number) => top + Math.max(0, g * 1.4 - Math.abs(x - mid.x)) * 0.6;
  const below = and(alphaMask(hair, 8), maskFrom(figure.width, figure.height, (_, x, y) => y > line(x)));
  const band = maskFrom(figure.width, figure.height, (_, x, y) => y < line(x) + g * 0.3);
  const all = maskFrom(figure.width, figure.height, () => true);
  const out: Layer[] = [];
  let bangs = hair;
  for (const side of SIDES) {
    const zone = keepComponents(below, (c) => (side === "L" ? c.cx - mid.x : mid.x - c.cx) > g * 0.6);
    if (area(zone) < g * g * 0.35) continue;
    const own = dilate(zone, 2);
    out.push({ id: `hair_side_${side}`, image: cut(hair, own) });
    // Both keep a band under the cut, so a swaying lock never opens a slit.
    bangs = cut(bangs, subtract(all, subtract(own, band)));
  }
  return [...out, { id: "hair", image: bangs }];
}

/** The dark line of one closed eye in the drawing: its largest stroke, without the small marks. */
export function lidStroke(drawing: Raster, input: Pick<AssembleInput, "figure" | "face" | "split">, side: "L" | "R"): Raster {
  const { figure, face, split } = input;
  const { g, mid } = face;
  const { width, height } = figure;
  const skin = skinColor(input);
  const skinLum = 0.299 * skin[0] + 0.587 * skin[1] + 0.114 * skin[2];
  const eyewear = split.get("eyewear");
  const covered = eyewear ? dilate(alphaMask(eyewear, 60), g * 0.02) : createMask(width, height);
  const hair = split.get("front hair");
  const half = maskFrom(width, height, (_, x) => (side === "L" ? x >= mid.x : x < mid.x));
  const zone = subtract(and(polygonMask(width, height, eyeOpening(face, side, 1.6)), half), covered);
  const line = createRaster(width, height);
  for (let i = 0; i < zone.data.length; i++) {
    if (!zone.data[i] || (hair && hair.data[i * 4 + 3] > 127)) continue;
    const alpha = Math.min(255, (skinLum - luminance(drawing.data, i * 4) - 55) * 6) * (drawing.data[i * 4 + 3] / 255);
    if (alpha <= 0) continue;
    line.data.set(drawing.data.subarray(i * 4, i * 4 + 3), i * 4);
    line.data[i * 4 + 3] = alpha;
  }
  const main = keepComponents(alphaMask(line, 8), (_, i) => i === 0);
  // Highlights inside the lid belong to it.
  const whole = fillHoles(close(main, g * 0.03));
  for (let i = 0; i < whole.data.length; i++)
    if (whole.data[i] && !line.data[i * 4 + 3]) line.data.set([...drawing.data.subarray(i * 4, i * 4 + 3), 255], i * 4);
  return cut(line, whole);
}

function eyeParts(input: AssembleInput, side: Side, notes: string[]) {
  const { figure, face, split, drawings } = input;
  const { g, mid } = face;
  const { width, height } = figure;
  const label = side === "L" ? "화면 오른쪽" : "화면 왼쪽";
  const half = maskFrom(width, height, (_, x) => (side === "L" ? x >= mid.x : x < mid.x));
  const opening = polygonMask(width, height, eyeOpening(face, side, 1.08));
  const around = polygonMask(width, height, eyeOpening(face, side, 1.9));
  const tag = (name: string, within: Mask) => {
    const layer = split.get(name);
    return layer ? and(and(alphaMask(layer, 40), half), within) : createMask(width, height);
  };
  const named = tag("eyelash", around);
  let lashes = named;
  let irides = tag("irides", dilate(opening, g * 0.08));
  let whites = tag("eyewhite", dilate(opening, g * 0.08));
  // The split sometimes files the lids under another eye layer (and brows under "eyelash"): then the
  // lid is the dark part along the top of the eye, whatever layer holds it.
  const skinTone = skinColor(input);
  const dark = (m: Mask) => maskFrom(width, height, (i) => m.data[i] > 0 && luminance(figure.data, i * 4) < 0.6 * (0.299 * skinTone[0] + 0.587 * skinTone[1] + 0.114 * skinTone[2]));
  const lidBand = maskBounds(opening);
  const upperRows = (m: Mask) =>
    and(m, maskFrom(width, height, (_, __, y) => !!lidBand && y < lidBand.y + lidBand.h * 0.4));
  const fallback = area(upperRows(dark(named))) <= g * g * 0.004;
  if (fallback) {
    lashes = upperRows(dark(or(or(tag("eyewhite", around), tag("irides", around)), named)));
    irides = subtract(irides, lashes);
    whites = subtract(whites, dark(whites));
  }
  // What shows is the original's; the split only says where.
  const visible = (m: Mask) => cut(figure, m);

  // The white is the whole opening in the white's own colour, so the iris can slide under it.
  const sampled = medianColor(figure, whites) ?? medianColor(figure, subtract(opening, or(irides, lashes)));
  const whiteColor: Rgb = sampled && 0.299 * sampled[0] + 0.587 * sampled[1] + 0.114 * sampled[2] > 170 ? sampled : [245, 242, 245];
  const shape = and(fillHoles(close(or(or(irides, whites), opening), g * 0.05)), opening);
  const sclera = createRaster(width, height);
  for (let i = 0; i < shape.data.length; i++)
    if (shape.data[i] && half.data[i]) sclera.data.set([...whiteColor, 255], i * 4);
  drawOver(sclera, visible(whites));

  const rest: Layer[] = [{ id: `eye${side}_white`, image: sclera }];
  if (area(irides) > g * g * 0.01) rest.push({ id: `eye${side}_iris`, image: visible(irides) });
  else notes.push(`${label} 눈동자를 찾지 못했습니다.`);
  const lid: Layer | undefined =
    area(lashes) > g * g * 0.004
      ? { id: `eye${side}_upper`, image: dropIslands(visible(lashes), g, 0.001) }
      : undefined;
  if (!lid) notes.push(`${label} 속눈썹을 찾지 못했습니다.`);

  let closed: Layer | undefined;
  if (drawings.closed) {
    let stroke = lidStroke(drawings.closed, input, side);
    if (area(alphaMask(stroke)) <= g * g * 0.008 && lid) stroke = lid.image;
    const box = maskBounds(alphaMask(stroke, 40));
    const socket = maskBounds(opening);
    if (box && socket) closed = { id: `eye${side}_closed`, image: bendTo(stroke, smileBaseline(socket, box.w)), state: true };
  }
  if (!closed) notes.push(`${label} 감은 눈 그림을 만들지 못했습니다.`);
  return { rest, lid, closed };
}

/**
 * What the original shows that the bare face does not: brows, the lower eye line, nose and blush, each
 * in its own zone and never where front hair lies.
 */
function featureParts(input: AssembleInput, bare: Raster, hair: Mask, eyes: Mask) {
  const { figure, face, split } = input;
  const { g, mid } = face;
  const { width, height } = figure;
  const skin = skinColor(input);
  const gap = new Float32Array(width * height);
  for (let i = 0; i < gap.length; i++) {
    const k = i * 4;
    if (bare.data[k + 3] < 200 || figure.data[k + 3] < 200 || hair.data[i]) continue;
    gap[i] = Math.hypot(figure.data[k] - bare.data[k], figure.data[k + 1] - bare.data[k + 1], figure.data[k + 2] - bare.data[k + 2]);
  }
  const differs = (zone: Mask, min: number) => maskFrom(width, height, (i) => zone.data[i] > 0 && gap[i] > min);
  const part = (id: string, m: Mask, smallest: number): Layer | undefined => {
    const kept = keepComponents(m, (c) => c.size > g * g * smallest);
    return area(kept) > g * g * smallest ? { id, image: cut(figure, dilate(kept, 1)) } : undefined;
  };
  const out: { brows: Layer[]; lower: Layer[]; nose?: Layer; blush?: Layer } = { brows: [], lower: [] };
  const seenBrows = split.get("eyebrow");
  for (const side of SIDES) {
    const half = maskFrom(width, height, (_, x) => (side === "L" ? x >= mid.x : x < mid.x));
    const above = polygonMask(width, height, eyeOpening(face, side, 1.7).map((p) => ({ x: p.x, y: p.y - g * 0.34 })));
    const lashes = or(eyes, polygonMask(width, height, eyeOpening(face, side, 1.6).map((p) => ({ x: p.x, y: p.y - g * 0.08 }))));
    let zone = subtract(and(above, half), lashes);
    if (seenBrows) zone = or(zone, subtract(and(and(alphaMask(seenBrows, 60), half), above), lashes));
    const brow = part(`brow${side}`, differs(zone, 24), 0.003);
    if (brow) out.brows.push(brow);
    const centre = (side === "L" ? face.eyeL : face.eyeR).y;
    const under = maskFrom(width, height, (_, __, y) => y > centre);
    const around = and(subtract(and(polygonMask(width, height, eyeOpening(face, side, 1.35)), half), eyes), under);
    const lower = part(`eye${side}_lower`, differs(around, 24), 0.002);
    if (lower) out.lower.push(lower);
  }
  const eyeY = (face.eyeL.y + face.eyeR.y) / 2;
  const nose = ellipseMask(width, height, { x: mid.x, y: eyeY + (face.mouth.y - eyeY) * 0.55 }, g * 0.14, (face.mouth.y - eyeY) * 0.24);
  out.nose = part("nose", differs(nose, 14), 0.0008);
  const cheeks = [face.eyeL.x + g * 0.08, face.eyeR.x - g * 0.08].map((x, i) => ({ x, y: (i ? face.eyeR : face.eyeL).y + g * 0.45 }));
  const blush = createRaster(width, height);
  let tinted = 0;
  for (const c of cheeks)
    for (let y = Math.max(0, Math.floor(c.y - g * 0.2)); y < Math.min(height, c.y + g * 0.2); y++)
      for (let x = Math.max(0, Math.floor(c.x - g * 0.32)); x < Math.min(width, c.x + g * 0.32); x++) {
        const i = y * width + x;
        const r = Math.hypot((x - c.x) / (g * 0.32), (y - c.y) / (g * 0.2));
        if (r >= 1 || eyes.data[i] || hair.data[i] || figure.data[i * 4 + 3] < 200) continue;
        // A thin strand lying over the cheek is not blush.
        if (colorDistance(figure.data, i * 4, skin) > 60) continue;
        blush.data.set(figure.data.subarray(i * 4, i * 4 + 3), i * 4);
        blush.data[i * 4 + 3] = 255 * Math.min(1, (1 - r) / 0.5);
        if (gap[i] > 6) tinted++;
      }
  if (tinted > g * g * 0.02) out.blush = { id: "blush", image: blush };
  return out;
}

/** The drawn face in the original's skin tone, so features lifted from the original sit on it. */
function toneMatched(drawing: Raster, figure: Raster, where: Mask): Raster {
  const shift = [0, 1, 2].map((c) => {
    const d: number[] = [];
    for (let i = 0; i < where.data.length; i += 3) {
      const k = i * 4;
      if (!where.data[i] || drawing.data[k + 3] < 200 || figure.data[k + 3] < 200) continue;
      const v = figure.data[k + c] - drawing.data[k + c];
      if (Math.abs(v) < 30) d.push(v);
    }
    d.sort((a, b) => a - b);
    return d[Math.floor(d.length / 2)] ?? 0;
  });
  const out = { ...drawing, data: drawing.data.slice() };
  for (let k = 0; k < out.data.length; k += 4) for (let c = 0; c < 3; c++) out.data[k + c] = out.data[k + c] + shift[c];
  return out;
}

/**
 * On the body only, far below any hair and where the two already agree, the original's sharper pixels
 * take over, fading in so there is no seam to uncover.
 */
function sharpenFar(layers: Layer[], figure: Raster, near: Mask, g: number) {
  const distance = distanceTo(near);
  const { width, height } = figure;
  for (let i = 0; i < width * height; i++) {
    const k = i * 4;
    const t = Math.min(1, (distance[i] - g) / (g * 0.25));
    if (t <= 0 || figure.data[k + 3] < 250) continue;
    let top = layers.length - 1;
    while (top >= 0 && layers[top].image.data[k + 3] < 250) top--;
    if (top < 0) continue;
    const d = layers[top].image.data;
    if (Math.hypot(figure.data[k] - d[k], figure.data[k + 1] - d[k + 1], figure.data[k + 2] - d[k + 2]) > 45) continue;
    for (let c = 0; c < 3; c++) d[k + c] = d[k + c] + (figure.data[k + c] - d[k + c]) * t;
  }
}

function mouthParts(input: AssembleInput, notes: string[]) {
  const { figure, face, split } = input;
  const { g, mouth } = face;
  const { width, height } = figure;
  const zone = ellipseMask(width, height, mouth, g * 0.55, g * 0.38);
  const found = split.get("mouth");
  let lips = found ? and(alphaMask(found, 40), zone) : createMask(width, height);
  const skin = skinColor(input);
  if (area(lips) < g * g * 0.004)
    lips = where(figure, (i) => colorDistance(figure.data, i, skin) > 45);
  lips = and(lips, ellipseMask(width, height, mouth, g * 0.32, g * 0.2));
  const rest: Layer | undefined =
    area(lips) > g * g * 0.002 ? { id: "mouth_closed", image: original(figure, dilate(lips, g * 0.035)) } : undefined;
  if (!rest) notes.push("다문 입을 찾지 못했습니다.");

  const box = maskBounds(lips);
  const wide = Math.min(g * 0.52, Math.max(g * 0.34, (box?.w ?? 0) * 1.4));
  const centre = box ? box.x + box.w / 2 : mouth.x;
  const corners = (box ? box.y + box.h / 2 : mouth.y) - wide * 0.06;
  // Clear of the chin line.
  const tall = Math.min(wide * 0.55, Math.max(g * 0.08, face.chin.y - g * 0.14 - corners));
  const dark = where(figure, (i) => lips.data[i / 4] > 0 && luminance(figure.data, i) < (0.299 * skin[0] + 0.587 * skin[1] + 0.114 * skin[2]) - 50);
  const line = medianColor(figure, dark) ?? [126, 62, 74];
  const pictures = drawMouth(width, height, { cx: centre, cy: corners, width: wide, height: tall }, line);
  const states: Layer[] = [
    { id: "mouth_inner", image: pictures.inner, state: true },
    { id: "mouth_tongue", image: pictures.tongue, state: true },
    { id: "mouth_teeth", image: pictures.teeth, state: true },
    { id: "mouth_lip_open", image: pictures.lip, state: true },
  ];
  return { rest, states };
}

/** Glasses and headwear are the original's own pixels, when the split really found them. */
function wornParts(input: AssembleInput, hair: Mask): { glasses?: Layer; headwear?: Layer; backing?: Layer; colour?: Rgb } {
  const { face, split, figure } = input;
  const { g } = face;
  const out: ReturnType<typeof wornParts> = {};
  const eyewear = split.get("eyewear");
  if (eyewear) {
    const m = alphaMask(eyewear, 60);
    // Real glasses are one frame reaching both eyes through the bridge; stray pieces the model put
    // there are not joined.
    const frame = components(close(m, g * 0.05)).list.some(
      (c) =>
        c.bounds.x < face.eyeR.x &&
        c.bounds.x + c.bounds.w > face.eyeL.x &&
        c.bounds.h > g * 0.35 &&
        c.size > g * g * 0.08,
    );
    if (frame) out.glasses = { id: "acc_glasses", image: dropIslands(cut(figure, m), g, 0.002) };
  }
  const headwear = split.get("headwear");
  if (headwear) {
    const m = alphaMask(headwear, 60);
    const front = split.get("front hair");
    const own = medianColor(headwear, m);
    const hairColor = front && medianColor(front);
    const differs = !own || !hairColor || Math.hypot(own[0] - hairColor[0], own[1] - hairColor[1], own[2] - hairColor[2]) > 45;
    if (area(m) > g * g * 0.15 && differs) {
      // Its own outline is part of it: take what differs from hair right around what the split found.
      const grown = and(dilate(m, g * 0.05), and(alphaMask(figure, 8), invert(hair)));
      out.headwear = { id: "hat", image: dropIslands(cut(figure, grown), g, 0.01) };
      out.colour = own;
      const inside = erode(fillHoles(close(m, g * 0.1)), g * 0.09);
      const backing = createRaster(figure.width, figure.height);
      if (own) for (let i = 0; i < inside.data.length; i++) if (inside.data[i]) backing.data.set([...own, 255], i * 4);
      if (area(inside) > 0) out.backing = { id: "hat_back", image: backing };
    }
  }
  return out;
}

/** All layers, bottom to top. */
export function assemble(given: AssembleInput): Assembly {
  const notes: string[] = [];
  const g = given.face.g;
  const figure = removeRim(given.figure, g);
  const input = { ...given, figure };
  const { face, split } = input;
  const { width, height } = figure;

  // Every drawing is bent onto the original's lines where hair and features do not hide them.
  const colors = hairColors(split);
  const rough = maskFrom(width, height, (i) => figure.data[i * 4 + 3] > 8 && hairLike(figure, i * 4, colors));
  const splitHair = ["front hair", "back hair", "headwear"].reduce((m, tag) => {
    const layer = split.get(tag);
    return layer && tag !== "back hair" ? or(m, alphaMask(layer, 60)) : m;
  }, createMask(width, height));
  const hidden = dilate(or(and(rough, dilate(splitHair, g * 0.1)), splitHair), g * 0.06);
  const clear = subtract(maskFrom(width, height, (i) => i >= 0), hidden);
  const bodyTrust = and(clear, maskFrom(width, height, (_, __, y) => y > face.chin.y - g * 0.3));
  const bend = (drawing: Raster | undefined, trust: Mask) => drawing && warpOnto(drawing, figure, trust, g);
  const eyes = or(polygonMask(width, height, eyeOpening(face, "L", 1.4)), polygonMask(width, height, eyeOpening(face, "R", 1.4)));
  const faceTrust = and(subtract(subtract(faceRegion(face, width, height), splitHair), eyes), alphaMask(figure, 8));
  const drawings: Drawings = {
    ...given.drawings,
    body: bend(given.drawings.body, bodyTrust)!,
    torso: bend(given.drawings.torso, bodyTrust),
    arms: bend(given.drawings.arms, bodyTrust),
    bare: toneMatched(bend(given.drawings.bare, faceTrust)!, figure, faceTrust),
  };
  const bent = { ...input, drawings };

  const hair = hairMasks(bent);
  const allHair = or(hair.front, hair.rear);
  const worn = wornParts(bent, hair.front);
  const eyeSides = SIDES.map((side) => eyeParts(bent, side, notes));
  const bare = facePart(bent);
  const mouth = mouthParts(bent, notes);
  const features = featureParts(bent, bare, hair.front, or(polygonMask(width, height, eyeOpening(face, "L", 1.12)), polygonMask(width, height, eyeOpening(face, "R", 1.12))));
  const front = frontParts(bent, hair.front);
  for (const [i, side] of SIDES.entries()) {
    const lid = eyeSides[i].lid;
    if (!lid) continue;
    const zone = polygonMask(width, height, eyeOpening(face, side, 1.5));
    const centre = (side === "L" ? face.eyeL : face.eyeR).y;
    const iris = eyeSides[i].rest.find((l) => l.id.endsWith("_iris"));
    for (let p = 0; p < width * Math.min(height, Math.floor(centre - g * 0.05)); p++) {
      const k = p * 4;
      if (!zone.data[p] || hair.front.data[p] || bare.data[k + 3] < 200 || (iris && iris.image.data[k + 3] > 127)) continue;
      if (luminance(bare.data, k) - luminance(figure.data, k) > 40) lid.image.data.set(figure.data.subarray(k, k + 4), k);
    }
  }

  const body = bodyParts(bent, notes);
  const nearHair = [hair.front, hair.rear, ...(worn.headwear ? [alphaMask(worn.headwear.image, 60)] : [])].reduce(or);
  sharpenFar(
    body.filter((l) => l.id !== "neck"),
    figure,
    or(nearHair, maskFrom(width, height, (_, __, y) => y < face.chin.y + g * 0.6)),
    g,
  );

  const clothesColour = medianColor(drawings.torso ?? drawings.body, maskFrom(width, height, (_, __, y) => y > face.chin.y + g * 0.8));
  const others = [clothesColour, worn.colour].filter((c): c is Rgb => !!c);
  const layers: Layer[] = [
    ...(worn.backing ? [worn.backing] : []),
    ...rearParts(bent, allHair, others, notes),
    ...body,
    { id: "face", image: bare },
    ...(features.blush ? [features.blush] : []),
    ...(features.nose ? [features.nose] : []),
    ...mouth.states,
    ...(mouth.rest ? [mouth.rest] : []),
    ...eyeSides.flatMap((e) => e.rest),
    ...features.lower,
    ...front,
    // Lashes, closed lids and brows read through the fringe, as this art style draws them.
    ...eyeSides.flatMap((e) => (e.lid ? [e.lid] : [])),
    ...eyeSides.flatMap((e) => (e.closed ? [e.closed] : [])),
    ...features.brows,
    ...(worn.glasses ? [worn.glasses] : []),
    ...(worn.headwear ? [worn.headwear] : []),
  ];
  return { layers: layers.filter((l) => maskBounds(alphaMask(l.image, 8))), notes };
}
