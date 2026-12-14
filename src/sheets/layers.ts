/** A part as it goes into the project, and the few shapes several steps share. */
import type { Face } from "./face";
import { alphaMask, createRaster, keepComponents, type Pt, type Raster } from "./raster";

export interface Layer {
  /** flat2rig part id. */
  id: string;
  image: Raster;
  /** Shown only in some state (closed eyes, open mouth): the engine hides it at rest. */
  state?: boolean;
  /** Drawn for the smile itself (눈웃음), not a closed eye standing in. */
  smile?: boolean;
}

export type Side = "L" | "R";
/** `L` is on the viewer's right (the character's left). */
export const SIDES: Side[] = ["R", "L"];

/** The opening of one eye, from its outline points (sorted around their middle). */
/** How far down the open eye a smiling eye sits, from the upper lid line, when the app places it itself. */
export const SMILE_DEPTH = 0.3;

export function eyeOpening(face: Face, side: Side, grow = 1): Pt[] {
  const rim = side === "L" ? face.rimL : face.rimR;
  const c = {
    x: rim.reduce((s, p) => s + p.x, 0) / rim.length,
    y: rim.reduce((s, p) => s + p.y, 0) / rim.length,
  };
  return [...rim]
    .sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x))
    .map((p) => ({ x: c.x + (p.x - c.x) * grow, y: c.y + (p.y - c.y) * grow }));
}

/** A smiling eye drawn by someone else is fitted to the width of the open eye's upper lash, within this. */
export const SMILE_WIDTH = { least: 0.9, fit: 0.95, most: 1 };

/** The lowest drawn row in each column of a pair of glasses: the lower rims. */
export function lensFloor(glasses: Raster): (x: number) => number | undefined {
  const floor = new Array<number | undefined>(glasses.width);
  for (let y = 0; y < glasses.height; y++)
    for (let x = 0; x < glasses.width; x++) if (glasses.data[(y * glasses.width + x) * 4 + 3] > 60) floor[x] = y;
  return (x) => floor[Math.round(x)];
}

/**
 * With glasses a smiling eye sits lower, up to `most`, but only as far as the tail of its lash stays
 * above the lower rim. `at` turns a pixel of the drawing into the coordinates `floor` answers in.
 */
export function smileDrop(shut: Raster, side: Side, at: (x: number, y: number) => Pt, floor: (x: number) => number | undefined, most: number): number {
  const stroke = keepComponents(alphaMask(shut, 127), (_, n) => n === 0);
  const columns: number[] = [];
  for (let x = 0; x < shut.width; x++) for (let y = shut.height - 1; y >= 0; y--) if (stroke.data[y * shut.width + x]) {
    columns[x] = y;
    break;
  }
  const drawn = Object.keys(columns).map(Number);
  const tail = Math.ceil(drawn.length * 0.15);
  let room = most;
  // The tail is the outer end: the left one of the eye on the viewer's left.
  for (const x of side === "R" ? drawn.slice(0, tail) : drawn.slice(-tail)) {
    const p = at(x, columns[x] + 1);
    const rim = floor(p.x);
    if (rim !== undefined) room = Math.min(room, rim - p.y);
  }
  return Math.max(0, room);
}

/** Removes pieces smaller than a fraction of the eye distance squared. */
export function dropIslands(r: Raster, g: number, share = 0.012): Raster {
  const kept = keepComponents(alphaMask(r, 8), (c) => c.size >= g * g * share);
  const out = createRaster(r.width, r.height);
  for (let i = 0; i < kept.data.length; i++) if (kept.data[i]) out.data.set(r.data.subarray(i * 4, i * 4 + 4), i * 4);
  return out;
}
