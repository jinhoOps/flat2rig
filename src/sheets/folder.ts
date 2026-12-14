/**
 * A sheet folder → the character's layers. Nothing that shows at rest is made up: every visible pixel is
 * a sheet's own, moved and scaled. Colour is only carried into places another layer covers at rest.
 */
import { resizeRaster } from "../engine-pack/textures";
import type { Face } from "./face";
import { faceRegion, skinColor, splitLocks } from "./head";
import { dropIslands, lensFloor, SIDES, SMILE_DEPTH, SMILE_WIDTH, smileDrop, type Layer, type Side } from "./layers";
import { keyExcess, keyFlat } from "./matte";
import { TURN } from "./pack";
import { marks, splitMouth, splitPair, type Piece } from "./parts";
import {
  alphaMask,
  and,
  area,
  close,
  colorDistance,
  components,
  createRaster,
  crop,
  cut,
  dilate,
  drawOver,
  fillHoles,
  keepComponents,
  luminance,
  maskBounds,
  maskFrom,
  medianColor,
  or,
  place,
  subtract,
  type Mask,
  type Placement,
  type Pt,
  type Raster,
  type Rect,
  type Rgb,
} from "./raster";
import { register } from "./register";
import { CHECK_TURN, tears, turnSigns } from "./selfcheck";
import type { Grid, SheetName, Spec } from "./spec";
import { warpOnto } from "./warp";

export interface Imported {
  layers: Layer[];
  /** What is missing or had to be worked around, in the user's words. */
  notes: string[];
  /** Head turn strength the pack may use. */
  turn: number;
}

export type Pictures = Partial<Record<SheetName, Raster>>;

const invertMask = (m: Mask) => subtract(maskFrom(m.width, m.height, () => true), m);

/** The front picture with its background removed: what every layer is set on. */
export function figureOf(spec: Spec, pictures: Pictures): Raster {
  return keyFlat(pictures.front!, spec.sheets.front.background);
}

/** A sheet drawn at the front picture's framing, moved onto it. */
function fullSheet(source: Raster, figure: Raster, face: Face, trust: (placed: Raster) => Mask): { image: Raster; found: boolean } {
  const scale = figure.width / source.width;
  const start: Placement = { scale, dx: 0, dy: (figure.height - source.height * scale) / 2 };
  const guess = place(source, start, figure.width, figure.height);
  const fitted = register(source, figure, trust(guess), start, { reach: face.g * 0.5, unit: face.g });
  const found = fitted.score > 0.15;
  const placed = found ? place(source, fitted.placement, figure.width, figure.height) : guess;
  return { image: warpOnto(placed, figure, trust(placed), face.g), found };
}

/** The parts of a grid sheet by cell name, each still on its whole cell. Empty cells are left out. */
function cells(sheet: Raster, grid: Grid, background: Rgb): Map<string, Raster> {
  const w = sheet.width / grid.cols,
    h = sheet.height / grid.rows;
  const out = new Map<string, Raster>();
  grid.cells.forEach((name, i) => {
    const box = { x: Math.round((i % grid.cols) * w), y: Math.round(Math.floor(i / grid.cols) * h), w: Math.floor(w), h: Math.floor(h) };
    const clean = dropIslands(keyFlat(crop(sheet, box), background), box.w, 0.00003);
    if (area(alphaMask(clean, 40)) > box.w * box.h * 0.0005) out.set(name, clean);
  });
  return out;
}

/** A faint skin tone left behind a part is cleared from its outside inwards. */
function trimSkin(image: Raster, skin: Rgb): Raster {
  const { width, height, data } = image;
  const loose = maskFrom(width, height, (i) => data[i * 4 + 3] < 40 || colorDistance(data, i * 4, skin) < 26);
  const { labels, list } = components(loose);
  const outside = new Set(
    list.filter((c) => c.bounds.x === 0 || c.bounds.y === 0 || c.bounds.x + c.bounds.w === width || c.bounds.y + c.bounds.h === height).map((c) => c.label),
  );
  // Only skin itself goes: a part's soft edge or a see-through blush stays.
  return cut(image, maskFrom(width, height, (i) => !outside.has(labels[i]) || (data[i * 4 + 3] >= 8 && colorDistance(data, i * 4, skin) >= 26)));
}

const tight = (image: Raster): Piece | undefined => {
  const bounds = maskBounds(alphaMask(image, 8));
  return bounds && { image: crop(image, bounds), bounds };
};

/** `part` at `scale`, its middle at `at`, on a layer the size of `canvas`. Reduced by area, so lines stay. */
function set(part: Raster, scale: number, at: Pt, canvas: Raster): Raster {
  const small = scale < 1 ? resizeRaster(part, Math.max(1, Math.round(part.width * scale)), Math.max(1, Math.round(part.height * scale))) : part;
  const k = scale < 1 ? 1 : scale;
  return place(small, { scale: k, dx: Math.round(at.x - (small.width * k) / 2), dy: Math.round(at.y - (small.height * k) / 2) }, canvas.width, canvas.height);
}

/**
 * A thin stroke or rim has no pixel free of the key colour, and keying can only guess its colour. The
 * front picture, where the part lies, says how much of the key's channel is normal there, and the part is
 * held to that. Only that channel moves: copying the front's colour would paint hair over a brow.
 * Not for filled shapes: an eye white is rightly paler in that channel than the iris under it.
 */
function frontTone(placed: Raster, figure: Raster, background: Rgb): Raster {
  const { data } = placed;
  let most = 0;
  for (let i = 3; i < data.length; i += 4) most = Math.max(most, data[i]);
  // Front pixels of about the part's own colour say it best: a brow a pixel off would otherwise read skin.
  const alike: number[] = [],
    under: number[] = [],
    mine: number[] = [];
  for (let k = 0; k < data.length; k += 4) {
    if (!data[k + 3] || data[k + 3] < most * 0.6) continue;
    const excess = keyExcess([figure.data[k], figure.data[k + 1], figure.data[k + 2]], background);
    under.push(excess);
    mine.push(keyExcess([data[k], data[k + 1], data[k + 2]], background));
    if (colorDistance(figure.data, k, [data[k], data[k + 1], data[k + 2]]) < 70) alike.push(excess);
  }
  const seen = alike.length >= 12 ? alike : under;
  const out = { ...placed, data: placed.data.slice() };
  if (!seen.length || Math.max(...background) - Math.min(...background) <= 120) return out;
  // A stroke that sits off the front's still shows its own colour in its least cast quarter.
  const normal = Math.min(0, seen.sort((a, b) => a - b)[seen.length >> 1], mine.sort((a, b) => a - b)[mine.length >> 2]),
    strong = background.map((v) => v > 128);
  for (let k = 0; k < out.data.length; k += 4) {
    const over = keyExcess([out.data[k], out.data[k + 1], out.data[k + 2]], background) - normal;
    if (out.data[k + 3] && over > 6) for (let c = 0; c < 3; c++) if (strong[c]) out.data[k + c] -= over;
  }
  return out;
}

/** An eye has nothing above its upper lash: what was drawn there (a lid crease) is not eye. */
function belowLid(eye: Raster, lash: Raster): Raster {
  const { width, height } = eye;
  const out = { ...eye, data: eye.data.slice() };
  for (let x = 0; x < width; x++) {
    let y = 0;
    while (y < height && lash.data[(y * width + x) * 4 + 3] < 127) y++;
    if (y < height) for (let up = 0; up < y; up++) out.data[(up * width + x) * 4 + 3] = 0;
  }
  return out;
}

/** An eye goes on under its upper lash, where it cannot be seen until it moves. */
function underLid(layer: Raster, lash: Raster, reach: number): Raster {
  const { width, height } = layer;
  const out = { ...layer, data: layer.data.slice() };
  for (let x = 0; x < width; x++) {
    let y = 0;
    while (y < height && layer.data[(y * width + x) * 4 + 3] < 128) y++;
    if (y === height) continue;
    // Its colour is the darkest just below the cut: the soft edge is paler, and a catchlight must not streak.
    let source = (y * width + x) * 4;
    for (let down = y + 1; down < Math.min(height, y + reach / 3); down++) {
      const k = (down * width + x) * 4;
      if (layer.data[k + 3] >= 128 && luminance(layer.data, k) < luminance(layer.data, source)) source = k;
    }
    const colour = layer.data.slice(source, source + 3);
    // Across the thin gap the cut leaves, up to where the lash is solid: under its soft edge the fill would show.
    let solid = y;
    while (solid >= 0 && y - solid <= reach / 3 && lash.data[(solid * width + x) * 4 + 3] < 230) solid--;
    if (solid < 0 || y - solid > reach / 3) continue;
    for (let up = y; up >= solid; up--) out.data.set([...colour, 255], (up * width + x) * 4);
  }
  return out;
}

/** Where the figure shows a part: the best match near `at`, or `at` itself when nothing matches. */
function fit(part: Raster, scale: number, at: Pt, figure: Raster, face: Face, spread = 0.06, reach = 0.25, solid = 40, covered?: Mask) {
  const start: Placement = { scale, dx: at.x - (part.width * scale) / 2, dy: at.y - (part.height * scale) / 2 };
  let mask = dilate(alphaMask(set(part, scale, at, figure), solid), face.g * (solid > 40 ? 0.02 : 0.05));
  // What other parts hide on the front picture says nothing about where this one lies.
  if (covered) mask = subtract(mask, covered);
  // A small part vanishes in the coarse search unless that is made finer for it.
  const unit = Math.min(face.g, Math.max(40, part.width * scale * 2));
  const found = register(part, figure, mask, start, { reach: face.g * reach, unit, spread });
  const good = found.score > 0.3;
  const k = good ? found.placement.scale : scale;
  const centre = good ? { x: found.placement.dx + (part.width * k) / 2, y: found.placement.dy + (part.height * k) / 2 } : at;
  return { scale: k, at: centre, score: found.score };
}

/**
 * The mouth is small and the detector can put it well off, and a match only looks where it starts: so
 * it is tried at several heights between the eyes and the chin (not lower: the jaw curves like a smile).
 */
function findMouth(part: Raster, scale: number, figure: Raster, face: Face) {
  const down = face.chin.y - face.mid.y;
  let best: ReturnType<typeof fit> | undefined;
  for (let y = face.mid.y + down * 0.3; y <= face.mid.y + down * 0.72; y += face.g * 0.06) {
    const found = fit(part, scale, { x: face.mouth.x, y }, figure, face, 0.06, 0.08);
    if (!best || found.score > best.score) best = found;
  }
  return best && best.score > 0.3 ? best : { scale, at: { x: face.mouth.x, y: Math.min(face.mouth.y, face.mid.y + down * 0.62) }, score: 0 };
}

const openingOf = (face: Face, side: Side): Rect => {
  const rim = side === "L" ? face.rimL : face.rimR;
  const xs = rim.map((p) => p.x),
    ys = rim.map((p) => p.y);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};

const middleOf = (points: readonly Pt[]): Pt => ({
  x: points.reduce((s, p) => s + p.x, 0) / points.length,
  y: points.reduce((s, p) => s + p.y, 0) / points.length,
});

/** Canvas pixels per face-sheet pixel: the eyes of a pair are as far apart as on the face. */
function faceScale(pairs: Map<string, [Piece, Piece]>, figure: Raster, face: Face): number {
  const spans = [...pairs.values()].map((p) => p[1].bounds.x + p[1].bounds.w / 2 - (p[0].bounds.x + p[0].bounds.w / 2)).sort((a, b) => a - b);
  if (!spans.length) throw new Error("face 시트에서 눈 두 개를 찾지 못했습니다. 눈·속눈썹 칸을 확인해 주세요.");
  const rough = face.g / spans[spans.length >> 1];
  // The upper lashes are plain to see on the front picture, so they say it more exactly.
  const lashes = pairs.get("lashes_upper");
  if (!lashes) return rough;
  const found = SIDES.map((side, i) => {
    const eye = openingOf(face, side);
    const part = tight(lashes[i].image)!.image;
    return fit(part, rough, { x: eye.x + eye.w / 2, y: eye.y + part.height * rough * 0.2 }, figure, face, 0.25);
  }).filter((f) => f.score > 0.3);
  return found.length ? found.reduce((s, f) => s + f.scale, 0) / found.length : rough;
}

/** The white (filled behind the iris, which covers it at rest) and the iris of one drawn eye. */
function splitEye(eye: Raster, side: Side): Layer[] {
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
  const out: Layer[] = [{ id: `eye${side}_white`, image: under }];
  if (area(iris) > area(solid) * 0.05) out.push({ id: `eye${side}_iris`, image: cut(eye, and(iris, alphaMask(eye, 1))) });
  return out;
}

interface FaceParts {
  mouth: Layer[];
  eyes: Layer[];
  above: Layer[];
  brows: Layer[];
  /** Where the mouth really is on the front picture. */
  lips: Pt;
}

function faceSheet(sheet: Raster, grid: Grid, background: Rgb, figure: Raster, face: Face, glasses: Raster | undefined, notes: string[]): FaceParts {
  const found = cells(sheet, grid, background);
  const skin = skinColor(figure, face);
  const pairs = new Map<string, [Piece, Piece]>();
  for (const name of ["eyes_open", "lashes_upper", "lashes_lower", "brows", "eyes_smile", "eyes_closed"]) {
    const image = found.get(name);
    const pair = image && splitPair(trimSkin(image, skin));
    if (pair) pairs.set(name, pair);
    else if (image) notes.push(`face 시트의 ${name} 칸에서 두 개를 나누지 못했습니다.`);
  }
  const scale = faceScale(pairs, figure, face);
  const out: FaceParts = { mouth: [], eyes: [], above: [], brows: [], lips: face.mouth };
  const smile = pairs.get("eyes_smile") ?? pairs.get("eyes_closed");
  if (!pairs.has("eyes_smile"))
    notes.push(smile ? "눈웃음 그림이 없어 감은 눈 그림을 눈웃음에 썼습니다." : "눈웃음과 감은 눈 그림이 없어, 웃을 때는 속눈썹을 내려 보여 줍니다.");
  for (const [name, label] of [["eyes_open", "뜬 눈"], ["lashes_upper", "윗속눈썹"], ["brows", "눈썹"]] as const)
    if (!pairs.has(name)) notes.push(`${label} 그림이 없습니다.`);

  for (const [i, side] of SIDES.entries()) {
    const eye = openingOf(face, side);
    const centre = { x: eye.x + eye.w / 2, y: eye.y + eye.h / 2 };
    const part = (name: string) => {
      const pair = pairs.get(name);
      return pair && tight(pair[i].image)?.image;
    };
    const fitted = (image: Raster, at: Pt, covered?: Mask) => {
      const f = fit(image, scale, at, figure, face, 0.06, 0.25, 40, covered);
      return set(image, f.scale, f.at, figure);
    };
    const stroke = (image: Raster, at: Pt) => frontTone(fitted(image, at), figure, background);
    const upper = part("lashes_upper"),
      lower = part("lashes_lower"),
      brow = part("brows"),
      open = part("eyes_open");
    const lash = upper && stroke(upper, { x: centre.x, y: eye.y + upper.height * scale * 0.2 });
    const under = lower && stroke(lower, { x: centre.x, y: eye.y + eye.h });
    let opening: Rect = eye;
    if (open) {
      // An eye drawn with its lashes on still works: where the lash cells lie, the lashes are theirs.
      const lids = [lash, under].filter((lid) => !!lid).map((lid) => alphaMask(lid, 127));
      let placed = fitted(open, centre, lids.length ? lids.reduce(or) : undefined);
      for (const lid of [lash, under]) if (lid) placed = cut(placed, invertMask(dilate(alphaMask(lid, 127), 1)));
      if (lash) placed = belowLid(placed, lash);
      let layers = splitEye(dropIslands(placed, face.g, 0.002), side);
      if (lash) layers = layers.map((l) => ({ ...l, image: underLid(l.image, lash, face.g * 0.15) }));
      out.eyes.push(...layers);
      opening = maskBounds(alphaMask(layers[0].image, 127)) ?? eye;
    }
    if (under) out.eyes.push({ id: `eye${side}_lower`, image: under });
    if (lash) out.above.push({ id: `eye${side}_upper`, image: lash });
    const shut = smile && tight(smile[i].image)?.image;
    if (shut) {
      // The lid stroke (the largest mark, not the crease or lash tips) goes a set way down the open eye.
      const stroke = marks(shut)[0].bounds;
      // Never shrunk or swollen beside the open eye: its width follows the open lash's.
      const open = lash && maskBounds(alphaMask(lash, 40));
      const k = open ? Math.min(Math.max(stroke.w * scale, open.w * SMILE_WIDTH.least), open.w * SMILE_WIDTH.most) / stroke.w : scale;
      let top = opening.y + opening.h * SMILE_DEPTH - (stroke.y + stroke.h / 2) * k;
      if (glasses) {
        const left = centre.x - (shut.width * k) / 2;
        top += smileDrop(shut, side, (x, y) => ({ x: left + x * k, y: top + y * k }), lensFloor(glasses), opening.h * SMILE_DEPTH);
      }
      out.above.push({ id: `eye${side}_closed`, image: set(shut, k, { x: centre.x, y: top + (shut.height * k) / 2 }, figure), state: true, smile: pairs.has("eyes_smile") });
    }
    if (brow) out.brows.push({ id: `brow${side}`, image: stroke(brow, middleOf(side === "L" ? face.browL : face.browR)) });
  }

  const mouth = (name: string) => {
    const image = found.get(name);
    return image && tight(trimSkin(image, skin))?.image;
  };
  const rest = mouth("mouth_rest");
  const lips = rest ? findMouth(rest, scale, figure, face) : undefined;
  const line = lips?.at ?? face.mouth;
  out.lips = line;
  if (rest && lips) out.mouth.push({ id: "mouth_closed", image: frontTone(set(rest, lips.scale, lips.at, figure), figure, background) });
  else notes.push("다문 입 그림이 없습니다.");

  const talk = found.get("mouth_talk");
  const split = talk && splitMouth(trimSkin(talk, skin), talk);
  const all = split && maskBounds(alphaMask(split.inner, 40));
  if (split && all) {
    const top = line.y - all.h * scale * 0.2;
    for (const [id, image] of [["mouth_inner", split.inner], ["mouth_tongue", split.tongue], ["mouth_teeth", split.teeth], ["mouth_lip_open", split.lip]] as const) {
      const own = image && tight(image);
      if (!own) continue;
      const at = {
        x: line.x + (own.bounds.x + own.bounds.w / 2 - (all.x + all.w / 2)) * scale,
        y: top + (own.bounds.y + own.bounds.h / 2 - all.y) * scale,
      };
      out.mouth.push({ id, image: set(own.image, scale, at, figure), state: true });
    }
  } else notes.push("말하는 입 그림이 없어 입이 벌어지지 않습니다.");
  const round = mouth("mouth_round");
  if (round) out.mouth.push({ id: "mouth_pout", image: set(round, scale, { x: line.x, y: line.y + round.height * scale * 0.2 }, figure), state: true });
  return out;
}

/** The neck's sides: the run of its own skin colour just under the head. */
function neckSpan(body: Raster, head: Mask, face: Face): { from: number; to: number } {
  const { g, mid } = face;
  const x = Math.round(mid.x);
  let jaw = body.height - 1;
  while (jaw > 0 && !head.data[jaw * body.width + x]) jaw--;
  const row = Math.min(body.height - 1, jaw + Math.max(4, Math.round(g * 0.06))) * body.width;
  const at = (xx: number) => (row + xx) * 4;
  const tone: Rgb = [body.data[at(x)], body.data[at(x) + 1], body.data[at(x) + 2]];
  const skin = (xx: number) => body.data[at(xx) + 3] > 200 && colorDistance(body.data, at(xx), tone) < 40;
  let from = x,
    to = x;
  while (from > x - g * 0.6 && skin(from - 1)) from--;
  while (to < x + g * 0.6 && skin(to + 1)) to++;
  // The drawn outline at each side belongs to it.
  const edge = Math.round(g * 0.03);
  return { from: from - edge, to: to + edge };
}

/** Face, neck and clothes of the body sheet. The neck is carried up behind the face, where it never shows at rest. */
function bodyParts(body: Raster, face: Face): { neck?: Layer; clothes?: Layer; face: Layer } {
  const { width, height } = body;
  const { g, chin } = face;
  const solid = alphaMask(body, 8);
  const head = fillHoles(keepComponents(and(solid, faceRegion(body, face)), (_, i) => i === 0));
  const span = neckSpan(body, head, face);
  const column = maskFrom(width, height, (_, x, y) => x >= span.from && x <= span.to && y > chin.y - g * 0.45 && y < chin.y + g * 0.4);
  const neckImage = cut(body, subtract(and(solid, column), head));
  const shade = medianColor(neckImage, alphaMask(neckImage, 200)) ?? skinColor(body, face);
  // Under the face layer only, so none of it shows until the head moves.
  const under = createRaster(width, height);
  const stub = and(head, column);
  for (let i = 0; i < stub.data.length; i++) if (stub.data[i]) under.data.set([...shade, 255], i * 4);
  drawOver(under, neckImage);
  // Exactly what the face leaves: a band under the face would carry a second jaw line into view on a turn.
  const below = maskFrom(width, height, (_, __, y) => y > chin.y - g * 0.35);
  const clothes = subtract(and(solid, below), head);
  const some = (id: string, image: Raster) => (area(alphaMask(image, 40)) > g * g * 0.02 ? { id, image } : undefined);
  return {
    neck: some("neck", under),
    clothes: some("clothes", dropIslands(cut(body, clothes), g, 0.05)),
    face: { id: "face", image: cut(body, head) },
  };
}

/** Where each optional thing usually sits. Left and right in the sheet are the viewer's, as for the eyes. */
const EXTRAS: Record<string, { id: string; at: (face: Face) => Pt; label: string }> = {
  glasses: { id: "acc_glasses", label: "안경", at: (f) => f.mid },
  headwear_front: { id: "hat", label: "머리 장식", at: (f) => ({ x: f.mid.x, y: f.crown.y + f.g * 0.4 }) },
  headwear_back: { id: "hat_back", label: "머리 장식 뒷부분", at: (f) => ({ x: f.mid.x, y: f.crown.y + f.g * 0.4 }) },
  ears: { id: "ear", label: "귀", at: (f) => ({ x: f.mid.x, y: f.crown.y + f.g * 0.3 }) },
  arm_left: { id: "arm_R", label: "화면 왼쪽 팔", at: (f) => ({ x: f.chin.x - f.g * 1.5, y: f.chin.y + f.g * 2 }) },
  arm_right: { id: "arm_L", label: "화면 오른쪽 팔", at: (f) => ({ x: f.chin.x + f.g * 1.5, y: f.chin.y + f.g * 2 }) },
};

/** The middles of the two lenses: the two largest openings the drawn frame encloses. */
function lensCentres(part: Raster): [Pt, Pt] | undefined {
  const frame = close(alphaMask(part, 60), Math.max(1, part.width * 0.01));
  const openings = components(subtract(fillHoles(frame), frame)).list.slice(0, 2);
  if (!openings.length || openings[0].size < part.width * part.height * 0.08) return undefined;
  const found = openings.filter((c) => c.size >= openings[0].size * 0.5).map((c) => ({ x: c.cx, y: c.cy }));
  // A thin or broken rim leaves one lens open; a front view of glasses is symmetric.
  if (found.length < 2) found.push({ x: part.width - 1 - found[0].x, y: found[0].y });
  const [a, b] = found.sort((p, q) => p.x - q.x);
  return b.x - a.x > part.width * 0.25 ? [a, b] : undefined;
}

/** The share of a placed item's solid pixels that the front picture shows in the same colour. */
function agreement(placed: Raster, figure: Raster): number {
  let same = 0,
    all = 0;
  for (let i = 0; i < placed.width * placed.height; i++) {
    if (placed.data[i * 4 + 3] < 200) continue;
    all++;
    if (colorDistance(figure.data, i * 4, [placed.data[i * 4], placed.data[i * 4 + 1], placed.data[i * 4 + 2]]) < 45) same++;
  }
  return all ? same / all : 0;
}

/** Extra items have no shared scale: each is searched for on the front picture and left out if not found. */
function extraSheet(sheet: Raster, grid: Grid, background: Rgb, figure: Raster, face: Face, notes: string[]): Map<string, Raster> {
  const out = new Map<string, Raster>();
  for (const [name, image] of cells(sheet, grid, background)) {
    const known = EXTRAS[name];
    const part = tight(image)?.image;
    if (!known || !part) continue;
    let best: { image: Raster; same: number } | undefined;
    // Glasses say their own size: the two lenses sit on the two eyes.
    const lenses = name === "glasses" ? lensCentres(part) : undefined;
    if (lenses) {
      const scale = face.g / (lenses[1].x - lenses[0].x);
      const mid = { x: (lenses[0].x + lenses[1].x) / 2, y: (lenses[0].y + lenses[1].y) / 2 };
      const at = { x: face.mid.x + (part.width / 2 - mid.x) * scale, y: face.mid.y + (part.height / 2 - mid.y) * scale };
      out.set(known.id, frontTone(set(part, scale, at, figure), figure, background));
      continue;
    }
    // Start sizes a tenth apart, around an item two eye distances wide on a cell.
    const base = (face.g * 2) / (sheet.width / grid.cols);
    for (let k = -8; k <= 8; k++) {
      // Edges alone also match at wrong sizes; the colours under the placed item decide.
      for (const solid of [40, 120]) {
        const f = fit(part, base * 1.12 ** k, known.at(face), figure, face, 0.06, 0.6, solid);
        const image = set(part, f.scale, f.at, figure);
        const same = agreement(image, figure);
        if (!best || same > best.same) best = { image, same };
      }
    }
    if (best && best.same > 0.6) out.set(known.id, best.image);
    else notes.push(`${known.label}을(를) 앞 그림에 맞추지 못해 넣지 않았습니다. 필요하면 PSD에 직접 올려 주세요.`);
  }
  return out;
}

export function importSheets(spec: Spec, pictures: Pictures, face: Face): Imported {
  const notes: string[] = [];
  const figure = figureOf(spec, pictures);
  const { g } = face;
  const keyed = (name: "body" | "hair_front" | "hair_back") => {
    const picture = pictures[name],
      info = spec.sheets[name];
    return picture && info ? keyFlat(picture, info.background, { gaps: name !== "body" }) : undefined;
  };

  const frontHair = keyed("hair_front");
  const hair = frontHair && fullSheet(frontHair, figure, face, (placed) => alphaMask(placed, 127));
  if (!hair) notes.push("앞머리 시트가 없습니다.");
  else if (!hair.found) notes.push("앞머리를 앞 그림에 맞추지 못해 그린 위치 그대로 두었습니다. 같은 구도로 그렸는지 확인해 주세요.");
  const covered = hair ? dilate(alphaMask(hair.image, 40), g * 0.06) : undefined;

  const bodySheet = keyed("body");
  if (!bodySheet) throw new Error("body 시트 그림이 없습니다.");
  const body = fullSheet(bodySheet, figure, face, (placed) => {
    const below = and(alphaMask(placed, 127), maskFrom(figure.width, figure.height, (_, __, y) => y > face.chin.y - g * 0.3));
    return covered ? subtract(below, covered) : below;
  });
  if (!body.found) notes.push("몸을 앞 그림에 맞추지 못해 그린 위치 그대로 두었습니다. 같은 구도로 그렸는지 확인해 주세요.");

  // Little of the back hair shows: what does is matched, and it is not bent.
  const backSheet = keyed("hair_back");
  let back: Raster | undefined;
  if (backSheet) {
    const hidden = dilate(covered ? or(alphaMask(body.image, 40), covered) : alphaMask(body.image, 40), g * 0.05);
    const scale = figure.width / backSheet.width;
    const start = { scale, dx: 0, dy: (figure.height - backSheet.height * scale) / 2 };
    const guess = place(backSheet, start, figure.width, figure.height);
    const fitted = register(backSheet, figure, subtract(alphaMask(guess, 127), hidden), start, { reach: g * 0.5, unit: g });
    back = fitted.score > 0.15 ? place(backSheet, fitted.placement, figure.width, figure.height) : guess;
  } else notes.push("뒷머리 시트가 없어 고개를 돌리면 머리 뒤가 비어 보일 수 있습니다.");

  const extra =
    pictures.extra && spec.sheets.extra
      ? extraSheet(pictures.extra, spec.sheets.extra.grid!, spec.sheets.extra.background, figure, face, notes)
      : new Map<string, Raster>();
  if (!pictures.face) throw new Error("face 시트 그림이 없습니다.");
  const parts = faceSheet(pictures.face, spec.sheets.face.grid!, spec.sheets.face.background, figure, face, extra.get("acc_glasses"), notes);
  const under = bodyParts(body.image, { ...face, mouth: parts.lips });
  if (!under.neck) notes.push("목을 찾지 못했습니다.");
  if (!under.clothes) notes.push("옷을 찾지 못했습니다.");

  const worn = (id: string): Layer[] => {
    const image = extra.get(id);
    return image ? [{ id, image }] : [];
  };
  const ears = extra.get("ear");
  const earLayers: Layer[] = ears
    ? SIDES.map((side) => ({
        id: `ear_${side}`,
        image: cut(ears, maskFrom(figure.width, figure.height, (_, x) => (side === "L" ? x >= face.mid.x : x < face.mid.x))),
      }))
    : [];

  const front = hair ? splitLocks(hair.image, face) : [];
  if (hair && front.length === 1) notes.push("옆머리가 앞머리에 이어져 있어 머리카락이 끊기지 않게 고개를 약하게 돌립니다.");

  const layers: Layer[] = [
    ...worn("hat_back"),
    ...(back ? [{ id: "hair_back", image: back }] : []),
    ...(under.neck ? [under.neck] : []),
    ...(under.clothes ? [under.clothes] : []),
    ...worn("arm_R"),
    ...worn("arm_L"),
    ...earLayers,
    under.face,
    ...parts.mouth,
    ...parts.eyes,
    ...front,
    // Lashes, closed lids and brows read through the fringe, as this art style draws them.
    ...parts.above,
    ...parts.brows,
    ...worn("acc_glasses"),
    ...worn("hat"),
  ].filter((l) => maskBounds(alphaMask(l.image, 8)));

  let turn: number = TURN.full;
  if ([CHECK_TURN, -CHECK_TURN].some((t) => tears(turnSigns(layers, face, t)))) {
    turn = TURN.soft;
    notes.push("고개를 돌리면 틈이 보여 약하게 돌리도록 저장합니다. body와 hair_back 시트에 가려진 곳까지 그렸는지 확인해 주세요.");
  }
  return { layers, notes, turn };
}
