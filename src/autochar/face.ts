/**
 * Where things are on the face, from the anime face detector's 28 points. Every length the pipeline uses
 * is a multiple of the distance between the eyes, so nothing depends on one character's picture.
 * L/R follow the app: `eyeL` is on the viewer's right (the character's left).
 */
import type { Landmarks } from "../types";
import type { Mask, Pt, Raster, Rect } from "./raster";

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

const box = (x0: number, y0: number, x1: number, y1: number): Rect => ({
  x: Math.round(x0),
  y: Math.round(y0),
  w: Math.round(x1 - x0),
  h: Math.round(y1 - y0),
});

/** Widens a tall box (or heightens a wide one) so the image model gets a shape it draws well. */
export function limitAspect(r: Rect, max = 2.1): Rect {
  if (r.h > r.w * max) {
    const w = Math.ceil(r.h / max);
    return { ...r, x: r.x - Math.round((w - r.w) / 2), w };
  }
  if (r.w > r.h * max) return { ...r, h: Math.ceil(r.w / max) };
  return r;
}

export interface Crops {
  /** Head with some shoulders: layer split, closed eyes, open mouth, bare face. */
  head: Rect;
  body: Rect;
  front: Rect;
  rear: Rect;
}

export function cropsFor(figure: Rect, face: Face, crownY: number): Crops {
  const { g, mid, chin } = face;
  const left = figure.x,
    right = figure.x + figure.w,
    bottom = figure.y + figure.h;
  const pad = 0.35 * g;
  const headSide = Math.max(chin.y - crownY + 1.6 * g, 5 * g);
  const head = box(mid.x - headSide / 2, crownY - 0.4 * g, mid.x + headSide / 2, crownY - 0.4 * g + headSide);
  const body = limitAspect(box(left - pad, chin.y - 1.5 * g, right + pad, bottom + pad));
  const front = limitAspect(
    box(
      Math.max(left, mid.x - 4 * g) - pad,
      crownY - pad,
      Math.min(right, mid.x + 4 * g) + pad,
      Math.min(bottom, chin.y + 6 * g) + pad,
    ),
  );
  const rear = limitAspect(box(left - pad, crownY - pad, right + pad, bottom + pad));
  return { head, body, front, rear };
}

/** Output size of the image model for a crop: its shape at about `area` pixels, multiples of 16. */
export function drawingSize(crop: Rect, area = 1.6e6): { width: number; height: number } {
  const scale = Math.sqrt(area / (crop.w * crop.h));
  const snap = (v: number) => Math.min(2048, Math.max(256, Math.round((v * scale) / 16) * 16));
  return { width: snap(crop.w), height: snap(crop.h) };
}
