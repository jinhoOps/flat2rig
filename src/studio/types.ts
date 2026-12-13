/**
 * Clean-room MIT studio engine types for flat2rig's 47-part WebGL2 + Physics3 pipeline.
 */
import type { Parameters, PartRole } from "../types";

export type StudioPartGroup = "hair" | "head" | "face" | "body" | "accessory";

export type StudioPartRole =
  // Hair
  | "back_hair"
  | "back_hair_strand"
  | "side_hair_L"
  | "side_hair_R"
  | "bangs"
  | "ahoge"
  | "twintail_L"
  | "twintail_R"
  // Body & clothing
  | "body_inner"
  | "neck_shadow"
  | "collar_back"
  | "jacket_torso"
  | "skirt"
  | "cloth_sway"
  | "arm_L"
  | "arm_R"
  | "ribbon"
  | "strap"
  // Head & face base
  | "face_base"
  | "ear_L"
  | "ear_R"
  | "nose"
  | "blush"
  | "face_detail"
  // Eyes (character-relative: L = screen right, R = screen left)
  | "eye_sclera_L"
  | "eye_sclera_R"
  | "eye_iris_L"
  | "eye_iris_R"
  | "eye_highlight_main_L"
  | "eye_highlight_main_R"
  | "eye_highlight_sub_L"
  | "eye_highlight_sub_R"
  | "eye_starry_L"
  | "eye_starry_R"
  | "eye_lashes_lower_L"
  | "eye_lashes_lower_R"
  | "eye_lashes_upper_L"
  | "eye_lashes_upper_R"
  | "eye_crease_L"
  | "eye_crease_R"
  | "eye_closed_L"
  | "eye_closed_R"
  // Brows
  | "brow_L"
  | "brow_R"
  // Mouth (AIUEO + VBridger)
  | "mouth_cavity"
  | "mouth_tongue"
  | "mouth_teeth"
  | "mouth_lip_open"
  | "mouth_closed"
  | "mouth_pout"
  // Accessories
  | "headwear"
  | "animal_ear_L"
  | "animal_ear_R"
  | "glasses"
  | "accessory";

export type StudioBlendMode = "normal" | "multiply" | "additive";

export interface StudioParameters {
  angleX: number;
  angleY: number;
  angleZ: number;
  eyeLOpen: number;
  eyeLSmile: number;
  eyeROpen: number;
  eyeRSmile: number;
  eyeBallX: number;
  eyeBallY: number;
  eyeStarry: number;
  browLY: number;
  browLAngle: number;
  browLForm: number;
  browRY: number;
  browRAngle: number;
  browRForm: number;
  mouthOpenY: number;
  mouthForm: number;
  mouthFunnel: number;
  mouthPucker: number;
  mouthX: number;
  cheekPuff: number;
  cheekBlush: number;
  bodyAngleX: number;
  bodyAngleY: number;
  bodyAngleZ: number;
  breath: number;
  hairFront: number;
  hairSide: number;
  hairBack: number;
  armSway: number;
  bustX: number;
  bustY: number;
}

export function createDefaultStudioParams(): StudioParameters {
  return {
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    eyeLOpen: 1,
    eyeLSmile: 0,
    eyeROpen: 1,
    eyeRSmile: 0,
    eyeBallX: 0,
    eyeBallY: 0,
    eyeStarry: 0,
    browLY: 0,
    browLAngle: 0,
    browLForm: 0,
    browRY: 0,
    browRAngle: 0,
    browRForm: 0,
    mouthOpenY: 0,
    mouthForm: 0,
    mouthFunnel: 0,
    mouthPucker: 0,
    mouthX: 0,
    cheekPuff: 0,
    cheekBlush: 0,
    bodyAngleX: 0,
    bodyAngleY: 0,
    bodyAngleZ: 0,
    breath: 0,
    hairFront: 0,
    hairSide: 0,
    hairBack: 0,
    armSway: 0,
    bustX: 0,
    bustY: 0,
  };
}

/** Converts legacy flat2rig `Parameters` into `StudioParameters`. */
export function fromLegacyParameters(params: Parameters): StudioParameters {
  return {
    ...createDefaultStudioParams(),
    angleX: params.angleX,
    angleY: params.angleY,
    angleZ: params.angleZ,
    eyeLOpen: params.eyeL,
    eyeLSmile: params.eyeLSmile,
    eyeROpen: params.eyeR,
    eyeRSmile: params.eyeRSmile,
    eyeBallX: params.eyeBallX,
    eyeBallY: params.eyeBallY,
    browLY: params.browLY,
    browLForm: params.browLForm,
    browRY: params.browRY,
    browRForm: params.browRForm,
    mouthOpenY: params.mouth,
    mouthForm: params.mouthForm,
    bodyAngleX: params.bodyAngleX,
    bodyAngleY: params.bodyAngleY,
    bodyAngleZ: params.bodyAngleZ,
    breath: params.breath,
    hairFront: params.hair,
    hairSide: params.hairSide,
    hairBack: params.hairBack,
  };
}

export interface StudioPhysicsConfig {
  enabled: boolean;
  intensity: number;
  windX: number;
  gravityY: number;
}

export const DEFAULT_STUDIO_PHYSICS_CONFIG: StudioPhysicsConfig = {
  enabled: true,
  intensity: 1,
  windX: 0,
  gravityY: 1,
};

export interface StudioPhysicsOutputs {
  hairFront: number;
  hairSideMid: number;
  hairSideTip: number;
  hairBackMid: number;
  hairBackTip: number;
  ahoge: number;
  earBounce: number;
  eyeJellyX: number;
  eyeJellyY: number;
  lashWiggle: number;
  skirtMid: number;
  skirtTip: number;
  ribbonMid: number;
  ribbonTip: number;
  armSway: number;
  bustX: number;
  bustY: number;
}

export function createZeroPhysicsOutputs(): StudioPhysicsOutputs {
  return {
    hairFront: 0,
    hairSideMid: 0,
    hairSideTip: 0,
    hairBackMid: 0,
    hairBackTip: 0,
    ahoge: 0,
    earBounce: 0,
    eyeJellyX: 0,
    eyeJellyY: 0,
    lashWiggle: 0,
    skirtMid: 0,
    skirtTip: 0,
    ribbonMid: 0,
    ribbonTip: 0,
    armSway: 0,
    bustX: 0,
    bustY: 0,
  };
}

export interface StudioRenderEffects {
  bangsShadow: boolean;
  bangsShadowAlpha: number;
  bangsShadowOffsetY: number;
  bangsThrough: boolean;
  bangsThroughAlpha: number;
  wireframe: boolean;
}

export const DEFAULT_STUDIO_RENDER_EFFECTS: StudioRenderEffects = {
  bangsShadow: false,
  bangsShadowAlpha: 0.18,
  bangsShadowOffsetY: 0.012,
  bangsThrough: false,
  bangsThroughAlpha: 0.28,
  wireframe: false,
};

export interface StudioPartBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StudioPartSpec {
  id: string;
  label?: string;
  role: StudioPartRole;
  group: StudioPartGroup;
  zIndex: number;
  meshCols: number;
  meshRows: number;
  blendMode?: StudioBlendMode;
  clipBy?: string;
  bounds?: StudioPartBounds;
  visible?: boolean;
  opacity?: number;
  legacyRole?: PartRole;
}

export interface StudioBustConfig {
  left: [number, number];
  right: [number, number];
  radius: [number, number];
  amount: number;
}

export interface StudioRigPivots {
  headPivot: [number, number];
  neckPivot: [number, number];
  eyeLCenter: [number, number];
  eyeRCenter: [number, number];
  mouthCenter: [number, number];
  collarTopY?: number;
  bust?: StudioBustConfig | null;
}

export interface StudioRigManifest {
  schema: 2;
  modelName: string;
  canvasWidth: number;
  canvasHeight: number;
  pivots: StudioRigPivots;
  parts: StudioPartSpec[];
}

export type StudioRigTier = "legacy18" | "hybrid" | "full47";

export interface StudioRigCapabilities {
  tier: StudioRigTier;
  partCount: number;
  hasDualHighlights: boolean;
  hasStarryEyes: boolean;
  hasClosedEyes: boolean;
  hasMultiLayerMouth: boolean;
  hasNeckShadow: boolean;
  hasIndependentEars: boolean;
  hasBustLayer: boolean;
  hasAnimalEars: boolean;
}
