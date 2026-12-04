import { describe, expect, it } from "vitest";
import { softenLegacyBuiltInPresets } from "../src/rig/presetMigration";
import {
  createDefaultExpressionPresets,
  createDefaultShapePresets,
  DEFAULT_EYE_HANDLES,
  type ExpressionPreset,
  type ShapePreset,
} from "../src/types";

const legacySmilingHandles = {
  ...DEFAULT_EYE_HANDLES,
  open: 0,
  roundness: 0.65,
  corner: 0.28,
  upperCurve: 0.9,
  lowerCurve: 0.35,
  interiorVisibility: 0,
};

function legacyProject() {
  const shapes = createDefaultShapePresets("ld").map((s): ShapePreset =>
    s.kind === "smiling" ? { ...s, handles: { ...legacySmilingHandles } } : s,
  );
  const expressions = createDefaultExpressionPresets().map((e): ExpressionPreset =>
    e.id === "sad"
      ? {
          ...e,
          parameters: {
            eyeL: 0,
            eyeR: 0,
            eyeLSmile: 0,
            eyeRSmile: 0,
            browLY: 0.35,
            browRY: 0.35,
            browLForm: -0.65,
            browRForm: -0.65,
            mouthForm: -0.65,
            mouth: 0.02,
            angleY: -6,
          },
          handleTweaks: { eye_L: { upperCurve: -0.95 }, eye_R: { upperCurve: -0.95 } },
        }
      : e,
  );
  return { shapes, expressions };
}

describe("softenLegacyBuiltInPresets", () => {
  it("moves untouched old built-in values to the softened defaults", () => {
    const { shapes, expressions } = legacyProject();
    const out = softenLegacyBuiltInPresets(shapes, expressions, "ld");
    expect(out.updated.sort()).toEqual(["eye_L_smiling", "eye_R_smiling", "sad"]);
    const defaults = createDefaultShapePresets("ld");
    expect(out.shapePresets.find((s) => s.id === "eye_L_smiling")!.handles).toEqual(
      defaults.find((s) => s.id === "eye_L_smiling")!.handles,
    );
    const sad = out.expressions.find((e) => e.id === "sad")!;
    const sadDefault = createDefaultExpressionPresets().find((e) => e.id === "sad")!;
    expect(sad.parameters).toEqual(sadDefault.parameters);
    expect(sad.handleTweaks).toEqual(sadDefault.handleTweaks);
    // Name, strength and shortcut stay as saved.
    expect(sad.shortcutKey).toBe("5");
  });

  it("leaves edited presets and current defaults alone", () => {
    const { shapes, expressions } = legacyProject();
    const edited = expressions.map((e) =>
      e.id === "sad" ? { ...e, parameters: { ...e.parameters, browLY: 0.5 } } : e,
    );
    const editedShapes = shapes.map((s) =>
      s.id === "eye_L_smiling" ? { ...s, handles: { ...s.handles, corner: 0.3 } } : s,
    );
    const out = softenLegacyBuiltInPresets(editedShapes, edited, "ld");
    expect(out.updated).toEqual(["eye_R_smiling"]);
    expect(out.expressions.find((e) => e.id === "sad")!.parameters.browLY).toBe(0.5);

    const fresh = softenLegacyBuiltInPresets(
      createDefaultShapePresets("sd"),
      createDefaultExpressionPresets(),
      "sd",
    );
    expect(fresh.updated).toEqual([]);
  });

  it("does not touch user-made presets with an old built-in id-like value", () => {
    const { expressions } = legacyProject();
    const custom = expressions.map((e) => (e.id === "sad" ? { ...e, builtIn: false } : e));
    const out = softenLegacyBuiltInPresets(createDefaultShapePresets("ld"), custom, "ld");
    expect(out.updated).toEqual([]);
  });
});
