/**
 * Face landmarks read off a layered PSD: the layers already say where the eyes, mouth and face are.
 * Character L is screen right. Only alpha is used, so canvas size and framing do not matter.
 */
import type { LandmarkId, Landmarks, LandmarkProvenance, Point } from "./types";

export interface LandmarkLayer {
  /** flat2rig part id. */
  id: string;
  /** Straight RGBA crop at `left`, `top` on the canvas. */
  rgba: Uint8ClampedArray;
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Alpha above this is drawing; below it, soft edges and stray specks. */
const SOLID = 64;

function boxOf(layers: readonly LandmarkLayer[], keep: (x: number) => boolean = () => true): Box | null {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const l of layers)
    for (let y = 0; y < l.height; y++)
      for (let x = 0; x < l.width; x++) {
        if (l.rgba[(y * l.width + x) * 4 + 3] <= SOLID) continue;
        const cx = l.left + x;
        if (!keep(cx + 0.5)) continue;
        const cy = l.top + y;
        if (cx < box.x0) box.x0 = cx;
        if (cy < box.y0) box.y0 = cy;
        if (cx + 1 > box.x1) box.x1 = cx + 1;
        if (cy + 1 > box.y1) box.y1 = cy + 1;
      }
  return box.x1 > box.x0 ? box : null;
}

const centre = (b: Box): Point => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });

/** The layer that says best where an eye is comes first: the iris sits where the eye looks from. */
const EYE_PIECES = ["iris", "white", "upper", "all", "closed"];
const MOUTH = /^mouth_(all|upper|lower|inner)$/;
const FACE = /^face(_\d+|_overlay(_\d+)?)?$/;

/** Chin below the eye line, in eye distances, that a face layer can plausibly end at. */
const CHIN_RANGE = [0.45, 1.6] as const;

/** Eye line to the top of the skull, in eye distances. */
const SKULL = 1.5;

export interface LayerLandmarks {
  landmarks: Landmarks;
  provenance: LandmarkProvenance;
}

/**
 * Landmarks from the layers, or null when they do not show two eyes. What no layer shows is worked
 * out from the rest and marked "estimated".
 */
export function landmarksFromLayers(layers: readonly LandmarkLayer[]): LayerLandmarks | null {
  const eye = (side: "L" | "R"): Point | null => {
    for (const piece of EYE_PIECES) {
      const box = boxOf(layers.filter((l) => l.id === `eye${side}_${piece}`));
      if (box) return centre(box);
    }
    return null;
  };
  const eyeL = eye("L"),
    eyeR = eye("R");
  if (!eyeL || !eyeR || eyeL.x <= eyeR.x) return null;
  const gap = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y);
  const mid = { x: (eyeL.x + eyeR.x) / 2, y: (eyeL.y + eyeR.y) / 2 };
  const down = { x: -(eyeL.y - eyeR.y) / gap, y: (eyeL.x - eyeR.x) / gap };
  const below = (v: number): Point => ({ x: mid.x + down.x * v * gap, y: mid.y + down.y * v * gap });
  const depth = (p: Point) => ((p.x - mid.x) * down.x + (p.y - mid.y) * down.y) / gap;

  const mouthBox = boxOf(layers.filter((l) => MOUTH.test(l.id)));
  const drawnMouth = mouthBox && depth(centre(mouthBox)) > 0.15 ? centre(mouthBox) : null;

  // The chin is the lowest the face reaches under the eyes and mouth; ears and neck shade lie off to the side.
  const face = boxOf(
    layers.filter((l) => FACE.test(l.id)),
    (x) => Math.abs(x - (drawnMouth?.x ?? mid.x)) <= gap * 0.15,
  );
  const faceEnd = face ? depth({ x: drawnMouth?.x ?? mid.x, y: face.y1 }) : NaN;
  const drawnChin =
    faceEnd >= CHIN_RANGE[0] && faceEnd <= CHIN_RANGE[1] && (!drawnMouth || faceEnd > depth(drawnMouth));
  const chin = drawnChin ? below(faceEnd) : below(drawnMouth ? Math.min(CHIN_RANGE[1], depth(drawnMouth) * 1.45) : 1);
  const mouth = drawnMouth ?? below(depth(chin) * 0.68);

  // The top of the head, not of a hood or a tall hairdo standing above it.
  const head = boxOf(layers, (x) => Math.abs(x - mid.x) <= gap);
  const top = head && head.y0 < mid.y ? head.y0 : null;
  const crown = { x: mid.x, y: Math.max(0, top ?? 0, mid.y - gap * SKULL) };

  const source = (read: unknown): "layer" | "estimated" => (read ? "layer" : "estimated");
  return {
    landmarks: { eyeL, eyeR, mouth, chin, crown },
    provenance: {
      eyeL: "layer",
      eyeR: "layer",
      mouth: source(drawnMouth),
      chin: source(drawnChin),
      crown: source(top !== null),
    },
  };
}

/** Whether the face itself (not only hair) says where every point the head moves by is. */
export function faceFromLayers(provenance: LandmarkProvenance | undefined): boolean {
  const ids: LandmarkId[] = ["eyeL", "eyeR", "mouth", "chin"];
  return !!provenance && ids.every((id) => provenance[id] !== "estimated");
}
