import { describe, expect, it } from "vitest";
import {
  ARM_MAX,
  armElevation,
  createArms,
  DEAD_DEG,
  elevationToValue,
  handsOpen,
  LOST_MS,
  OPEN_OFF_MS,
  OPEN_ON_MS,
  REST_DEG,
  type Pose,
} from "../src/cast/arms";

const ASPECT = 4 / 3;

/**
 * A person facing the camera in an unmirrored frame: their left is on the right of the picture.
 * `left`/`right` are the angles of their arms from straight down, outwards.
 */
function pose(left: number, right: number, opts: { tilt?: number; wrist?: boolean; elbow?: boolean } = {}): Pose {
  const { tilt = 0, wrist = true, elbow = true } = opts;
  const t = (tilt * Math.PI) / 180;
  const point = (x: number, y: number, seen: boolean): [number, number, number] => {
    // Rotated as one body around the middle of the shoulders, in square pixels.
    const rx = x * Math.cos(t) - y * Math.sin(t);
    const ry = x * Math.sin(t) + y * Math.cos(t);
    return [(0.6 + rx) / ASPECT, 0.4 + ry, seen ? 0.95 : 0.1];
  };
  const limb = (side: 1 | -1, deg: number, length: number, seen: boolean) => {
    const a = (deg * Math.PI) / 180;
    return point(side * (0.2 + length * Math.sin(a)), length * Math.cos(a), seen);
  };
  return [
    point(0.2, 0, true),
    point(-0.2, 0, true),
    limb(1, left, 0.25, elbow),
    limb(-1, right, 0.25, elbow),
    limb(1, left, 0.45, wrist),
    limb(-1, right, 0.45, wrist),
  ];
}

/** Steps a steady pose for a while and returns the last result. */
function hold(arms: ReturnType<typeof createArms>, p: Pose, from: number, ms = 2000) {
  let out = arms.step(p, from, ASPECT);
  for (let t = from + 80; t <= from + ms; t += 80) out = arms.step(p, t, ASPECT);
  return out;
}

describe("arm angle", () => {
  it.each([0, 45, 90, 150, 180])("reads %i degrees on both sides", (deg) => {
    expect(armElevation(pose(deg, deg), "left", ASPECT)).toBeCloseTo(deg, 0);
    expect(armElevation(pose(deg, deg), "right", ASPECT)).toBeCloseTo(deg, 0);
  });

  it("is measured against the shoulder line, so leaning does not count", () => {
    for (const tilt of [-25, 25]) expect(armElevation(pose(60, 30, { tilt }), "left", ASPECT)).toBeCloseTo(60, 0);
  });

  it("uses the wrist or the elbow alone when the other is out of the picture", () => {
    expect(armElevation(pose(70, 0, { elbow: false }), "left", ASPECT)).toBeCloseTo(70, 0);
    expect(armElevation(pose(70, 0, { wrist: false }), "left", ASPECT)).toBeCloseTo(70, 0);
    expect(armElevation(pose(70, 0, { elbow: false, wrist: false }), "left", ASPECT)).toBeNull();
    expect(armElevation([], "left", ASPECT)).toBeNull();
  });

  it("does not trust points the model guessed outside the picture", () => {
    // As PoseLandmarker reports someone leaning in: elbows off both sides, still "visible".
    const close: Pose = [
      [0.78, 0.83, 0.99],
      [0.24, 0.83, 0.98],
      [1.22, 0.64, 0.95],
      [-0.16, 0.69, 0.92],
      [1.24, 0.61, 0.78],
      [0.1, 0.64, 0.64],
    ];
    expect(armElevation(close, "left", ASPECT)).toBeNull();
    expect(armElevation(close, "right", ASPECT)).toBeNull();
    // A hand above the picture leaves the elbow to speak for the arm.
    const high = pose(70, 0);
    high[4] = [high[4][0], -0.3, 0.95];
    expect(armElevation(high, "left", ASPECT)).toBeCloseTo(70, 0);
  });
});

describe("arm values", () => {
  it("has a dead zone around the rest and a limit", () => {
    expect(elevationToValue(REST_DEG)).toBe(0);
    expect(elevationToValue(REST_DEG + DEAD_DEG)).toBe(0);
    expect(elevationToValue(REST_DEG - DEAD_DEG)).toBe(0);
    expect(elevationToValue(REST_DEG + DEAD_DEG + 10)).toBeGreaterThan(0);
    expect(elevationToValue(0)).toBeLessThan(0);
    expect(elevationToValue(180)).toBe(ARM_MAX);
    expect(elevationToValue(-90)).toBe(-ARM_MAX);
  });

  it("mirrors: the streamer's right arm is the character's left", () => {
    expect(hold(createArms(), pose(REST_DEG, 150), 0).values).toEqual({ ParamArmL: ARM_MAX, ParamArmR: 0 });
    expect(hold(createArms(), pose(150, REST_DEG), 0).values).toEqual({ ParamArmL: 0, ParamArmR: ARM_MAX });
  });

  it("moves smoothly, not at once", () => {
    const arms = createArms();
    hold(arms, pose(REST_DEG, REST_DEG), 0);
    const first = arms.step(pose(REST_DEG, 150), 2080, ASPECT).values.ParamArmL;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(ARM_MAX);
  });

  it("holds a lost arm for a moment, then eases back to 0", () => {
    const arms = createArms();
    hold(arms, pose(150, 150), 0);
    const held = arms.step([], 2000 + LOST_MS - 100, ASPECT);
    expect(held).toEqual({ values: { ParamArmL: ARM_MAX, ParamArmR: ARM_MAX }, seen: true, open: true });
    const easing = arms.step([], 2000 + LOST_MS + 100, ASPECT);
    expect(easing.seen).toBe(false);
    expect(easing.values.ParamArmL).toBeLessThan(ARM_MAX);
    expect(easing.values.ParamArmL).toBeGreaterThan(0);
    expect(hold(arms, [], 3000).values).toEqual({ ParamArmL: 0, ParamArmR: 0 });
  });

  it("goes as far as the character's own limit, 0.6 without one", () => {
    const up = pose(150, 150);
    expect(hold(createArms(0.8), up, 0).values).toEqual({ ParamArmL: 0.8, ParamArmR: 0.8 });
    expect(hold(createArms(), up, 0).values).toEqual({ ParamArmL: 0.6, ParamArmR: 0.6 });
    expect(hold(createArms(undefined), pose(0, 0), 0).values.ParamArmL).toBeGreaterThanOrEqual(-0.6);
  });
});

/** Shoulders 0.4 wide at y 0.4 (square pixels), the wrists and elbows where given (x from the middle). */
function hands(wrist: [number, number], elbow: [number, number] = [0.3, 0.65], other = wrist): Pose {
  const at = (x: number, y: number): [number, number, number] => [(0.6 + x) / ASPECT, y, 0.95];
  return [
    at(0.2, 0.4),
    at(-0.2, 0.4),
    at(elbow[0], elbow[1]),
    at(-elbow[0], elbow[1]),
    at(wrist[0], wrist[1]),
    at(-other[0], other[1]),
  ];
}

describe("open arms", () => {
  const apart = hands([0.4, 0.45]);
  const clasped = hands([0.03, 0.55]);
  const hanging = hands([0.3, 0.85]);

  it("needs the hands apart and at least one above its elbow", () => {
    expect(handsOpen(apart, ASPECT)).toBe(true);
    expect(handsOpen(hands([0.4, 0.45], [0.3, 0.65], [0.4, 0.85]), ASPECT)).toBe(true);
    // Clasped in front of the chest, above the elbows.
    expect(handsOpen(clasped, ASPECT)).toBe(false);
    expect(handsOpen(hanging, ASPECT)).toBe(false);
    expect(handsOpen([], ASPECT)).toBe(false);
  });

  it("needs both wrists in the picture, with their elbows", () => {
    const unseen = hands([0.4, 0.45]);
    unseen[4] = [unseen[4][0], unseen[4][1], 0.1];
    expect(handsOpen(unseen, ASPECT)).toBe(false);
    const outside = hands([0.4, 0.45]);
    outside[2] = [1.2, outside[2][1], 0.95];
    expect(handsOpen(outside, ASPECT)).toBe(false);
  });

  it("opens and closes only after the pose has held", () => {
    const arms = createArms();
    const at = (p: Pose, t: number) => arms.step(p, t, ASPECT).open;
    expect(at(apart, 0)).toBe(false);
    expect(at(apart, OPEN_ON_MS - 1)).toBe(false);
    expect(at(apart, OPEN_ON_MS)).toBe(true);
    // A moment of something else does not count.
    expect(at(clasped, OPEN_ON_MS + 80)).toBe(true);
    expect(at(apart, OPEN_ON_MS + 160)).toBe(true);
    expect(at(clasped, 1000)).toBe(true);
    expect(at(clasped, 1000 + OPEN_OFF_MS)).toBe(false);
  });

  it("stays closed with the hands clasped", () => {
    expect(hold(createArms(), clasped, 0).open).toBe(false);
  });

  it("closes when the arms are lost", () => {
    const arms = createArms();
    expect(hold(arms, apart, 0).open).toBe(true);
    expect(arms.step([], 2000 + LOST_MS + 100, ASPECT).open).toBe(false);
  });
});
