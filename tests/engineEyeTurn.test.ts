import { describe, expect, it } from "vitest";
import { drawClosedEye } from "../src/engine-pack/closedEye";
import { softTurnReason, turnSigns, type TurnSigns } from "../src/engine-pack/headTurn";

const W = 100,
  H = 100;
type Point = { x: number; y: number };

/** Full-canvas RGBA filled wherever `inside` holds for the pixel centre. */
function paint(inside: (x: number, y: number) => boolean, color = [20, 10, 40]) {
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) if (inside(x + 0.5, y + 0.5)) out.set([...color, 255], (y * W + x) * 4);
  return out;
}

/** The pixel centres of `rgba` along the face's axes, for a head tilted by `angle`. */
function onFace(rgba: Uint8ClampedArray, angle: number) {
  const points: { u: number; v: number; alpha: number; i: number }[] = [];
  for (let i = 0; i < W * H; i++) {
    if (!rgba[i * 4 + 3]) continue;
    const x = (i % W) + 0.5 - 50,
      y = Math.floor(i / W) + 0.5 - 50;
    points.push({
      u: x * Math.cos(angle) + y * Math.sin(angle),
      v: y * Math.cos(angle) - x * Math.sin(angle),
      alpha: rgba[i * 4 + 3],
      i,
    });
  }
  return points;
}

describe("drawn closed eye", () => {
  for (const degrees of [0, 20]) {
    it(`arcs gently upward from the lash's own shape, head tilted ${degrees}°`, () => {
      const angle = (degrees * Math.PI) / 180;
      const to = (u: number, v: number): Point => ({
        x: 50 + u * Math.cos(angle) - v * Math.sin(angle),
        y: 50 + u * Math.sin(angle) + v * Math.cos(angle),
      });
      const local = (x: number, y: number) => ({
        u: (x - 50) * Math.cos(angle) + (y - 50) * Math.sin(angle),
        v: (y - 50) * Math.cos(angle) - (x - 50) * Math.sin(angle),
      });
      // A 30 px wide, 3 px thick upper lash over an eye opening 20 px deep.
      const lash = paint((x, y) => {
        const p = local(x, y);
        return Math.abs(p.u) <= 15 && p.v >= -10 && p.v <= -7;
      });
      const white = paint((x, y) => {
        const p = local(x, y);
        return Math.abs(p.u) <= 14 && p.v >= -10 && p.v <= 10;
      }, [255, 255, 255]);
      const drawn = drawClosedEye(lash, white, W, H, to(20, 0), to(-20, 0))!;
      const points = onFace(drawn, angle);
      expect(Math.min(...points.map((p) => p.u))).toBeGreaterThan(-16.5);
      expect(Math.max(...points.map((p) => p.u))).toBeLessThan(16.5);
      expect(Math.max(...points.map((p) => p.u)) - Math.min(...points.map((p) => p.u))).toBeGreaterThan(27);
      // ^: the middle is higher than the ends, and the whole line stays within the eye.
      const meanV = (from: number, to: number) => {
        const band = points.filter((p) => Math.abs(p.u) >= from && Math.abs(p.u) <= to);
        return band.reduce((s, p) => s + p.v * p.alpha, 0) / band.reduce((s, p) => s + p.alpha, 0);
      };
      expect(meanV(12, 15) - meanV(0, 3)).toBeGreaterThan(3);
      // Low: the arc rises 15–22 % of the width, between the eye's centre (v 0) and the lid line (v 6).
      expect(meanV(14, 15.5) - meanV(0, 1)).toBeLessThan(0.22 * 31);
      expect(Math.min(...points.map((p) => p.v))).toBeGreaterThan(-2.5);
      expect(Math.max(...points.map((p) => p.v))).toBeLessThan(8);
      // Tapered ends, in the lash's colour.
      const ink = (from: number, to: number) =>
        points.filter((p) => p.u >= from && p.u < to).reduce((s, p) => s + p.alpha, 0);
      expect(ink(-15, -12)).toBeLessThan(ink(-1.5, 1.5) * 0.7);
      const i = points.find((p) => p.alpha === 255)!.i;
      expect(Array.from(drawn.slice(i * 4, i * 4 + 3))).toEqual([20, 10, 40]);
    });
  }

  it("is fine at the inner corner and heaviest past the middle, on either eye", () => {
    // The lash is 30 px wide around x 70 (the character's left eye) or x 30 (the right).
    for (const [centre, outward] of [[70, 1], [30, -1]]) {
      const lash = paint((x, y) => Math.abs(x - centre) <= 15 && y >= 40 && y <= 43);
      const drawn = drawClosedEye(lash, undefined, W, H, { x: 70, y: 50 }, { x: 30, y: 50 })!;
      const ink = (from: number, to: number) =>
        onFace(drawn, 0)
          .filter((p) => outward * (p.u + 50 - centre) >= from && outward * (p.u + 50 - centre) < to)
          .reduce((s, p) => s + p.alpha, 0);
      expect(ink(2, 6)).toBeGreaterThan(ink(-6, -2));
      expect(ink(-15, -11)).toBeLessThan(ink(2, 6));
      expect(ink(11, 15)).toBeLessThan(ink(2, 6));
    }
  });

  it("draws nothing without a lash", () => {
    const empty = new Uint8ClampedArray(W * H * 4);
    expect(drawClosedEye(empty, undefined, W, H, { x: 60, y: 50 }, { x: 40, y: 50 })).toBeUndefined();
  });
});

describe("automatic head turn", () => {
  const good: TurnSigns = { edgeCut: 0, rearBehind: 1, skinUnderBangs: 1, oneFrontSheet: false };

  it("turns fully only when nothing the turn uncovers is missing", () => {
    expect(softTurnReason(good)).toBeUndefined();
    expect(softTurnReason({ ...good, rearBehind: 0.01 })).toBe(
      "뒷머리가 얼굴 뒤로 이어져 있지 않아 고개를 약하게 돌립니다.",
    );
    expect(softTurnReason({ ...good, edgeCut: 1.8, rearBehind: 0 })).toBe(
      "머리카락이 캔버스 끝에서 잘려 있고, 뒷머리가 얼굴 뒤로 이어져 있지 않아 고개를 약하게 돌립니다.",
    );
    expect(softTurnReason({ ...good, skinUnderBangs: 0.5 })).toContain("앞머리 밑 얼굴이");
    expect(softTurnReason({ ...good, oneFrontSheet: true })).toContain("한 장이라");
  });

  const eyeL = { x: 60, y: 50 },
    eyeR = { x: 40, y: 50 };
  const marks = { eyeL, eyeR, chin: { x: 50, y: 72 }, crown: { x: 50, y: 20 } };
  const box = (x0: number, y0: number, x1: number, y1: number) =>
    paint((x, y) => x > x0 && x < x1 && y > y0 && y < y1);
  const layers = (extra: Record<string, Uint8ClampedArray> = {}) =>
    Object.entries({
      back_hair: box(25, 18, 75, 80),
      face_base: box(33, 22, 67, 72),
      hair_bangs: box(30, 18, 70, 45),
      hair_side_L: box(65, 30, 72, 85),
      ...extra,
    }).map(([id, data]) => ({ id, data }));

  it("measures complete art as ready", () => {
    const signs = turnSigns(layers(), W, H, marks);
    expect(signs).toEqual({ edgeCut: 0, rearBehind: 1, skinUnderBangs: 1, oneFrontSheet: false });
  });

  it("measures a cut crown, missing rear hair, bare forehead and a single front sheet", () => {
    expect(turnSigns(layers({ hair_bangs: box(30, 0, 70, 45) }), W, H, marks).edgeCut).toBeCloseTo(2);
    expect(turnSigns(layers({ back_hair: box(25, 60, 75, 90) }), W, H, marks).rearBehind).toBe(0);
    expect(turnSigns(layers({ face_base: box(33, 45, 67, 72) }), W, H, marks).skinUnderBangs).toBe(0);
    const sheet = layers({ hair_bangs: box(30, 18, 70, 90) }).filter((l) => l.id !== "hair_side_L");
    expect(turnSigns(sheet, W, H, marks).oneFrontSheet).toBe(true);
  });
});
