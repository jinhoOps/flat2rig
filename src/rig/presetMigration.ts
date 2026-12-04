import {
  createDefaultExpressionPresets,
  createDefaultShapePresets,
  DEFAULT_EYE_HANDLES,
  type ExpressionPreset,
  type Parameters,
  type RigProportionMode,
  type ShapeHandleValues,
  type ShapePreset,
} from "../types";

/**
 * Built-in expression values before 2026-12-05. The smiling / sad eye curves and the brow moves
 * were too strong, so the defaults were softened. A saved project whose built-in preset still holds
 * exactly these values was never edited, and is moved to the current defaults on load. Edited
 * presets are left alone.
 */
const LEGACY_EYE_HANDLES: Record<string, ShapeHandleValues> = {
  closed: {
    ...DEFAULT_EYE_HANDLES,
    open: 0,
    roundness: 0.25,
    upperCurve: 0,
    lowerCurve: 0,
    interiorVisibility: 0,
  },
  smiling: {
    ...DEFAULT_EYE_HANDLES,
    open: 0,
    roundness: 0.65,
    corner: 0.28,
    upperCurve: 0.9,
    lowerCurve: 0.35,
    interiorVisibility: 0,
  },
};

type LegacyExpression = Pick<ExpressionPreset, "parameters" | "handleTweaks">;
const LEGACY_EXPRESSIONS: Record<string, LegacyExpression> = {
  smile: {
    parameters: {
      eyeL: 0,
      eyeR: 0,
      eyeLSmile: 0.9,
      eyeRSmile: 0.9,
      browLY: 0.15,
      browRY: 0.15,
      mouthForm: 0.55,
      mouth: 0.08,
    },
  },
  happy: {
    parameters: {
      eyeL: 0,
      eyeR: 0,
      eyeLSmile: 1,
      eyeRSmile: 1,
      browLY: 0.3,
      browRY: 0.3,
      mouthForm: 0.75,
      mouth: 0.45,
    },
  },
  angry: {
    parameters: {
      eyeL: 0.85,
      eyeR: 0.85,
      browLY: -0.45,
      browRY: -0.45,
      browLForm: -0.85,
      browRForm: -0.85,
      mouthForm: -0.65,
      mouth: 0.28,
    },
  },
  sad: {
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
    handleTweaks: {
      eye_L: { upperCurve: -0.95 },
      eye_R: { upperCurve: -0.95 },
    },
  },
  surprised: {
    parameters: {
      eyeL: 1,
      eyeR: 1,
      browLY: 0.65,
      browRY: 0.65,
      browLForm: 0.25,
      browRForm: 0.25,
      mouth: 0.75,
      mouthForm: -0.05,
    },
  },
  wink: {
    parameters: {
      eyeL: 0,
      eyeLSmile: 1,
      eyeR: 1,
      eyeRSmile: 0.15,
      mouthForm: 0.4,
      mouth: 0.15,
      angleZ: 4,
    },
  },
  wink_r: {
    parameters: {
      eyeL: 1,
      eyeLSmile: 0.15,
      eyeR: 0,
      eyeRSmile: 1,
      mouthForm: 0.4,
      mouth: 0.15,
      angleZ: -4,
    },
  },
};

function sameNumbers(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean {
  const ka = Object.keys(a ?? {}).filter((k) => a?.[k] !== undefined);
  const kb = Object.keys(b ?? {}).filter((k) => b?.[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => {
    const x = a?.[k];
    const y = b?.[k];
    return typeof x === "number" && typeof y === "number" && Math.abs(x - y) < 1e-6;
  });
}

function sameTweaks(
  a: ExpressionPreset["handleTweaks"],
  b: ExpressionPreset["handleTweaks"],
): boolean {
  const regions = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  for (const r of regions) {
    const ta = a?.[r as keyof typeof a] as Record<string, unknown> | undefined;
    const tb = b?.[r as keyof typeof b] as Record<string, unknown> | undefined;
    if (!sameNumbers(ta, tb)) return false;
  }
  return true;
}

export interface PresetMigrationResult {
  shapePresets: ShapePreset[];
  expressions: ExpressionPreset[];
  /** Ids of presets moved to the current defaults. */
  updated: string[];
}

/** Move untouched built-in presets with the old (too strong) values to the current defaults. */
export function softenLegacyBuiltInPresets(
  shapePresets: ShapePreset[],
  expressions: ExpressionPreset[],
  proportionMode: RigProportionMode,
): PresetMigrationResult {
  const updated: string[] = [];
  const shapeDefaults = new Map(
    createDefaultShapePresets(proportionMode).map((s) => [s.id, s]),
  );
  const nextShapes = shapePresets.map((s) => {
    const legacy = LEGACY_EYE_HANDLES[s.kind];
    const current = shapeDefaults.get(s.id);
    if (
      !s.builtIn ||
      s.region === "mouth" ||
      !legacy ||
      !current ||
      s.assetId ||
      !sameNumbers(
        s.handles as unknown as Record<string, unknown>,
        legacy as unknown as Record<string, unknown>,
      )
    )
      return s;
    updated.push(s.id);
    return { ...s, handles: { ...current.handles } };
  });
  const expDefaults = new Map(createDefaultExpressionPresets().map((e) => [e.id, e]));
  const nextExpressions = expressions.map((e) => {
    const legacy = LEGACY_EXPRESSIONS[e.id];
    const current = expDefaults.get(e.id);
    if (
      !e.builtIn ||
      !legacy ||
      !current ||
      !sameNumbers(
        e.parameters as Record<string, unknown>,
        legacy.parameters as Partial<Parameters> as Record<string, unknown>,
      ) ||
      !sameTweaks(e.handleTweaks, legacy.handleTweaks)
    )
      return e;
    updated.push(e.id);
    const { handleTweaks: _old, ...rest } = e;
    return {
      ...rest,
      parameters: { ...current.parameters },
      ...(current.handleTweaks
        ? { handleTweaks: structuredClone(current.handleTweaks) }
        : {}),
    };
  });
  return { shapePresets: nextShapes, expressions: nextExpressions, updated };
}
