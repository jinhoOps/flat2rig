import { describe, expect, it } from "vitest";
import { defaultFraming, frameData, placeFrame, type FrameData, type Framing } from "../src/engine-live/framing";
import { stageUrl } from "../src/engine-live/logic";

const box = (id: string, x: number, y: number, w: number, h: number) => ({ id, bounds: { x, y, w, h } });

/** Eyes 100 apart at y 300, chin at 400, art down to `bottom`. */
const rig = (bottom: number, height = 2000) =>
  frameData({
    canvasWidth: 1000,
    canvasHeight: height,
    eyeLCenter: [550, 300],
    eyeRCenter: [450, 300],
    headPivot: [500, 375],
    neckPivot: [500, 425],
    parts: [
      box("back_hair", 250, 100, 500, 450),
      box("face_base", 380, 180, 240, 220),
      box("body_inner", 300, 420, 400, bottom - 420),
      box("arm_L", 200, 900, 600, 300),
    ],
  })!;

const view = { width: 900, height: 600 };
/** Where a rig point lands in the frame. */
const shown = (data: FrameData, framing: Framing, x: number, y: number, size = view) => {
  const p = placeFrame(data, framing, size);
  const scale = (p.width / data.width) * p.stretch;
  return { x: p.left + x * scale, y: p.top + y * scale, scale };
};

describe("framing", () => {
  it("does not make her smaller for a picture that is only seen in a skill", () => {
    const parts = [box("face_base", 380, 180, 240, 220), box("body", 300, 420, 400, 1400)];
    const data = (more: { id: string; bounds: { x: number; y: number; w: number; h: number }; framed?: boolean }[]) =>
      frameData({ canvasWidth: 1000, canvasHeight: 2000, eyeLCenter: [550, 300], eyeRCenter: [450, 300], headPivot: [500, 375], neckPivot: [500, 425], parts: [...parts, ...more] });
    const sword = box("body_sw_f0", 100, 400, 850, 60);
    expect(data([{ ...sword, framed: false }])).toEqual(data([]));
    expect(data([sword])).not.toEqual(data([]));
  });

  const full = rig(1900);

  it("takes the regions from the art and the face", () => {
    expect(full.fullBody).toBe(true);
    expect(full.cut).toBe(false);
    expect(full.full).toEqual({ x0: 200, y0: 100, x1: 800, y1: 1900 });
    // Down to five eye distances below the chin, as wide as what reaches into it.
    expect(full.upper).toEqual({ x0: 250, y0: 100, x1: 750, y1: 900 });
    // Short art: only a little more than half of what is below the chin.
    expect(rig(800).upper.y1).toBe(400 + (1200 - 400) * 0.55);
    expect(full.face).toEqual({ x0: 340, y0: 100, x1: 660, y1: 445 });
  });

  it("shows the upper body of a full-body character on the stage, all of it in the pet", () => {
    expect(defaultFraming(full, "stage")).toBe("upper");
    expect(defaultFraming(full, "pet")).toBe("full");
    const bust = rig(700, 700);
    expect(bust.fullBody).toBe(false);
    expect(defaultFraming(bust, "stage")).toBe("full");
  });

  it("fits each region inside the frame and centres it", () => {
    for (const framing of ["full", "upper", "face"] as const) {
      const region = full[framing];
      const a = shown(full, framing, region.x0, region.y0);
      const b = shown(full, framing, region.x1, region.y1);
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(b.x).toBeLessThanOrEqual(view.width);
      expect(b.y).toBeLessThanOrEqual(view.height);
      expect((a.x + b.x) / 2).toBeCloseTo(view.width / 2);
      expect((a.y + b.y) / 2).toBeCloseTo(view.height / 2);
      expect(Math.max((b.x - a.x) / view.width, (b.y - a.y) / view.height)).toBeCloseTo(0.95);
    }
  });

  it("draws the larger framing larger instead of stretching it", () => {
    const whole = placeFrame(full, "full", view);
    const face = placeFrame(full, "face", view);
    expect(face.width).toBeGreaterThan(whole.width * 3);
    expect(face.stretch).toBe(1);
    expect(face.width / face.height).toBeCloseTo(full.width / full.height);
  });

  it("stretches only past the largest drawing, keeping the same place", () => {
    const size = { width: 900, height: 2000 };
    const sharp = placeFrame(full, "face", size, 1);
    const dense = placeFrame(full, "face", size, 2);
    expect(dense.height).toBe(2400);
    expect(dense.width * dense.stretch).toBeCloseTo(sharp.width * sharp.stretch);
    expect(dense.left).toBe(sharp.left);
  });

  it("stands art cut off by its canvas on the bottom of the frame", () => {
    const cut = rig(700, 700);
    const wide = { width: 300, height: 900 };
    expect(cut.cut).toBe(true);
    expect(shown(cut, "full", 500, 700, wide).y).toBeCloseTo(wide.height);
    expect(shown(full, "full", 500, 1900, wide).y).toBeLessThan(wide.height);
  });

  it("pins the engine's view only on the framed address", () => {
    expect(stageUrl("http://x")).toBe("http://x/?obs=1&mode=manual");
    expect(stageUrl("http://x", true)).toBe("http://x/?obs=1&mode=manual&zoom=1&panX=0&panY=0");
    // The engine reads `char` at load, so the first frame already draws that character.
    expect(stageUrl("http://x", true, "f2r-chloe")).toBe("http://x/?obs=1&mode=manual&zoom=1&panX=0&panY=0&char=f2r-chloe");
  });
});
