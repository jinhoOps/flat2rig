import { describe, expect, it } from "vitest";
import {
  ARM_MAX,
  ARM_REFS,
  armDrawing,
  armElevation,
  armPoses,
  armRefs,
  CLASP_APART_KEEP,
  createArms,
  DEAD_DEG,
  elevationToValue,
  LOST_MS,
  OPEN_ENTER_BELOW,
  OPEN_KEEP_BELOW,
  POSE_HOLD_MS,
  REST_DEG,
  type ArmPose,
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
    expect(held).toEqual({ values: { ParamArmL: ARM_MAX, ParamArmR: ARM_MAX }, seen: true, poses: ["open", "open"] });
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

describe("the pose of each arm", () => {
  const open = hands([0.4, 0.4]);
  const clasped = hands([0.03, 0.55]);
  const hanging = hands([0.3, 0.85]);
  const rest: [ArmPose, ArmPose] = ["rest", "rest"];
  const poses = (p: Pose, current = rest) => armPoses(p, ASPECT, current);

  it("is open with the wrist at the shoulder or higher, rest below its elbow, clasped with both together", () => {
    expect(poses(open)).toEqual(["open", "open"]);
    expect(poses(hands([0.4, 0.1]))).toEqual(["open", "open"]);
    expect(poses(hanging)).toEqual(rest);
    expect(poses(clasped)).toEqual(["clasped", "clasped"]);
    expect(poses([])).toEqual(rest);
  });

  it("is per arm: one open and one hanging, or one clasped-like and one hanging", () => {
    // Index 4 is the person's left, the character's right: [left, right].
    expect(poses(hands([0.4, 0.4], [0.3, 0.65], [0.3, 0.85]))).toEqual(["rest", "open"]);
    expect(poses(hands([0.3, 0.85], [0.3, 0.65], [0.4, 0.4]))).toEqual(["open", "rest"]);
    // Clasped needs both arms.
    expect(poses(hands([0.03, 0.55], [0.3, 0.65], [0.3, 0.85]))).toEqual(rest);
    expect(poses(hands([0.4, 0.4], [0.3, 0.65], [0.03, 0.55]))).toEqual(["rest", "open"]);
  });

  it("does not clasp hands that are far apart, or with an elbow out of sight", () => {
    expect(poses(hands([0.2, 0.55]))).toEqual(rest);
    const noElbow = hands([0.03, 0.55]);
    noElbow[2] = [noElbow[2][0], noElbow[2][1], 0.1];
    expect(poses(noElbow)).toEqual(rest);
  });

  it("does not trust a wrist that is not seen or whose elbow is outside the picture", () => {
    const unseen = hands([0.4, 0.4]);
    unseen[4] = [unseen[4][0], unseen[4][1], 0.1];
    expect(poses(unseen)).toEqual(["open", "rest"]);
    const outside = hands([0.4, 0.4]);
    outside[2] = [1.2, outside[2][1], 0.95];
    expect(poses(outside)).toEqual(["open", "rest"]);
    // Without a shoulder nothing can be measured.
    const noShoulder = hands([0.4, 0.4]);
    noShoulder[0] = [noShoulder[0][0], noShoulder[0][1], 0.1];
    expect(poses(noShoulder)).toEqual(rest);
  });

  it("has a looser boundary for staying than for getting in", () => {
    const y = 0.4 + 0.25 * 0.4; // a quarter of a shoulder width below the shoulders
    expect(OPEN_ENTER_BELOW).toBeLessThan(0.25);
    expect(OPEN_KEEP_BELOW).toBeGreaterThan(0.25);
    const between = hands([0.4, y], [0.3, y + 0.2]);
    expect(poses(between)).toEqual(rest);
    expect(poses(between, ["open", "open"])).toEqual(["open", "open"]);
    // Hands that drifted apart stay clasped for a while.
    const drifting = hands([0.15, 0.55]);
    expect(0.3 / 0.4).toBeLessThan(CLASP_APART_KEEP);
    expect(poses(drifting)).toEqual(rest);
    expect(poses(drifting, ["clasped", "clasped"])).toEqual(["clasped", "clasped"]);
  });

  it("measures along the shoulder line, so leaning does not count", () => {
    for (const tilt of [-12, 12]) {
      expect(armPoses(pose(130, 130, { tilt }), ASPECT, rest)).toEqual(["open", "open"]);
      expect(armPoses(pose(25, 25, { tilt }), ASPECT, rest)).toEqual(rest);
    }
  });

  it("changes only after it has held, and a lost arm goes to rest at once", () => {
    const arms = createArms(0.8, { open: true, rest: true });
    const at = (p: Pose, t: number) => arms.step(p, t, ASPECT).poses;
    expect(at(hanging, 0)).toEqual(rest);
    expect(at(open, 80)).toEqual(rest);
    expect(at(open, 80 + POSE_HOLD_MS - 1)).toEqual(rest);
    expect(at(open, 80 + POSE_HOLD_MS)).toEqual(["open", "open"]);
    // A moment of something else does not count.
    expect(at(hanging, 1000)).toEqual(["open", "open"]);
    expect(at(open, 1100)).toEqual(["open", "open"]);
    expect(at(hanging, 1500)).toEqual(["open", "open"]);
    expect(at(hanging, 1500 + POSE_HOLD_MS)).toEqual(rest);
    at(open, 3000);
    expect(at(open, 3000 + POSE_HOLD_MS)).toEqual(["open", "open"]);
    expect(at([], 3000 + POSE_HOLD_MS + LOST_MS + 100)).toEqual(rest);
  });

  it("shows the drawing the pack has", () => {
    expect(armDrawing("rest", { rest: true })).toBe("rest");
    expect(armDrawing("rest", { open: true })).toBe("clasped");
    expect(armDrawing("clasped", { rest: true, open: true })).toBe("clasped");
    expect(armDrawing("open", { open: true })).toBe("open");
    expect(armDrawing("open", { rest: true })).toBe("clasped");
    expect(armDrawing("open")).toBe("clasped");
  });
});

describe("tilt inside a pose", () => {
  const raised = pose(115, 115);
  const both = { open: true, rest: true };

  it("is measured from the angle the shown drawing is drawn at, so open arms are not pinned", () => {
    const open = hold(createArms(0.8, both), raised, 0);
    expect(open.poses).toEqual(["open", "open"]);
    expect(open.values.ParamArmL).toBe(Math.round(elevationToValue(115, 0.8, ARM_REFS.open) * 100) / 100);
    expect(open.values.ParamArmL).toBeLessThan(0);
    expect(Math.abs(open.values.ParamArmL)).toBeLessThan(0.8);
    // Hands straight up tilt them inwards, lower hands outwards.
    expect(hold(createArms(0.8, both), pose(180, 180), 0).values.ParamArmL).toBeGreaterThan(0);
    expect(hold(createArms(0.8, both), pose(110, 110), 0).values.ParamArmL).toBeLessThan(open.values.ParamArmL);
    // A character without open arms keeps the old mapping, at the clasped drawing's angle.
    expect(hold(createArms(0.8), raised, 0).values.ParamArmL).toBe(0.8);
    expect(hold(createArms(0.8, { rest: true }), raised, 0).values.ParamArmL).toBe(0.8);
  });

  it("rest arms are measured from their own angle", () => {
    const down = pose(ARM_REFS.rest, ARM_REFS.rest);
    expect(hold(createArms(0.8, both), down, 0).values).toEqual({ ParamArmL: 0, ParamArmR: 0 });
    // The same arm against the clasped drawing's angle would already be negative.
    expect(elevationToValue(ARM_REFS.rest - 25, 0.8, REST_DEG)).toBeLessThan(0);
    expect(hold(createArms(0.8, both), pose(0, 0), 0).values.ParamArmL).toBe(0);
  });

  it("takes a pack's own angles", () => {
    expect(armRefs()).toEqual(ARM_REFS);
    expect(armRefs({ open: 120, clasped: Number.NaN })).toEqual({ ...ARM_REFS, open: 120 });
    const own = hold(createArms(0.8, both, { open: 115 }), raised, 0);
    expect(own.values.ParamArmL).toBe(0);
  });

  it("does not jump when the drawing changes", () => {
    const arms = createArms(0.8, both);
    hold(arms, pose(ARM_REFS.rest, ARM_REFS.rest), 0);
    // Now raised: the old tilt (rest) would be near 0.8 against the rest angle if it kept going.
    let last = arms.step(raised, 2080, ASPECT);
    const values: number[] = [];
    for (let t = 2160; t < 2160 + 600; t += 80) {
      last = arms.step(raised, t, ASPECT);
      values.push(last.values.ParamArmL);
    }
    expect(last.poses).toEqual(["open", "open"]);
    // The step that changed the drawing starts at the open value, with no sweep through the old one.
    const open = Math.round(elevationToValue(115, 0.8, ARM_REFS.open) * 100) / 100;
    expect(Math.max(...values.slice(-3).map((v) => Math.abs(v - open)))).toBeLessThan(0.02);
  });
});
