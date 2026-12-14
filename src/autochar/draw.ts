/**
 * The whole-layer drawings: each is asked from the image model on the crop it needs, keyed, registered
 * onto the original, measured, and the best seed kept.
 */
import { resizeRaster } from "../engine-pack/textures";
import { keyOut, pickGround, GROUNDS } from "./cutout";
import { armMasks, eyeOpening, faceRegion, hairMasks, skinColor, lidStroke } from "./assemble";
import { ARCH, archOf } from "./smile";
import { drawingSize } from "./face";
import type { Prepared } from "./prepare";
import { drawingPrompt, type DrawingName } from "./prompts";
import {
  alphaMask,
  and,
  area,
  colorDistance,
  crop,
  dilate,
  ellipseMask,
  enlarge,
  maskBounds,
  maskFrom,
  medianColor,
  onColor,
  or,
  place,
  polygonMask,
  subtract,
  type Mask,
  type Placement,
  type Raster,
  type Rect,
  type Rgb,
} from "./raster";
import { register, type EdgeKind } from "./register";
import { chooseSeed, LIMITS, type Choice, type Limits, type Signs } from "./select";
import type { AutoDeps } from "./types";

export interface Drawn {
  name: DrawingName;
  /** On the working canvas, registered. */
  image: Raster;
}

/** The model's picture brought back to the size of the crop it was made from. */
function toCrop(drawn: Raster, box: Rect): Raster {
  return drawn.width >= box.w ? resizeRaster(drawn, box.w, box.h) : enlarge(drawn, box.w, box.h);
}

/** Share of the left, top and right borders that the keyed drawing occupies (the bottom is often cut). */
function cutShare(keyed: Raster): number {
  const { width: w, height: h, data } = keyed;
  let solid = 0;
  for (let x = 0; x < w; x++) if (data[x * 4 + 3] > 127) solid++;
  for (let y = 0; y < h; y++) solid += (data[y * w * 4 + 3] > 127 ? 1 : 0) + (data[(y * w + w - 1) * 4 + 3] > 127 ? 1 : 0);
  return solid / (w + 2 * h);
}

/**
 * Puts a drawing's silhouette box on the hair's box (top and middle aligned, height and width within a
 * fifth of each other) and scores how much of the original's hair around the head it covers.
 */
function fitOutline(keyed: Raster, hair: Rect, headHair: Mask, width: number, height: number) {
  const own = maskBounds(alphaMask(keyed, 127));
  if (!own) return { placement: { scale: 1, dx: 0, dy: 0 }, score: 0 };
  let sx = hair.w / own.w;
  const sy = hair.h / own.h;
  sx = Math.min(sy * 1.2, Math.max(sy / 1.2, sx));
  const size = { x: Math.round(keyed.width * sx), y: Math.round(keyed.height * sy) };
  const placement = { scale: 1, dx: Math.round(hair.x + hair.w / 2 - (own.x + own.w / 2) * sx), dy: Math.round(hair.y - own.y * sy) };
  const placed = alphaMask(place(resizeRaster(keyed, size.x, size.y), placement, width, height), 127);
  const wanted = area(headHair);
  return { placement, size, score: wanted ? area(and(placed, headHair)) / wanted : 0 };
}

/** Median colour distance between two pictures where both are solid inside the mask. */
function colourGap(a: Raster, b: Raster, m: Mask): number {
  const hist = new Int32Array(443);
  let n = 0;
  for (let i = 0; i < m.data.length; i += 3) {
    if (!m.data[i] || a.data[i * 4 + 3] < 200 || b.data[i * 4 + 3] < 200) continue;
    const k = i * 4;
    hist[Math.round(Math.hypot(a.data[k] - b.data[k], a.data[k + 1] - b.data[k + 1], a.data[k + 2] - b.data[k + 2]))]++;
    n++;
  }
  if (!n) return 441;
  let sum = 0;
  for (let v = 0; v < hist.length; v++) if ((sum += hist[v]) * 2 >= n) return v;
  return 441;
}

/** Share of the solid pixels of `r` (inside `within`) that are close to `color`. */
function shareOf(r: Raster, color: Rgb, within: Mask | undefined, tolerance = 32): number {
  let near = 0,
    n = 0;
  for (let i = 0; i < r.width * r.height; i += 3) {
    if (r.data[i * 4 + 3] < 200 || (within && !within.data[i])) continue;
    n++;
    if (colorDistance(r.data, i * 4, color) < tolerance) near++;
  }
  return n ? near / n : 0;
}

/** Share of the pixels in `m` that still look exactly like the original. */
function unchangedShare(edit: Raster, figure: Raster, m: Mask): number {
  let same = 0,
    n = 0;
  for (let i = 0; i < m.data.length; i++) {
    const k = i * 4;
    if (!m.data[i] || figure.data[k + 3] < 200) continue;
    n++;
    if (edit.data[k + 3] >= 200 && Math.hypot(edit.data[k] - figure.data[k], edit.data[k + 1] - figure.data[k + 1], edit.data[k + 2] - figure.data[k + 2]) < 14)
      same++;
  }
  return n ? same / n : 0;
}

/** Share of the pixels in `m` that the edit changed. */
function changed(edit: Raster, figure: Raster, m: Mask): number {
  let hit = 0,
    n = 0;
  for (let i = 0; i < m.data.length; i++) {
    if (!m.data[i]) continue;
    n++;
    const k = i * 4;
    if (Math.hypot(edit.data[k] - figure.data[k], edit.data[k + 1] - figure.data[k + 1], edit.data[k + 2] - figure.data[k + 2]) > 40) hit++;
  }
  return n ? hit / n : 0;
}

/** How far the two drawn lids are from a gentle, matching arch; 0 when both are in range. */
export function archFault(image: Raster, input: Parameters<typeof lidStroke>[1]): number {
  const [l, r] = (["L", "R"] as const).map((side) => archOf(lidStroke(image, input, side)));
  const off = (v: number) => Math.max(0, ARCH.min - v, v - ARCH.max);
  return Math.min(1, off(l) + off(r) + Math.abs(l - r));
}

interface Plan {
  name: DrawingName;
  /** Pictures shown to the model (canvas coordinates); the first is cropped to `box`. */
  input: Raster;
  box: Rect;
  target: Raster;
  /** Where the drawing should agree with the target. */
  mask: (placed: Raster) => Mask;
  kind?: EdgeKind;
  limits?: Partial<Limits>;
  /** How the keyed drawing is put on the canvas, when not by correlating line work. */
  fit?: (keyed: Raster) => { placement: Placement; size?: { x: number; y: number }; score: number };
  /** Extra signs measured on the registered drawing. */
  measure: (image: Raster, mask: Mask) => Partial<Signs>;
}

export interface DrawingResult {
  images: Partial<Record<DrawingName, Raster>>;
  choices: Partial<Record<DrawingName, Choice<Raster>>>;
}

export async function drawLayers(deps: AutoDeps, prepared: Prepared, onDrawing?: (name: DrawingName, image: Raster) => void): Promise<DrawingResult> {
  const { figure, face, crops, split } = prepared;
  const { g, chin, mid } = face;
  const { width, height } = figure;
  const full = () => maskFrom(width, height, () => true);
  const rows = (test: (y: number) => boolean) => maskFrom(width, height, (_, __, y) => test(y));
  const solid = alphaMask(figure, 127);
  const skin = skinColor({ figure, face, split });
  const layerColor = (tag: string) => {
    const layer = split.get(tag);
    return layer ? medianColor(layer) : undefined;
  };
  const hairColor = layerColor("front hair") ?? layerColor("back hair");
  const apart = (a?: Rgb, b?: Rgb) => !!a && !!b && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 60;

  const images: DrawingResult["images"] = {};
  const choices: DrawingResult["choices"] = {};

  async function run(plan: Plan): Promise<Raster> {
    const ground = pickGround(crop(figure, plan.box), plan.name === "body" || plan.name === "torso" ? "green" : "white");
    const input = onColor(crop(plan.input, plan.box), GROUNDS[ground]);
    const size = drawingSize(plan.box);
    const limits = { ...LIMITS, ...plan.limits };
    const choice = await chooseSeed<Raster>(async (seed) => {
      const drawn = await deps.draw({ images: [input], prompt: drawingPrompt(plan.name, ground), ...size, seed });
      const keyed = keyOut(toCrop(drawn, plan.box)).image;
      const start = { scale: 1, dx: plan.box.x, dy: plan.box.y };
      const rough = place(keyed, start, width, height);
      const mask = plan.mask(rough);
      const fitted = plan.fit?.(keyed);
      const fit = fitted ?? register(keyed, plan.target, mask, start, { reach: g * 0.35, unit: g, kind: plan.kind });
      let source = keyed;
      if (fitted?.size) source = resizeRaster(keyed, fitted.size.x, fitted.size.y);
      const image = place(source, fit.placement, width, height);
      const signs: Signs = {
        score: fit.score,
        colour: colourGap(image, plan.target, mask),
        leftover: 0,
        cut: cutShare(keyed),
        ...plan.measure(image, mask),
      };
      deps.log?.(`${plan.name} 시드 ${seed}: ${Object.entries(signs).map(([k, v]) => `${k} ${(v as number).toFixed(3)}`).join(", ")}`);
      return { seed, signs, value: image };
    }, limits);
    choices[plan.name] = choice;
    images[plan.name] = choice.chosen.value;
    deps.log?.(`${plan.name}: 시드 ${choice.chosen.seed} 선택${choice.faults.length ? ` (${choice.faults.join(", ")})` : ""}`);
    onDrawing?.(plan.name, choice.chosen.value);
    return choice.chosen.value;
  }

  const hairNear = split.get("front hair") ? dilate(alphaMask(split.get("front hair")!, 100), g * 0.05) : undefined;
  const clothesRows = rows((y) => y > chin.y + g * 1.1);
  const hairOverBody = (() => {
    // Only the front hair: the back-hair layer also holds pixels hidden behind the body.
    const hair = ["front hair"].map((tag) => split.get(tag)).filter((r): r is Raster => !!r);
    if (!hair.length) return undefined;
    const m = and(hair.map((r) => alphaMask(r, 127)).reduce((a, b) => or(a, b)), rows((y) => y > chin.y + g * 0.5));
    return area(m) > g * g * 0.1 ? m : undefined;
  })();
  const body = await run({
    name: "body",
    input: figure,
    box: crops.body,
    target: figure,
    mask: () => {
      const m = and(solid, clothesRows);
      return hairNear ? subtract(m, hairNear) : m;
    },
    limits: { score: 0.3, colour: 60, leftover: 0.25, cut: 0.05 },
    // Where the split saw hair lying over the body, the drawing must show something else now.
    measure: (image) => ({ leftover: hairOverBody ? unchangedShare(image, figure, hairOverBody) : 0 }),
  });

  // The head drawings are compared where the face does not change.
  const openings = or(
    polygonMask(width, height, eyeOpening(face, "L", 2)),
    polygonMask(width, height, eyeOpening(face, "R", 2)),
  );
  const mouthZone = ellipseMask(width, height, face.mouth, g * 0.6, g * 0.42);
  const headRect = maskFrom(width, height, (_, x, y) => x >= crops.head.x && x < crops.head.x + crops.head.w && y >= crops.head.y && y < crops.head.y + crops.head.h);
  const steady = subtract(subtract(and(solid, headRect), openings), mouthZone);

  // Hair is not drawn: asked for hair alone the model paints a new wig (another shape and size) or a
  // back view. The assembly takes the original's own hair instead, found with the layer split and by
  // what this body drawing uncovered.

  const trunkMask = (rough: Raster) => and(alphaMask(rough, 127), rows((y) => y > chin.y - g * 0.3));
  await run({
    name: "torso",
    input: body,
    box: crops.body,
    target: body,
    mask: trunkMask,
    limits: { score: 0.45, colour: 30, leftover: 0.05, cut: 0.05, change: 0.05 },
    measure: (image) => ({
      // The arms are gone when the figure got narrower.
      change: Math.max(0, Math.min(1, 1 - area(and(alphaMask(image), clothesRows)) / Math.max(1, area(and(alphaMask(body), clothesRows))))),
    }),
  });
    await run({
    name: "arms",
    input: body,
    box: crops.body,
    target: body,
    mask: (rough) => dilate(alphaMask(rough, 127), g * 0.05),
    limits: { score: 0.3, colour: 45, leftover: 0.12, cut: 0.05, change: 1 },
    measure: (image) => {
      const sides = armMasks(image, face);
      const middle = maskFrom(width, height, (_, x, y) => Math.abs(x - mid.x) < g * 0.45 && y > chin.y);
      const all = area(alphaMask(image));
      return {
        change: sides.L && sides.R ? 1 : sides.L || sides.R ? 0.5 : 0,
        leftover: all ? area(and(alphaMask(image), middle)) / all : 1,
      };
    },
  });

  // The back hair is fitted by its outline and size to the original's hair, not by its lines.
  if (hairColor) {
    const masks = hairMasks({ figure, face, split, drawings: { body } });
    const hair = or(masks.front, masks.rear);
    const bounds = maskBounds(hair);
    if (bounds) {
      const top = rows((y) => y < chin.y);
      await run({
        name: "rear",
        input: figure,
        box: crops.rear,
        target: figure,
        mask: () => hair,
        fit: (keyed) => fitOutline(keyed, bounds, and(hair, top), width, height),
        limits: { score: 0.45, colour: 120, leftover: 0.2, cut: 0.05 },
        measure: (image) => ({
          colour: Math.hypot(...(medianColor(image) ?? [0, 0, 0]).map((v, i) => v - hairColor[i])),
          // A drawing with a body or face in it is not hair alone.
          leftover: apart(hairColor, skin) ? shareOf(image, skin, undefined, 40) : 0,
        }),
      });
    }
  }

  const upper = and(faceRegion(face, width, height), rows((y) => y < face.eyeL.y - g * 0.45));
  const jawBand = maskFrom(width, height, (_, x, y) => y > chin.y - g * 0.45 && y < chin.y + g * 1.4 && Math.abs(x - mid.x) < g * 1.3);
  await run({
    name: "bare",
    input: figure,
    box: crops.head,
    target: figure,
    mask: () => and(and(solid, jawBand), subtract(full(), mouthZone)),
    limits: { score: 0.3, colour: 45, leftover: 0.06, cut: 0.05 },
    measure: (image) => ({
      leftover: apart(hairColor, skin) ? shareOf(image, hairColor!, upper, 40) : 0,
    }),
  });

  const irisZone = or(
    polygonMask(width, height, eyeOpening(face, "L", 0.8)),
    polygonMask(width, height, eyeOpening(face, "R", 0.8)),
  );
  await run({
    name: "closed",
    input: figure,
    box: crops.head,
    target: figure,
    mask: () => steady,
    limits: { score: 0.45, colour: 25, cut: 1, change: 0.35, leftover: 0.08 },
    // The seed whose two lids arch gently and alike wins.
    measure: (image) => ({ change: changed(image, figure, irisZone), leftover: archFault(image, { figure, face, split }) }),
  });
  return { images, choices };
}
