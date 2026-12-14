/**
 * Drawings and visible layers → parts the engine knows, bottom to top. Every region comes from the
 * face points (in eye distances) and from masks of these pictures, never from fixed coordinates.
 */
import { resizeRaster } from "../engine-pack/textures";
import type { Face } from "./face";
import { restoreVisible } from "./restore";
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
  place,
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
  open?: Raster;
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
  const stub = subtract(
    and(alphaMask(drawings.bare, 8), ellipseMask(figure.width, figure.height, { x: face.chin.x, y: face.chin.y }, face.g * 0.42, face.g * 0.5)),
    neck,
  );
  const under = cut(drawings.bare, stub);
  drawOver(under, neckImage);

  // The bald head of the drawing is not clothing: everything above the neckline that is not neck goes.
  const headOnly = and(
    alphaMask(trunk, 8),
    or(
      faceRegion(face, figure.width, figure.height),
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
 * Where the original is hair: it has the hair's colour and differs from the same figure drawn without
 * hair (the layer split only votes, it does not cut). In front is what lies on the body and head and
 * just beyond them; the rest hangs behind.
 */
export function hairMasks(input: Pick<AssembleInput, "figure" | "face" | "split"> & { drawings: Pick<Drawings, "body"> }): {
  front: Mask;
  rear: Mask;
} {
  const { figure, face, split, drawings } = input;
  const { g, mid } = face;
  const { width, height } = figure;
  const colors = hairColors(split);
  const layer = (tag: string) => {
    const r = split.get(tag);
    return r ? alphaMask(r, 40) : createMask(width, height);
  };
  const seen = layer("front hair");
  const all = or(seen, layer("back hair"));
  const body = drawings.body;
  const bodySolid = alphaMask(body, 127);
  const step = Math.max(1, Math.round(g * 0.012));
  const eyes = or(polygonMask(width, height, eyeOpening(face, "L", 1.25)), polygonMask(width, height, eyeOpening(face, "R", 1.25)));
  const lips = ellipseMask(width, height, face.mouth, g * 0.34, g * 0.2);

  const differs = maskFrom(width, height, (i, x, y) => figure.data[i * 4 + 3] > 8 && uncovered(figure, body, x, y, step));
  const coloured = maskFrom(width, height, (i) => figure.data[i * 4 + 3] > 8 && hairLike(figure, i * 4, colors));
  // Eyes and lips differ from a bald head too, and irises can be hair-coloured: trust only the split there.
  const features = subtract(or(eyes, lips), seen);
  // Over clothes of a colour like the hair's, a fold the drawing shifted looks like a strand. There
  // only the split's strands and pieces wide enough to be a lock count; thin lines do not.
  const skin = skinColor(input as AssembleInput);
  const near = dilate(seen, g * 0.05);
  // The margin covers the few pixels a drawn neckline can be off by.
  const cloth = dilate(maskFrom(width, height, (i) => bodySolid.data[i] > 0 && colorDistance(body.data, i * 4, skin) >= 30), g * 0.05);
  const open = or(near, invert(cloth));
  const found = and(or(and(coloured, differs), and(seen, coloured)), or(open, morphOpen(and(coloured, differs), g * 0.022)));
  const trusted = or(open, dilate(found, g * 0.02));
  const core = subtract(found, features);
  // The strands' own drawn lines are darker than the hair: take what differs right beside it.
  const edged = or(core, subtract(and(and(dilate(core, g * 0.02), differs), trusted), features));
  const hair = joinedTo(edged, all, g);

  // Only what lies on the body or the split saw in front: back hair showing beside the neck stays
  // behind it, or it would swing with the locks and tear.
  const nearBody = or(dilate(bodySolid, g * 0.03), dilate(seen, g * 0.06));
  const front = and(hair, nearBody);
  const beyond = subtract(hair, front);
  // A slot of bare skull or cheek is not a lock: whatever the split called front hair stays in front.
  const faceHair = and(seen, maskFrom(width, height, (_, x) => Math.abs(x - mid.x) < g * 1.6));
  return { front: or(front, and(faceHair, hair)), rear: beyond };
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

/** Back hair, split below the shoulders when it is long so the tips do not turn like a board. */
function fadeBottom(layer: Raster, rows: number): Raster {
  const bounds = maskBounds(alphaMask(layer, 8));
  if (!bounds) return layer;
  const out = { ...layer, data: layer.data.slice() };
  const end = bounds.y + bounds.h;
  for (let y = Math.max(0, Math.floor(end - rows)); y < layer.height; y++) {
    const keep = Math.max(0, Math.min(1, (end - y) / rows));
    for (let x = 0; x < layer.width; x++) out.data[(y * layer.width + x) * 4 + 3] *= keep;
  }
  return out;
}

function rearParts(input: AssembleInput, rear: Mask, hair: Mask): Layer[] {
  const { face, figure, split, drawings } = input;
  const { g } = face;
  // The original's pixels where hair is visible; painted hair under them where it is hidden.
  const under = drawings.rear ? recolour(drawings.rear, figure, hair, face) : undefined;
  const painted = split.get("back hair");
  const base = createRaster(figure.width, figure.height);
  // The split's painted back hair fills behind the face and between locks; its crop edge is faded out.
  if (painted) drawOver(base, under ? fadeBottom(painted, g * 0.6) : painted);
  if (under) drawOver(base, under);
  const image = dropIslands(drawOver(cut(base, alphaMask(figure, 8)), cut(figure, rear)), g, 0.05);
  return maskBounds(alphaMask(image, 8)) ? [{ id: "hair_back", image }] : [];
}

/** Front hair in the original's pixels; side locks below the temple move on their own. */
export function frontParts(input: AssembleInput, front: Mask): Layer[] {
  const { face, figure, split } = input;
  const { g, mid } = face;
  const seen = split.get("front hair");
  // The split's layer keeps soft strand edges; the rest of the locks comes straight from the picture.
  const hairImage = cut(figure, front);
  if (seen) drawOver(hairImage, cut(seen, alphaMask(seen, 8)));
  const hair = dropIslands(hairImage, g, 0.03);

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
  const visible = (m: Mask, name: string) => (split.get(name) ? cut(split.get(name)!, m) : createRaster(width, height));

  // The white is the whole opening in the white's own colour, so the iris can slide under it.
  const whiteColor = medianColor(figure, whites) ?? medianColor(figure, subtract(opening, or(irides, lashes))) ?? [245, 242, 245];
  const shape = fillHoles(close(or(or(irides, whites), opening), g * 0.05));
  const sclera = createRaster(width, height);
  for (let i = 0; i < shape.data.length; i++)
    if (shape.data[i] && half.data[i]) sclera.data.set([...whiteColor, 255], i * 4);
  drawOver(sclera, visible(whites, "eyewhite"));

  const rest: Layer[] = [{ id: `eye${side}_white`, image: sclera }];
  if (area(irides) > g * g * 0.01) rest.push({ id: `eye${side}_iris`, image: visible(irides, "irides") });
  else notes.push(`${label} 눈동자를 찾지 못했습니다.`);
  const lid: Layer | undefined =
    area(lashes) > g * g * 0.004
      ? { id: `eye${side}_upper`, image: dropIslands(fallback ? cut(figure, lashes) : visible(lashes, "eyelash"), g, 0.001) }
      : undefined;
  if (!lid) notes.push(`${label} 속눈썹을 찾지 못했습니다.`);

  let closed: Layer | undefined;
  if (drawings.closed) {
    const skin = skinColor(input);
    const skinLum = 0.299 * skin[0] + 0.587 * skin[1] + 0.114 * skin[2];
    const covered = or(tag("eyewear", around), createMask(width, height));
    const hair = split.get("front hair");
    const zone = subtract(and(polygonMask(width, height, eyeOpening(face, side, 1.6)), half), dilate(covered, g * 0.02));
    const source = drawings.closed;
    const line = createRaster(width, height);
    for (let i = 0; i < zone.data.length; i++) {
      if (!zone.data[i] || (hair && hair.data[i * 4 + 3] > 127)) continue;
      const dark = skinLum - luminance(source.data, i * 4);
      const alpha = Math.min(255, (dark - 35) * 5) * (source.data[i * 4 + 3] / 255);
      if (alpha <= 0) continue;
      line.data.set(source.data.subarray(i * 4, i * 4 + 3), i * 4);
      line.data[i * 4 + 3] = alpha;
    }
    const clean = dropIslands(line, g, 0.003);
    if (area(alphaMask(clean)) > g * g * 0.008) closed = { id: `eye${side}_closed`, image: clean, state: true };
  }
  if (!closed) notes.push(`${label} 감은 눈 그림을 만들지 못했습니다.`);
  return { rest, lid, closed };
}

function browPart(input: AssembleInput, side: Side): Layer | undefined {
  const { face, split, figure } = input;
  const layer = split.get("eyebrow");
  if (!layer) return undefined;
  const half = maskFrom(figure.width, figure.height, (_, x) => (side === "L" ? x >= face.mid.x : x < face.mid.x));
  const eyes = or(
    polygonMask(figure.width, figure.height, eyeOpening(face, "L", 1.05)),
    polygonMask(figure.width, figure.height, eyeOpening(face, "R", 1.05)),
  );
  const m = subtract(and(alphaMask(layer, 40), half), eyes);
  if (area(m) < face.g * face.g * 0.003) return undefined;
  return { id: `brow${side}`, image: dropIslands(cut(layer, m), face.g, 0.001) };
}

function mouthParts(input: AssembleInput, notes: string[]) {
  const { figure, face, split, drawings } = input;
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

  const states: Layer[] = [];
  const openDraw = drawings.open;
  if (openDraw) {
    const changed = keepComponents(
      morphOpen(
        maskFrom(width, height, (i) => {
          if (!zone.data[i] || openDraw.data[i * 4 + 3] < 128) return false;
          return (
            Math.hypot(
              openDraw.data[i * 4] - figure.data[i * 4],
              openDraw.data[i * 4 + 1] - figure.data[i * 4 + 1],
              openDraw.data[i * 4 + 2] - figure.data[i * 4 + 2],
            ) > 34
          );
        }),
        g * 0.008,
      ),
      (c, i) => i < 3 && c.size > g * g * 0.004,
    );
    const shape = fillHoles(close(changed, g * 0.05));
    const skinLum = 0.299 * skin[0] + 0.587 * skin[1] + 0.114 * skin[2];
    // Inside of the mouth: what is clearly darker than skin, holes (tongue, teeth) included.
    const dark = and(
      shape,
      maskFrom(width, height, (i) => skinLum - luminance(openDraw.data, i * 4) > 42),
    );
    const cavity = keepComponents(fillHoles(close(dark, g * 0.035)), (_, i) => i === 0);
    if (area(cavity) > g * g * 0.008) {
      const inner = cut(openDraw, cavity);
      const tongueMask = morphOpen(
        maskFrom(width, height, (i) => {
          const k = i * 4;
          if (!cavity.data[i]) return false;
          const red = openDraw.data[k] - (openDraw.data[k + 1] + openDraw.data[k + 2]) / 2;
          return red > 35 && luminance(openDraw.data, k) > 100;
        }),
        g * 0.01,
      );
      const deep = medianColor(openDraw, subtract(cavity, dilate(tongueMask, g * 0.01))) ?? [110, 40, 55];
      for (let i = 0; i < tongueMask.data.length; i++)
        if (tongueMask.data[i]) inner.data.set(deep, i * 4);
      states.push({ id: "mouth_inner", image: inner, state: true });
      if (area(tongueMask) > g * g * 0.003)
        states.push({ id: "mouth_tongue", image: cut(openDraw, tongueMask), state: true });
      const middle = maskBounds(cavity)!;
      const teeth = morphOpen(
        maskFrom(width, height, (i, _, y) => {
          const k = i * 4;
          if (!cavity.data[i] || y > middle.y + middle.h * 0.5) return false;
          const low = Math.min(openDraw.data[k], openDraw.data[k + 1], openDraw.data[k + 2]);
          return low > 190;
        }),
        g * 0.008,
      );
      if (area(teeth) > g * g * 0.002) {
        for (let i = 0; i < teeth.data.length; i++) if (teeth.data[i]) inner.data.set(deep, i * 4);
        states.push({ id: "mouth_teeth", image: cut(openDraw, teeth), state: true });
      }
      const ring = subtract(dilate(cavity, g * 0.04), erode(cavity, g * 0.012));
      states.push({ id: "mouth_lip_open", image: cut(openDraw, and(ring, alphaMask(openDraw, 8))), state: true });
    }
  }
  // The model tends to draw a much larger mouth than asked: bring it to the size the face takes.
  const drawn = states.reduce((m, l) => or(m, alphaMask(l.image, 8)), createMask(width, height));
  const box = maskBounds(drawn);
  const wanted = Math.max(g * 0.5, (maskBounds(lips)?.w ?? 0) * 1.35);
  if (box && box.w > wanted * 1.1) {
    const k = wanted / box.w;
    const shift = { scale: 1, dx: Math.round(mouth.x * (1 - k)), dy: Math.round(mouth.y * (1 - k)) };
    for (const state of states)
      state.image = place(resizeRaster(state.image, Math.round(width * k), Math.round(height * k)), shift, width, height);
  }
  if (!states.length) notes.push("벌린 입 그림을 만들지 못했습니다.");
  return { rest, states };
}

/** Glasses and headwear are the original's own pixels, when the split really found them. */
function wornParts(input: AssembleInput): { glasses?: Layer; headwear?: Layer } {
  const { face, split } = input;
  const { g } = face;
  const out: { glasses?: Layer; headwear?: Layer } = {};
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
    if (frame) out.glasses = { id: "acc_glasses", image: dropIslands(cut(eyewear, m), g, 0.002) };
  }
  const headwear = split.get("headwear");
  if (headwear) {
    const m = alphaMask(headwear, 60);
    const hair = split.get("front hair");
    const own = medianColor(headwear, m);
    const hairColor = hair && medianColor(hair);
    const differs = !own || !hairColor || Math.hypot(own[0] - hairColor[0], own[1] - hairColor[1], own[2] - hairColor[2]) > 45;
    if (area(m) > g * g * 0.15 && differs) out.headwear = { id: "hat", image: dropIslands(cut(headwear, m), g, 0.01) };
  }
  return out;
}

/** All layers, bottom to top. */
export function assemble(input: AssembleInput): Assembly {
  const notes: string[] = [];
  const worn = wornParts(input);
  // Worn things are drawn above; the hair and body drawings must not repeat them.
  const eyes = SIDES.map((side) => eyeParts(input, side, notes));
  const brows = SIDES.map((side) => browPart(input, side)).filter((l): l is Layer => !!l);
  const mouth = mouthParts(input, notes);
  const hair = hairMasks(input);
  const front = frontParts(input, hair.front);
  const layers: Layer[] = [
    ...rearParts(input, hair.rear, or(hair.front, hair.rear)),
    ...bodyParts(input, notes),
    { id: "face", image: facePart(input) },
    ...mouth.states,
    ...(mouth.rest ? [mouth.rest] : []),
    ...eyes.flatMap((e) => e.rest),
    ...front,
    // Lashes, closed lids and brows read through the fringe, as this art style draws them.
    ...eyes.flatMap((e) => (e.lid ? [e.lid] : [])),
    ...eyes.flatMap((e) => (e.closed ? [e.closed] : [])),
    ...brows,
    ...(worn.glasses ? [worn.glasses] : []),
    ...(worn.headwear ? [worn.headwear] : []),
  ];
  const restored = restoreVisible(layers, { figure: input.figure, face: input.face, bare: input.drawings.bare, hair: or(hair.front, hair.rear), front: hair.front, colors: hairColors(input.split) });
  return { layers: restored.filter((l) => maskBounds(alphaMask(l.image, 8))), notes };
}
