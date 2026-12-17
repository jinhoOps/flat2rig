import { describe, expect, it } from "vitest";
import {
  ARM_MAX,
  ARM_REFS,
  armDrawing,
  armElevation,
  armPoses,
  armRefs,
  createArms,
  DEAD_DEG,
  elevationToValue,
  LOST_MS,
  DEG_PER_VALUE,
  LOWERED_KEEP,
  LOWERED_ENTER,
  LOWERED_WRIST_POSE,
  OPEN_CAP_DEG,
  OPEN_ENTER_BELOW,
  OPEN_KEEP_BELOW,
  openTilt,
  openTiltMax,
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
  const middle: [ArmPose, ArmPose] = ["clasped", "clasped"];
  const poses = (p: Pose, current = middle, lowered: "clasped" | "rest" = "clasped") => armPoses(p, ASPECT, current, lowered);

  it("is open with the wrist at the shoulder or higher, rest when the wrist is not there, clasped otherwise", () => {
    expect(poses(open)).toEqual(["open", "open"]);
    expect(poses(hands([0.4, 0.1]))).toEqual(["open", "open"]);
    expect(poses(clasped)).toEqual(middle);
    // A seen wrist below its elbow is 중 unless the setting says 하.
    expect(LOWERED_WRIST_POSE).toBe("clasped");
    expect(poses(hanging)).toEqual(middle);
    expect(poses([])).toEqual(rest);
  });

  it("is per arm", () => {
    // Index 4 is the person's left, the character's right: [left, right].
    expect(poses(hands([0.4, 0.4], [0.3, 0.65], [0.3, 0.85]))).toEqual(["clasped", "open"]);
    expect(poses(hands([0.3, 0.85], [0.3, 0.65], [0.4, 0.4]))).toEqual(["open", "clasped"]);
    const half = hands([0.4, 0.4]);
    half[5] = [half[5][0], half[5][1], 0.1];
    expect(poses(half)).toEqual(["rest", "open"]);
  });

  it("is rest for a wrist that is not seen, outside the picture, or with no shoulder to measure by", () => {
    const unseen = hands([0.4, 0.4]);
    unseen[4] = [unseen[4][0], unseen[4][1], 0.1];
    expect(poses(unseen)).toEqual(["open", "rest"]);
    const outside = hands([0.4, 0.4]);
    outside[2] = [1.2, outside[2][1], 0.95];
    expect(poses(outside)).toEqual(["open", "rest"]);
    const noShoulder = hands([0.4, 0.4]);
    noShoulder[0] = [noShoulder[0][0], noShoulder[0][1], 0.1];
    expect(poses(noShoulder)).toEqual(rest);
  });

  it("can make a hanging wrist rest instead (the setting to try with a real camera), with hysteresis", () => {
    expect(poses(hanging, middle, "rest")).toEqual(rest);
    expect(poses(clasped, middle, "rest")).toEqual(middle);
    // Hanging a little below the elbow: not enough to rest, but enough to stay there.
    const barely = hands([0.3, 0.65 + 0.1 * 0.4]);
    expect(0.1).toBeGreaterThan(LOWERED_KEEP);
    expect(0.1).toBeLessThan(LOWERED_ENTER);
    expect(poses(barely, middle, "rest")).toEqual(middle);
    expect(poses(barely, rest, "rest")).toEqual(rest);
    // Both ways through the stream of poses.
    for (const lowered of ["clasped", "rest"] as const) {
      const arms = createArms(0.8, { open: true, rest: true }, null, lowered);
      expect(hold(arms, hanging, 0).poses).toEqual(lowered === "rest" ? rest : middle);
    }
  });

  it("has a looser boundary for staying open than for getting in", () => {
    const y = 0.4 + 0.25 * 0.4; // a quarter of a shoulder width below the shoulders
    expect(OPEN_ENTER_BELOW).toBeLessThan(0.25);
    expect(OPEN_KEEP_BELOW).toBeGreaterThan(0.25);
    const between = hands([0.4, y], [0.3, y + 0.2]);
    expect(poses(between)).toEqual(middle);
    expect(poses(between, ["open", "open"])).toEqual(["open", "open"]);
  });

  it("measures along the shoulder line, so leaning does not count", () => {
    for (const tilt of [-12, 12]) {
      expect(armPoses(pose(130, 130, { tilt }), ASPECT, middle)).toEqual(["open", "open"]);
      expect(armPoses(pose(25, 25, { tilt }), ASPECT, middle)).toEqual(middle);
    }
  });

  it("changes only after it has held, and a lost arm goes to rest at once", () => {
    const arms = createArms(0.8, { open: true, rest: true });
    const at = (p: Pose, t: number) => arms.step(p, t, ASPECT).poses;
    at(hanging, 0);
    expect(at(hanging, 80)).toEqual(rest);
    expect(at(hanging, 80 + POSE_HOLD_MS)).toEqual(middle);
    const t0 = 1000;
    expect(at(open, t0)).toEqual(middle);
    expect(at(open, t0 + POSE_HOLD_MS - 1)).toEqual(middle);
    expect(at(open, t0 + POSE_HOLD_MS)).toEqual(["open", "open"]);
    // A moment of something else does not count.
    expect(at(hanging, 2000)).toEqual(["open", "open"]);
    expect(at(open, 2100)).toEqual(["open", "open"]);
    expect(at(hanging, 2500)).toEqual(["open", "open"]);
    expect(at(hanging, 2500 + POSE_HOLD_MS)).toEqual(middle);
    at(open, 4000);
    expect(at(open, 4000 + POSE_HOLD_MS)).toEqual(["open", "open"]);
    expect(at([], 4000 + POSE_HOLD_MS + LOST_MS + 100)).toEqual(rest);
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
  const deg = (value: number) => value * DEG_PER_VALUE;

  it("open arms turn only a little around their drawing, and never past the cap", () => {
    const tilt = openTilt();
    expect(OPEN_CAP_DEG).toBeLessThanOrEqual(80);
    expect(tilt.angle + openTiltMax(tilt)).toBeLessThanOrEqual(OPEN_CAP_DEG);
    for (const e of [110, 130, 150]) {
      const v = hold(createArms(0.8, both), pose(e, e), 0).values.ParamArmL;
      expect(deg(v)).toBeGreaterThanOrEqual(tilt.min - 0.5);
      expect(tilt.angle + deg(v)).toBeLessThanOrEqual(OPEN_CAP_DEG + 0.5);
    }
    // Lower hands turn it outwards, higher ones inwards, up to the cap.
    const low = hold(createArms(0.8, both), pose(110, 110), 0).values.ParamArmL;
    const high = hold(createArms(0.8, both), pose(150, 150), 0).values.ParamArmL;
    expect(low).toBeLessThanOrEqual(0);
    expect(high).toBeGreaterThanOrEqual(0);
    expect(Math.abs(low)).toBeLessThan(0.8);
  });

  it("the cap holds for any drawing: a pack's own angle, range and the cap", () => {
    expect(openTiltMax({ angle: 75, min: -10, max: 5, ref: 120 })).toBe(5);
    expect(openTiltMax({ angle: 78, min: -10, max: 5, ref: 120 })).toBe(2);
    // The v11 drawing is drawn far past the cap: it must not turn further.
    expect(openTiltMax({ angle: 151, min: -10, max: 0, ref: 120 })).toBe(0);
    expect(openTiltMax({ angle: 151, min: -10, max: 9, ref: 120 })).toBe(0);
    const v11 = { open: { angle: 151, min: -10, max: 0 } };
    for (const e of [110, 130, 150]) {
      expect(hold(createArms(0.8, both, v11), pose(e, e), 0).values.ParamArmL).toBeLessThanOrEqual(0);
    }
    expect(hold(createArms(0.8, both, v11), pose(150, 150), 0).values.ParamArmL).toBe(0);
  });

  it("a character without open arms keeps the old mapping, at the clasped drawing's angle", () => {
    expect(hold(createArms(0.8), raised, 0).values.ParamArmL).toBe(0.8);
    expect(hold(createArms(0.8, { rest: true }), raised, 0).values.ParamArmL).toBe(0.8);
  });

  it("rest arms are measured from their own angle", () => {
    // 하 only when the wrist is lost: the arm is still followed through the elbow.
    const elbowOnly = pose(ARM_REFS.rest, ARM_REFS.rest, { wrist: false });
    const out = hold(createArms(0.8, both), elbowOnly, 0);
    expect(out.poses).toEqual(["rest", "rest"]);
    expect(out.values).toEqual({ ParamArmL: 0, ParamArmR: 0 });
    expect(elevationToValue(ARM_REFS.rest - 25, 0.8, REST_DEG)).toBeLessThan(0);
  });

  it("takes a pack's own angles", () => {
    expect(armRefs()).toEqual(ARM_REFS);
    expect(armRefs({ open: { ref: 100 }, clasped: Number.NaN })).toEqual({ ...ARM_REFS, open: 100 });
    expect(openTilt({ open: { angle: 70, min: -4 } })).toMatchObject({ angle: 70, min: -4, max: 5 });
    // At its own reference the open arm is not turned.
    const own = hold(createArms(0.8, both, { open: { ref: 115 } }), raised, 0);
    expect(own.values.ParamArmL).toBe(0);
  });

  it("does not sweep when the drawing changes: the tilt starts from the new drawing's value", () => {
    const arms = createArms(0.8, both);
    hold(arms, pose(ARM_REFS.clasped, ARM_REFS.clasped), 0);
    const seen: { open: boolean; value: number }[] = [];
    for (let t = 2080; t < 2080 + 1200; t += 80) {
      const out = arms.step(raised, t, ASPECT);
      seen.push({ open: out.poses[0] === "open", value: out.values.ParamArmL });
    }
    const at = seen.findIndex((s) => s.open);
    expect(at).toBeGreaterThan(0);
    // Under the clasped drawing the arm followed as before; from the swap on it stays near the open value.
    const final = seen.at(-1)!.value;
    for (const s of seen.slice(at)) expect(Math.abs(s.value - final)).toBeLessThan(0.05);
    expect(deg(final)).toBeLessThanOrEqual(openTilt().max + 0.5);
  });
});
