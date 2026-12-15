/**
 * Replacing single parts of a finished character from any picture: the user draws a box and says what is
 * in it. The part is cut off its ground, scaled by the eye distance and set where the part it replaces
 * was. Coordinates of placed parts are the character's own (rig units); textures keep the picture's
 * resolution.
 */
import { hiddenIris, partLashes, splitEye, underLid } from "./eye";
import { dropIslands, lensFloor, SMILE_DEPTH, SMILE_WIDTH, smileDrop } from "./layers";
import { keyFlat, keyLocal } from "./matte";
import { marks, splitMouth, splitPair, type Piece } from "./parts";
import { alphaMask, createRaster, crop, drawOver, maskBounds, place, type Raster, type Rect, type Rgb } from "./raster";

export type BoxKind = "eyes_open" | "brows" | "eyes_smile" | "eyes_closed" | "mouth_talk" | "mouth_rest" | "mouth_round";

export interface Box {
  kind: BoxKind;
  rect: Rect;
  /** The flat colour the picture is drawn on, if not skin: otherwise the box's own border is the ground. */
  background?: Rgb;
}

/** A part ready to place: its texture and the rectangle it covers on the character. */
export interface Placed {
  image: Raster;
  bounds: Rect;
}

export interface Character {
  eyeL: { x: number; y: number };
  eyeR: { x: number; y: number };
  /** Present parts by flat2rig/engine id, with the rectangle each covers. */
  parts: Map<string, { bounds: Rect }>;
  /** The glasses' own picture and place, if worn: a smile is kept inside them. */
  glasses?: Placed;
}

/** The part ids to write: `eye_R` is on the viewer's left. */
export interface PartNames {
  closed: (side: "L" | "R") => string;
  /** The open eye's white, which says where the lid line is and how tall the eye is. */
  white: (side: "L" | "R") => string;
  /** The open eye's upper lash, whose width a new closed or smiling eye is fitted to. */
  lashes: (side: "L" | "R") => string;
  iris: (side: "L" | "R") => string;
  lower: (side: "L" | "R") => string;
  brow: (side: "L" | "R") => string;
  /** Layers that belong to the old open eye alone and would lie on top of a new one. */
  stale: (side: "L" | "R") => string[];
  mouth: Record<"closed" | "round" | "inner" | "teeth" | "tongue" | "lip", string>;
}

export const ENGINE_NAMES: PartNames = {
  closed: (side) => `eye_${side}_closed`,
  white: (side) => `eye_${side}_sclera`,
  lashes: (side) => `eye_${side}_lashes_upper`,
  iris: (side) => `eye_${side}_iris`,
  lower: (side) => `eye_${side}_lashes_lower`,
  brow: (side) => `brow_${side}`,
  stale: (side) => ["highlight_main", "starry", "crease"].map((kind) => `eye_${side}_${kind}`),
  mouth: { closed: "mouth_closed", round: "mouth_pout", inner: "mouth_cavity", teeth: "mouth_teeth", tongue: "mouth_tongue", lip: "mouth_lip_open" },
};

export interface Replacement {
  parts: Map<string, Placed>;
  /** Parts the old character had that the new drawing does not: show nothing for them. */
  removed: string[];
  notes: string[];
  /** Picture pixels per character unit. */
  perUnit: number;
}

const texture = (p: Piece) => crop(p.image, p.bounds);

/** Boxes drawn by hand run close to the drawing; the ground is read from a little further out. */
function roomy({ x, y, w, h }: Rect, sheet: Raster): Rect {
  const pad = Math.max(4, Math.round(Math.min(w, h) * 0.12));
  const left = Math.max(0, x - pad),
    top = Math.max(0, y - pad);
  return { x: left, y: top, w: Math.min(sheet.width, x + w + pad) - left, h: Math.min(sheet.height, y + h + pad) - top };
}

function lift(sheet: Raster, box: Box): Raster {
  const inside = crop(sheet, box.rect);
  return box.background ? keyFlat(inside, box.background) : keyLocal(inside);
}

const sides = ["R", "L"] as const;
const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
const NO_EYES = "눈 상자에서 두 눈을 나누지 못했습니다. 두 눈이 모두 들어가게 지정해 주세요.";

/** The two halves of a boxed pair, each with the box's own pixels under it, a little room kept round it. */
function halves(image: Raster, drawn: Raster) {
  return splitPair(image)?.map((piece) => {
    const clean = dropIslands(texture(piece), piece.bounds.w, 0.008);
    const own = maskBounds(alphaMask(clean, 8))!;
    const x = Math.max(0, piece.bounds.x + own.x - 2),
      y = Math.max(0, piece.bounds.y + own.y - 2);
    const rect = { x, y, w: Math.min(image.width - x, own.w + 4), h: Math.min(image.height - y, own.h + 4) };
    const cutout = createRaster(rect.w, rect.h);
    drawOver(cutout, place(clean, { scale: 1, dx: piece.bounds.x - x, dy: piece.bounds.y - y }, rect.w, rect.h));
    return { cutout, drawn: crop(drawn, rect) };
  });
}

type Put = (id: string, image: Raster, bounds: Rect) => void;

/**
 * An open eye drawn with its lashes on takes the place of the present one: as wide as the present upper
 * lash, its white where the present white is. Returns the picture's scale.
 */
function openEyes(sheet: Raster, box: Box, image: Raster, character: Character, names: PartNames, put: Put, removed: string[], notes: string[]) {
  const parted = halves(image, crop(sheet, box.rect))?.map((half) => partLashes(half.cutout, half.drawn));
  if (!parted?.[0] || !parted[1]) {
    notes.push("뜬 눈에서 위 속눈썹을 찾지 못했습니다. 속눈썹까지 두 눈을 한 상자에 담아 주세요.");
    return 0;
  }
  const eyes = parted.map((p) => p!);
  const fits = eyes.flatMap((eye, i) => {
    const lash = character.parts.get(names.lashes(sides[i]))?.bounds;
    return lash ? [marks(eye.upper)[0].bounds.w / lash.w] : [];
  });
  const per = mean(fits);
  if (!per) {
    notes.push("지금 캐릭터에 위 속눈썹이 없어 뜬 눈의 크기를 정할 수 없습니다.");
    return 0;
  }
  const distance = Math.hypot(character.eyeL.x - character.eyeR.x, character.eyeL.y - character.eyeR.y);
  for (const [i, side] of sides.entries()) {
    const { upper, lower, eye, disc } = eyes[i];
    const layers = splitEye(eye, { white: names.white(side), iris: names.iris(side) }, disc, side === "R" ? "right" : "left").map((layer, n) => ({
      ...layer,
      image: n && disc ? hiddenIris(layer.image, disc, upper) : underLid(layer.image, upper, distance * per * 0.15, "own"),
    }));
    const old = character.parts.get(names.white(side))?.bounds;
    const point = side === "L" ? character.eyeL : character.eyeR;
    const at = old ? { x: old.x + old.w / 2, y: old.y + old.h / 2 } : point;
    const white = maskBounds(alphaMask(layers[0].image, 127))!;
    const origin = { x: at.x - (white.x + white.w / 2) / per, y: at.y - (white.y + white.h / 2) / per };
    const all = [...layers, { id: names.lashes(side), image: upper }, ...(lower ? [{ id: names.lower(side), image: lower }] : [])];
    for (const layer of all) {
      const own = maskBounds(alphaMask(layer.image, 8));
      if (own) put(layer.id, crop(layer.image, own), { x: origin.x + own.x / per, y: origin.y + own.y / per, w: own.w / per, h: own.h / per });
    }
    const made = new Set(all.map((l) => l.id));
    for (const id of [names.iris(side), names.lower(side), ...names.stale(side)]) if (!made.has(id) && character.parts.has(id)) removed.push(id);
  }
  return per;
}

export function replaceFromBoxes(sheet: Raster, boxes: readonly Box[], character: Character, names: PartNames = ENGINE_NAMES): Replacement {
  const parts = new Map<string, Placed>();
  const removed: string[] = [];
  const notes: string[] = [];
  const distance = Math.hypot(character.eyeL.x - character.eyeR.x, character.eyeL.y - character.eyeR.y);
  const cuts = boxes.map((drawn) => {
    const box = { ...drawn, rect: roomy(drawn.rect, sheet) };
    return { box, image: lift(sheet, box) };
  });
  const put: Put = (id, image, bounds) => parts.set(id, { image, bounds });
  const opened = cuts.find((c) => c.box.kind === "eyes_open");
  const openPer = opened ? openEyes(sheet, opened.box, opened.image, character, names, put, removed, notes) : 0;
  // A smile or closed eye goes by the new open eye where there is one.
  const present = { ...character, parts: new Map<string, { bounds: Rect }>([...character.parts, ...parts]) };
  const shutCuts = cuts.filter((c) => c.box.kind === "eyes_smile" || c.box.kind === "eyes_closed");
  const pairs = shutCuts.map((c) => ({ ...c, pair: splitPair(c.image) }));
  // The picture's scale: its closed or smiling eye as wide as the open eye's lash. Sheets often set the two
  // farther apart than the open eyes, so their spacing only serves when there is no lash to go by.
  const eyes = pairs.map((p) => {
    // Cheek hatching and specks of light inside the box are not part of the eye.
    const images = p.pair?.map((piece) => {
      const clean = dropIslands(texture(piece), piece.bounds.w, 0.008);
      return crop(clean, maskBounds(alphaMask(clean, 8))!);
    });
    const fits = images?.flatMap((image, i) => {
      const lash = present.parts.get(names.lashes(sides[i]))?.bounds;
      return lash ? [marks(image)[0].bounds.w / (lash.w * SMILE_WIDTH.fit)] : [];
    });
    return { ...p, images, fit: fits?.length ? fits.reduce((a, b) => a + b, 0) / fits.length : 0 };
  });
  let perUnit = openPer || mean(eyes.flatMap((p) => (p.fit ? [p.fit] : [])));
  perUnit ||= mean(eyes.flatMap((p) => (p.pair ? [(p.pair[1].bounds.x + p.pair[1].bounds.w / 2 - (p.pair[0].bounds.x + p.pair[0].bounds.w / 2)) / distance] : [])));
  const brows = cuts.find((c) => c.box.kind === "brows");
  const browHalves = brows && halves(brows.image, crop(sheet, brows.box.rect));
  if (brows && !browHalves) notes.push("눈썹 상자에서 두 눈썹을 나누지 못했습니다. 두 눈썹이 모두 들어가게 지정해 주세요.");
  // Brows alone say their own size: as wide as the present ones.
  perUnit ||= mean(
    (browHalves ?? []).flatMap((half, i) => {
      const old = character.parts.get(names.brow(sides[i]))?.bounds;
      return old ? [maskBounds(alphaMask(half.cutout, 40))!.w / old.w] : [];
    }),
  );
  if (!perUnit && cuts.some((c) => c.box.kind.startsWith("mouth"))) {
    // A mouth alone says its size: a talking one 2/5 of the eye distance, another as wide as the shut mouth now.
    const mouth = cuts.find((c) => c.box.kind === "mouth_talk") ?? cuts.find((c) => c.box.kind.startsWith("mouth"));
    const width = mouth && maskBounds(alphaMask(mouth.image, 40))?.w;
    if (!width) throw new Error("상자에서 그림을 찾지 못했습니다. 바탕이 조금 남게 다시 그려 주세요.");
    const shut = character.parts.get(names.mouth.closed)?.bounds.w;
    perUnit = width / (mouth.box.kind === "mouth_talk" ? distance * 0.4 : shut || distance * 0.25);
    notes.push("눈 상자가 없어 입 크기는 지금 얼굴에 맞춰 정했습니다.");
  }
  const set = (id: string, image: Raster, centreX: number, top: number, per = perUnit) =>
    parts.set(id, { image, bounds: { x: centreX - image.width / per / 2, y: top, w: image.width / per, h: image.height / per } });

  if (browHalves && perUnit)
    for (const [i, side] of sides.entries()) {
      const own = maskBounds(alphaMask(browHalves[i].cutout, 8))!;
      const image = crop(browHalves[i].cutout, own);
      const old = character.parts.get(names.brow(side))?.bounds;
      const eye = side === "L" ? character.eyeL : character.eyeR;
      set(names.brow(side), image, old ? old.x + old.w / 2 : eye.x, (old ? old.y + old.h / 2 : eye.y - distance * 0.35) - image.height / perUnit / 2);
    }

  for (const { box, images, fit } of eyes) {
    if (!images) {
      notes.push(NO_EYES);
      continue;
    }
    const per = fit || perUnit;
    for (const [i, side] of sides.entries()) {
      const id = names.closed(side);
      // The old drawing's place, unless the eye under it is being replaced.
      const old = openPer ? undefined : character.parts.get(id)?.bounds;
      const eye = side === "L" ? character.eyeL : character.eyeR;
      const image = images[i];
      const open = present.parts.get(names.white(side))?.bounds;
      let top = (old ? old.y + old.h / 2 : openPer && open ? open.y + open.h / 2 : eye.y) - image.height / per / 2;
      const x = old ? old.x + old.w / 2 : openPer && open ? open.x + open.w / 2 : eye.x;
      if (box.kind === "eyes_smile" && open) {
        // The lid stroke (the largest mark, not the crease or lash tips) goes a set way down the open eye.
        const stroke = marks(image)[0].bounds;
        top = open.y + open.h * SMILE_DEPTH - (stroke.y + stroke.h / 2) / per;
        const glasses = character.glasses;
        if (glasses) {
          const b = glasses.bounds,
            k = glasses.image.width / b.w;
          const floor = lensFloor(glasses.image);
          // In the glasses' own pixels, then back to units.
          const at = (px: number, py: number) => ({ x: (x - image.width / per / 2 + px / per - b.x) * k, y: (top + py / per - b.y) * k });
          const drop = smileDrop(image, side, at, floor, open.h * SMILE_DEPTH * k) / k;
          if (drop > 0.5 && i === 0) notes.push("안경테 안에 들어오게 눈웃음을 조금 내렸습니다.");
          top += drop;
        }
      }
      set(id, image, x, top, per);
    }
  }

  // A mouth hangs from the lip line of the present one.
  if (!cuts.some((c) => c.box.kind.startsWith("mouth"))) return { parts, removed, notes, perUnit };
  const line = character.parts.get(names.mouth.closed)?.bounds;
  if (!line) throw new Error("지금 캐릭터의 입 위치를 알 수 없습니다.");
  const middle = line.x + line.w / 2,
    lipY = line.y + line.h / 2;
  for (const { box, image } of cuts) {
    if (box.kind === "mouth_talk") {
      const split = splitMouth(image, crop(sheet, box.rect));
      const all = maskBounds(alphaMask(split?.inner ?? image, 40));
      if (!split || !all) {
        notes.push("말하는 입을 나누지 못했습니다.");
        continue;
      }
      // Each piece is cut to itself and keeps its place in the mouth: the engine turns a part about its own centre.
      const top = lipY - (all.h / perUnit) * 0.2;
      const pieces: [string, Raster | undefined][] = [
        [names.mouth.inner, split.inner],
        [names.mouth.teeth, split.teeth],
        [names.mouth.tongue, split.tongue],
        [names.mouth.lip, split.lip],
      ];
      for (const [id, part] of pieces) {
        const own = part && maskBounds(alphaMask(part, 8));
        if (part && own) set(id, crop(part, own), middle + (own.x + own.w / 2 - (all.x + all.w / 2)) / perUnit, top + (own.y - all.y) / perUnit);
        else if (character.parts.has(id)) removed.push(id);
      }
    } else if (box.kind === "mouth_rest" || box.kind === "mouth_round") {
      // A shut mouth is the line shown at rest; a round one is the pout.
      const bounds = maskBounds(alphaMask(image, 40));
      if (!bounds) {
        notes.push("입 상자에서 입을 찾지 못했습니다.");
        continue;
      }
      const only = crop(image, bounds);
      set(box.kind === "mouth_round" ? names.mouth.round : names.mouth.closed, only, middle, lipY - only.height / perUnit / 2);
    }
  }
  return { parts, removed, notes, perUnit };
}
