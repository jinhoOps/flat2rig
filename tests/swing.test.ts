import { describe, expect, it } from "vitest";
import type { ArmPose, Pose, PosePoint } from "../src/cast/arms";
import type { WearSkill } from "../src/engine-live/wear";
import { armHeld, createHeld, skillHeld, skillLength, skillMove, skillPlace, swingDegrees, swingHeld, swingLength, SWING_START_MS, SWING_STOP_MS } from "../src/cast/swing";

const seen = (x: number, y: number): PosePoint => [x, y, 0.9];
const lost = (x: number, y: number): PosePoint => [x, y, 0.2];
const pose = (le: PosePoint, re: PosePoint, lw: PosePoint, rw: PosePoint): Pose => [seen(0.65, 0.5), seen(0.35, 0.5), le, re, lw, rw];

describe("swinging the pole", () => {
  it("wants elbow and wrist of the same arm, wherever they are held", () => {
    const [E, W] = [seen(0.7, 0.8), seen(0.5, 0.7)];
    const no = lost(0.5, 0.9);
    expect(armHeld(pose(E, no, W, no))).toBe(true);
    expect(armHeld(pose(no, E, no, W))).toBe(true);
    expect(armHeld(pose(E, no, no, W))).toBe(false);
    expect(armHeld(pose(E, E, no, no))).toBe(false);
    expect(armHeld(pose(E, no, seen(0.5, 1.2), no))).toBe(false); // guessed outside the picture
    expect(armHeld([])).toBe(false);
  });

  it("does not start or end with a flicker", () => {
    const held = createHeld();
    expect([held(true, 0), held(false, 100), held(true, 200), held(true, 200 + SWING_START_MS - 1)]).toEqual([false, false, false, false]);
    expect(held(true, 200 + SWING_START_MS)).toBe(true);
    expect([held(false, 1000), held(true, 1300), held(false, 1400), held(false, 1400 + SWING_STOP_MS - 1)]).toEqual([true, true, true, true]);
    expect(held(false, 1400 + SWING_STOP_MS)).toBe(false);
  });

  it("goes through the pack's own places without a jump, and holds what it says", () => {
    const turn: [number, number][] = [[0, 0], [300, -20], [900, 80], [1500, 0]];
    const at = Array.from({ length: 170 }, (_, i) => swingDegrees(i * 10, turn));
    expect([at[0], at[30], at[90], at.at(-1), swingLength(turn)]).toEqual([0, -20, 80, 0, 1500]);
    expect([Math.min(...at), Math.max(...at)]).toEqual([-20, 80]);
    for (let i = 1; i < at.length; i++) expect(Math.abs(at[i] - at[i - 1])).toBeLessThan(3);
    const held: [number, string[]][] = [[300, ["behind"]], [500, ["before"]], [1200, []]];
    expect([0, 299, 300, 700, 1200].map((ms) => swingHeld(ms, held))).toEqual([[], [], ["behind"], ["before"], []]);
  });
});

describe("a skill of three stretches", () => {
  const skill: WearSkill = { cuts: [1000, 4000, 5000], fromOpen: [[100, ["down"]], [400, []]], toOpen: [[4600, ["up"]], [4900, []]] };

  it("plays each stretch in the time it is given", () => {
    expect([0, 1000, 2500, 4999, 5000].map((ms) => skillPlace(ms, skill))).toEqual([0, 1000, 2500, 4999, 5000]);
    expect(skillLength(skill)).toBe(5000);
    const slow: WearSkill = { ...skill, lasts: [500, 6000, 1000] };
    expect([0, 250, 500, 3500, 6500, 7000, 9000].map((ms) => skillPlace(ms, slow))).toEqual([0, 500, 1000, 2500, 4000, 4500, 5000]);
    expect(skillLength(slow)).toBe(7500);
  });

  it("starts from and ends in the way the arm is held", () => {
    const held: [number, string[]][] = [[0, []], [200, ["reach"]], [500, ["draw"]], [4500, ["back"]], [4950, []]];
    const at = (ms: number, from: ArmPose, to: ArmPose) => skillHeld(ms, held, skill, from, to);
    expect([150, 300, 450, 4700, 4950].map((ms) => at(ms, "clasped", "clasped"))).toEqual([[], ["reach"], ["reach"], ["back"], []]);
    expect([50, 150, 450, 4550, 4700, 4950].map((ms) => at(ms, "open", "open"))).toEqual([[], ["down"], ["reach"], ["back"], ["up"], []]);
    expect(at(150, "open", "clasped")).toEqual(["down"]);
    expect(at(4700, "open", "clasped")).toEqual(["back"]);
  });

  it("sends the body ahead of the engine's easing, so that it arrives in time", () => {
    const moving: WearSkill = { ...skill, move: { ParamBodyPosX: [[0, 0], [1000, 0], [1200, 1], [2000, 1], [2400, 0], [5000, 0]], ParamAngleX: [[0, 0], [5000, 5]] } };
    expect(Object.keys(skillMove(500, moving, true))).toEqual(["ParamBodyPosX"]);
    expect(Object.keys(skillMove(500, moving, false))).toEqual(["ParamBodyPosX", "ParamAngleX"]);
    let [body, worst] = [0, 0];
    for (let ms = 0; ms < 5000; ms += 10) {
      body += (skillMove(ms, moving, true).ParamBodyPosX - body) * (1 - Math.exp(-8.5 * 0.01));
      worst = Math.max(worst, Math.abs(body - swingDegrees(ms, moving.move!.ParamBodyPosX)));
    }
    expect(worst).toBeLessThan(0.06);
    expect(skillMove(500, skill, false)).toEqual({});
  });
});
