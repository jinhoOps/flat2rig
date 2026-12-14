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

/** Removes pieces smaller than a fraction of the eye distance squared. */
export function dropIslands(r: Raster, g: number, share = 0.012): Raster {
  const kept = keepComponents(alphaMask(r, 8), (c) => c.size >= g * g * share);
  const out = createRaster(r.width, r.height);
  for (let i = 0; i < kept.data.length; i++) if (kept.data[i]) out.data.set(r.data.subarray(i * 4, i * 4 + 4), i * 4);
  return out;
}
