import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateRigFrame } from "../src/rig/evaluate";
import { createDefaultProjectRigState, REST, type Project } from "../src/types";

/**
 * The `eyeSeal` expression poses of `src/rig/pose-envelope.json` carry what the app evaluates for
 * the LD default expressions. When the built-in presets change, regenerate them with
 * `FLAT2RIG_BLESS=1 npx vitest run tests/eyeSealEnvelope.test.ts`, then re-bless the Rust parity
 * fixtures (`FLAT2RIG_BLESS=1 cargo test eye_seal_parity seam_envelope_parity`).
 */
const ENVELOPE = resolve(import.meta.dirname, "../src/rig/pose-envelope.json");
const EXPR: Record<string, { activeExpressionId: string; overrideShapeIds?: Record<string, string> }> = {
  closed: {
    activeExpressionId: "neutral",
    overrideShapeIds: { eye_L: "eye_L_closed", eye_R: "eye_R_closed" },
  },
  smile: { activeExpressionId: "smile" },
  sad: { activeExpressionId: "sad" },
  winkL: { activeExpressionId: "wink" },
  winkR: { activeExpressionId: "wink_r" },
};
const round = (v: number) => Number(v.toFixed(12)) + 0;

function project(): Project {
  // Expression evaluation reads only the rig state; the eye shapes do not depend on the art.
  return {
    schemaVersion: 3,
    name: "envelope",
    width: 64,
    height: 64,
    parts: [],
    ...createDefaultProjectRigState("ld"),
  } as unknown as Project;
}

interface RawPose {
  name: string;
  group: string;
  params: Record<string, number>;
  shape?: Record<string, Record<string, number>>;
}

function regenerated(poses: RawPose[]): RawPose[] {
  const p = project();
  return poses.map((pose) => {
    if (pose.group !== "eyeSeal" || pose.name.startsWith("seal:blink")) return pose;
    const key = pose.name.slice(5, pose.name.indexOf("/"));
    const ev = evaluateRigFrame({ project: p, deterministic: true, ...EXPR[key] });
    const params: Record<string, number> = {};
    for (const [k, v] of Object.entries(ev.parameters)) {
      if (k === "eyeBallX" || k === "eyeBallY") continue;
      if (Math.abs(v - REST[k as keyof typeof REST]) > 1e-12) params[k] = round(v);
    }
    for (const k of ["eyeBallX", "eyeBallY"])
      if (pose.params[k] !== undefined) params[k] = pose.params[k];
    const shape: Record<string, Record<string, number>> = {};
    for (const side of ["eyeL", "eyeR"] as const) {
      const s = ev.shapeDeform[side];
      if (s)
        shape[side] = Object.fromEntries(
          Object.entries(s).map(([k, v]) => [k, round(v as number)]),
        );
    }
    return {
      name: pose.name,
      group: pose.group,
      params,
      ...(Object.keys(shape).length ? { shape } : {}),
    };
  });
}

describe("eyeSeal envelope poses", () => {
  it("match the current built-in expressions (FLAT2RIG_BLESS=1 rewrites them)", () => {
    const text = readFileSync(ENVELOPE, "utf8");
    const doc = JSON.parse(text) as { poses: RawPose[] };
    const next = regenerated(doc.poses);
    if (process.env.FLAT2RIG_BLESS) {
      // Keep the one-pose-per-line layout of the file.
      const lines = text.split("\n");
      let i = 0;
      const out = lines.map((line) => {
        const m = line.match(/^(\s*)(\{"name":.*\})(,?)\r?$/);
        if (!m) return line;
        const pose = next[i++];
        return `${m[1]}${JSON.stringify(pose)}${m[3]}${line.endsWith("\r") ? "\r" : ""}`;
      });
      expect(i).toBe(next.length);
      writeFileSync(ENVELOPE, out.join("\n"));
      return;
    }
    expect(next).toEqual(doc.poses);
  });
});
