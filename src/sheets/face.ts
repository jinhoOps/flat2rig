/**
 * Where things are on the face, from the anime face detector's 28 points. Every length the importer uses
 * is a multiple of the distance between the eyes, so nothing depends on one character's picture.
 * L/R follow the app: `eyeL` is on the viewer's right (the character's left).
 */
import type { Landmarks } from "../types";
import type { Mask, Pt, Raster } from "./raster";

export interface FaceDetection {
  bbox: [number, number, number, number];
  score: number;
  points: { x: number; y: number; score: number }[];
  landmarks: Pick<Landmarks, "eyeL" | "eyeR" | "mouth" | "chin" | "crown">;
}

export interface Face {
  eyeL: Pt;
  eyeR: Pt;
  mouth: Pt;
  chin: Pt;
  crown: Pt;
  /** Between the eyes. */
  mid: Pt;
  /** Eye distance: the unit of every length below. */
  g: number;
  /** Outline points of each eye. */
  rimL: Pt[];
  rimR: Pt[];
  /** Jaw outline, viewer's left to right through the chin. */
  jaw: Pt[];
  browL: Pt[];
  browR: Pt[];
}

/** Scales a detection made on the input picture to the working canvas (`scale`, then shifted). */
export function faceFrom(d: FaceDetection, scale = 1, dx = 0, dy = 0): Face {
  if (d.points.length !== 28) throw new Error(`얼굴 기준점이 28개가 아닙니다(${d.points.length}).`);
  const at = (p: Pt): Pt => ({ x: p.x * scale + dx, y: p.y * scale + dy });
  const pts = (ids: number[]) => ids.map((i) => at(d.points[i]));
  const lm = d.landmarks;
  const eyeL = at(lm.eyeL),
    eyeR = at(lm.eyeR);
  return {
    eyeL,
    eyeR,
    mouth: at(lm.mouth),
    chin: at(lm.chin),
    crown: at(lm.crown),
    mid: { x: (eyeL.x + eyeR.x) / 2, y: (eyeL.y + eyeR.y) / 2 },
    g: Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y),
    rimR: pts([11, 12, 13, 14, 15, 16]),
    rimL: pts([17, 18, 19, 20, 21, 22]),
    jaw: pts([0, 1, 2, 3, 4]),
    browR: pts([5, 6, 7]),
    browL: pts([8, 9, 10]),
  };
}

/** Top of the figure in the columns above the face: the real crown, hair and headwear included. */
export function figureCrown(figure: Raster | Mask, face: Face): number {
  const { width, height, data } = figure;
  const step = data.length === width * height ? 1 : 4;
  const x0 = Math.max(0, Math.round(face.mid.x - face.g)),
    x1 = Math.min(width - 1, Math.round(face.mid.x + face.g));
  for (let y = 0; y < height; y++)
    for (let x = x0; x <= x1; x++) if (data[(y * width + x) * step + step - 1] > 127) return y;
  return Math.max(0, Math.round(face.crown.y));
}
