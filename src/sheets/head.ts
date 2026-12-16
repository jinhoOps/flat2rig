/** Where the face, the neck and the hair's side locks are, from the face points and the sheets' own shapes. */
import type { Face } from "./face";
import { SIDES, type Layer } from "./layers";
import {
  alphaMask,
  area,
  cut,
  ellipseMask,
  keepComponents,
  maskFrom,
  medianColor,
  or,
  polygonMask,
  subtract,
  type Mask,
  type Raster,
  type Rgb,
} from "./raster";

/**
 * The bald head above and inside the jaw line. The detector's jaw points are rough on some styles, so
 * where the sheet has its drawn jaw line near them, the line itself is the edge.
 */
export function faceRegion(body: Raster, face: Face): Mask {
  const { width, height, data } = body;
  const { jaw, g, chin, mid, mouth } = face;
  // Grown a little so the outline drawn on the jaw is included.
  const out = jaw.map((p) => ({ x: mid.x + (p.x - mid.x) * 1.07, y: mid.y + (p.y - mid.y) * 1.07 }));
  const first = out[0],
    last = out[out.length - 1];
  const rough = polygonMask(
    width,
    height,
    [
      { x: first.x - g * 1.2, y: 0 },
      { x: first.x - g * 1.2, y: first.y },
      ...out,
      { x: last.x + g * 1.2, y: last.y },
      { x: last.x + g * 1.2, y: 0 },
    ].map((p) => ({ x: p.x, y: Math.min(p.y, chin.y + g * 0.12) })),
  );
  const skin = skinColor(body, face);
  const line = skin[0] * 0.3 + skin[1] * 0.59 + skin[2] * 0.11 - 70;
  const lum = (x: number, y: number) => {
    const k = (Math.min(height - 1, y) * width + x) * 4;
    return data[k + 3] > 200 ? data[k] * 0.3 + data[k + 1] * 0.59 + data[k + 2] * 0.11 : 255;
  };
  const isLine = (x: number, y: number) => lum(x, y) < line;
  // The face takes the whole stroke with its soft lower edge: any of it left on the neck or the clothes
  // would show as dashes under the chin once the head moves.
  const most = Math.max(3, Math.round(g * 0.08));
  const below = (x: number, at: number) => {
    let y = at + 1;
    while (y < Math.min(height, at + most) && isLine(x, y)) y++;
    // One soft row more, if it still fades from the line: flat neck shading is not part of the stroke.
    return lum(x, y) < lum(x, y + 1) - 12 ? y + 1 : y;
  };
  /**
   * The upper edge of the line met first, going down from `from` no further than `to`. The upper one:
   * where the neck's outline starts off the jaw, the lower edge would run away down it.
   */
  const find = (x: number, from: number, to: number) => {
    for (let y = Math.max(0, from); y <= Math.min(height - 1, to); y++) if (isLine(x, y)) return y;
    return -1;
  };
  // Followed outwards from the chin a few pixels at a time, so it never jumps to a collar or the neck's sides.
  const step = Math.max(2, Math.round(g * 0.04));
  const middle = Math.round(mid.x);
  const under = find(middle, Math.round(mouth.y + g * 0.12), Math.round(chin.y + g * 0.35));
  if (under < 0) return rough;
  const top = Math.max(0, Math.round(mouth.y - g * 0.3));
  for (const way of [1, -1]) {
    let at = under,
      x = middle,
      missed = 0;
    for (; x >= 0 && x < width && Math.abs(x - middle) < g * 0.9; x += way) {
      const found = find(x, at - step, at + step);
      // A drawn line thins out here and there: it is lost only after several columns without it.
      if (found < 0 && ++missed > step) break;
      if (found >= 0) {
        at = found;
        missed = 0;
      }
      const end = below(x, at);
      for (let y = top; y < height; y++) rough.data[y * width + x] = y < end ? 255 : 0;
    }
    // A jaw only rises from there outwards, so nothing of the face lies lower than where the line was lost.
    for (; x >= 0 && x < width; x += way) for (let y = below(Math.min(width - 1, Math.max(0, x)), at); y < height; y++) rough.data[y * width + x] = 0;
  }
  return rough;
}

export function skinColor(picture: Raster, face: Face): Rgb {
  const cheek = (eye: Face["eyeL"]) =>
    ellipseMask(picture.width, picture.height, { x: eye.x, y: eye.y + face.g * 0.45 }, face.g * 0.18, face.g * 0.12);
  return medianColor(picture, or(cheek(face.eyeL), cheek(face.eyeR))) ?? [240, 215, 205];
}

/**
 * The front hair sheet as bangs and side locks. Only a strand drawn apart from the rest becomes a lock of
 * its own, to move on its own: a cut through drawn hair tears into steps as soon as the two sides move.
 */
export function splitLocks(hair: Raster, face: Face): Layer[] {
  const { g, mid } = face;
  const solid = alphaMask(hair, 8);
  const out: Layer[] = [];
  let bangs = hair;
  for (const side of SIDES) {
    const lock = keepComponents(solid, (c) => {
      const off = side === "L" ? c.cx - mid.x : mid.x - c.cx;
      return off > g * 0.6 && c.bounds.y + c.bounds.h > mid.y + g * 0.45 && c.size > g * g * 0.05;
    });
    if (area(lock) < g * g * 0.2) continue;
    out.push({ id: `hair_side_${side}`, image: cut(hair, lock) });
    bangs = cut(bangs, subtract(maskFrom(hair.width, hair.height, () => true), lock));
  }
  return [...out, { id: "hair", image: bangs }];
}
