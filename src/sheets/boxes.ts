/**
 * Replacing single parts of a finished character from any picture: the user draws a box and says what is
 * in it. The part is cut off its ground, scaled by the eye distance and set where the part it replaces
 * was. Coordinates of placed parts are the character's own (rig units); textures keep the picture's
 * resolution.
 */
import { dropIslands, lensFloor, SMILE_DEPTH, SMILE_WIDTH, smileDrop } from "./layers";
import { keyFlat, keyLocal } from "./matte";
import { marks, splitMouth, splitPair, type Piece } from "./parts";
import { alphaMask, crop, maskBounds, type Raster, type Rect, type Rgb } from "./raster";

export type BoxKind = "eyes_smile" | "eyes_closed" | "mouth_talk" | "mouth_rest" | "mouth_round";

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
  mouth: Record<"closed" | "round" | "inner" | "teeth" | "tongue" | "lip", string>;
}

export const ENGINE_NAMES: PartNames = {
  closed: (side) => `eye_${side}_closed`,
  white: (side) => `eye_${side}_sclera`,
  lashes: (side) => `eye_${side}_lashes_upper`,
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

export function replaceFromBoxes(sheet: Raster, boxes: readonly Box[], character: Character, names: PartNames = ENGINE_NAMES): Replacement {
  const parts = new Map<string, Placed>();
  const removed: string[] = [];
  const notes: string[] = [];
  const distance = Math.hypot(character.eyeL.x - character.eyeR.x, character.eyeL.y - character.eyeR.y);
  const cuts = boxes.map((drawn) => {
    const box = { ...drawn, rect: roomy(drawn.rect, sheet) };
    return { box, image: lift(sheet, box) };
  });
  const pairs = cuts.filter((c) => c.box.kind.startsWith("eyes")).map((c) => ({ ...c, pair: splitPair(c.image) }));
  // The picture's scale: its closed or smiling eye as wide as the open eye's lash. Sheets often set the two
  // farther apart than the open eyes, so their spacing only serves when there is no lash to go by.
  const sides = ["R", "L"] as const;
  const eyes = pairs.map((p) => {
    // Cheek hatching and specks of light inside the box are not part of the eye.
    const images = p.pair?.map((piece) => {
      const clean = dropIslands(texture(piece), piece.bounds.w, 0.008);
      return crop(clean, maskBounds(alphaMask(clean, 8))!);
    });
    const fits = images?.flatMap((image, i) => {
      const lash = character.parts.get(names.lashes(sides[i]))?.bounds;
      return lash ? [marks(image)[0].bounds.w / (lash.w * SMILE_WIDTH.fit)] : [];
    });
    return { ...p, images, fit: fits?.length ? fits.reduce((a, b) => a + b, 0) / fits.length : 0 };
  });
  const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
  let perUnit = mean(eyes.flatMap((p) => (p.fit ? [p.fit] : [])));
  perUnit ||= mean(eyes.flatMap((p) => (p.pair ? [(p.pair[1].bounds.x + p.pair[1].bounds.w / 2 - (p.pair[0].bounds.x + p.pair[0].bounds.w / 2)) / distance] : [])));
  if (!perUnit) {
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

  for (const { box, images, fit } of eyes) {
    if (!images) {
      notes.push("눈 상자에서 두 눈을 나누지 못했습니다. 두 눈이 모두 들어가게 지정해 주세요.");
      continue;
    }
    const per = fit || perUnit;
    for (const [i, side] of sides.entries()) {
      const id = names.closed(side);
      const old = character.parts.get(id)?.bounds;
      const eye = side === "L" ? character.eyeL : character.eyeR;
      const image = images[i];
      const open = character.parts.get(names.white(side))?.bounds;
      let top = (old ? old.y + old.h / 2 : eye.y) - image.height / per / 2;
      const x = old ? old.x + old.w / 2 : eye.x;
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
          top += smileDrop(image, side, at, floor, open.h * SMILE_DEPTH * k) / k;
        }
      }
      set(id, image, x, top, per);
    }
    notes.push(box.kind === "eyes_smile" ? "눈웃음을 바꿨습니다." : "감은 눈을 바꿨습니다.");
  }

  // A mouth hangs from the lip line of the present one.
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
      notes.push("말하는 입을 바꿨습니다.");
    } else if (box.kind === "mouth_rest" || box.kind === "mouth_round") {
      // A shut mouth is the line shown at rest; a round one is the pout.
      const bounds = maskBounds(alphaMask(image, 40));
      if (!bounds) {
        notes.push("입 상자에서 입을 찾지 못했습니다.");
        continue;
      }
      const only = crop(image, bounds);
      set(box.kind === "mouth_round" ? names.mouth.round : names.mouth.closed, only, middle, lipY - only.height / perUnit / 2);
      notes.push(box.kind === "mouth_round" ? "오므린 입을 바꿨습니다." : "다문 입을 바꿨습니다.");
    }
  }
  return { parts, removed, notes, perUnit };
}
