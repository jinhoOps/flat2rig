/**
 * Canonical 47-part anime Live2D hierarchy, legacy 18-part role bridge,
 * and capability detection.
 *
 * Coordinate rules (AGENTS.md §1):
 * - Top-left (0, 0), X right, Y down.
 * - Character-relative L/R: `_L` = screen right (larger X), `_R` = screen left (smaller X).
 */
import type { Landmarks, PartRole } from "../types";
import type {
  StudioPartGroup,
  StudioPartRole,
  StudioRigCapabilities,
  StudioRigPivots,
} from "./types";

export interface CanonicalPartDef {
  readonly zIndex: number;
  readonly id: string;
  readonly label: string;
  readonly role: StudioPartRole;
  readonly group: StudioPartGroup;
  readonly meshCols: number;
  readonly meshRows: number;
  readonly clipBy?: string;
}

export const CANONICAL_47_PARTS: readonly CanonicalPartDef[] = [
  { zIndex: 0, id: "back_hair", label: "뒷머리", role: "back_hair", group: "hair", meshCols: 16, meshRows: 14 },
  { zIndex: 1, id: "ribbon_R", label: "리본 R", role: "ribbon", group: "accessory", meshCols: 6, meshRows: 12 },
  { zIndex: 2, id: "arm_R", label: "팔 R", role: "arm_R", group: "body", meshCols: 10, meshRows: 14 },
  { zIndex: 3, id: "arm_L", label: "팔 L", role: "arm_L", group: "body", meshCols: 10, meshRows: 14 },
  { zIndex: 4, id: "body_inner", label: "몸통 · 목", role: "body_inner", group: "body", meshCols: 16, meshRows: 36 },
  { zIndex: 5, id: "neck_shadow", label: "목 그림자", role: "neck_shadow", group: "body", meshCols: 6, meshRows: 4, clipBy: "body_inner" },
  { zIndex: 6, id: "skirt", label: "치마 · 하의", role: "skirt", group: "body", meshCols: 16, meshRows: 14 },
  { zIndex: 7, id: "jacket_torso", label: "상의 · 재킷", role: "jacket_torso", group: "body", meshCols: 14, meshRows: 12 },
  { zIndex: 8, id: "strap_R", label: "어깨끈 R", role: "strap", group: "accessory", meshCols: 4, meshRows: 12 },
  { zIndex: 9, id: "strap_L", label: "어깨끈 L", role: "strap", group: "accessory", meshCols: 4, meshRows: 12 },
  { zIndex: 10, id: "animal_ear_R", label: "동물귀 · 장식 R", role: "animal_ear_R", group: "accessory", meshCols: 6, meshRows: 6 },
  { zIndex: 11, id: "animal_ear_L", label: "동물귀 · 장식 L", role: "animal_ear_L", group: "accessory", meshCols: 6, meshRows: 6 },
  { zIndex: 12, id: "ear_R", label: "귀 R", role: "ear_R", group: "head", meshCols: 4, meshRows: 4 },
  { zIndex: 13, id: "ear_L", label: "귀 L", role: "ear_L", group: "head", meshCols: 4, meshRows: 4 },
  { zIndex: 14, id: "face_base", label: "얼굴 바탕", role: "face_base", group: "head", meshCols: 14, meshRows: 14 },
  { zIndex: 15, id: "blush", label: "볼 홍조", role: "blush", group: "face", meshCols: 8, meshRows: 4 },
  { zIndex: 16, id: "nose", label: "코", role: "nose", group: "face", meshCols: 2, meshRows: 2 },
  { zIndex: 17, id: "eye_R_sclera", label: "흰자 R", role: "eye_sclera_R", group: "face", meshCols: 8, meshRows: 4 },
  { zIndex: 18, id: "eye_L_sclera", label: "흰자 L", role: "eye_sclera_L", group: "face", meshCols: 8, meshRows: 4 },
  { zIndex: 19, id: "eye_R_iris", label: "홍채 R", role: "eye_iris_R", group: "face", meshCols: 6, meshRows: 6, clipBy: "eye_R_sclera" },
  { zIndex: 20, id: "eye_L_iris", label: "홍채 L", role: "eye_iris_L", group: "face", meshCols: 6, meshRows: 6, clipBy: "eye_L_sclera" },
  { zIndex: 21, id: "eye_R_highlight_sub", label: "보조 하이라이트 R", role: "eye_highlight_sub_R", group: "face", meshCols: 4, meshRows: 4, clipBy: "eye_R_sclera" },
  { zIndex: 22, id: "eye_L_highlight_sub", label: "보조 하이라이트 L", role: "eye_highlight_sub_L", group: "face", meshCols: 4, meshRows: 4, clipBy: "eye_L_sclera" },
  { zIndex: 23, id: "eye_R_highlight_main", label: "주 하이라이트 R", role: "eye_highlight_main_R", group: "face", meshCols: 4, meshRows: 4, clipBy: "eye_R_sclera" },
  { zIndex: 24, id: "eye_L_highlight_main", label: "주 하이라이트 L", role: "eye_highlight_main_L", group: "face", meshCols: 4, meshRows: 4, clipBy: "eye_L_sclera" },
  { zIndex: 25, id: "eye_R_starry", label: "반짝이 R", role: "eye_starry_R", group: "face", meshCols: 4, meshRows: 4, clipBy: "eye_R_sclera" },
  { zIndex: 26, id: "eye_L_starry", label: "반짝이 L", role: "eye_starry_L", group: "face", meshCols: 4, meshRows: 4, clipBy: "eye_L_sclera" },
  { zIndex: 27, id: "eye_R_lashes_lower", label: "아래 속눈썹 R", role: "eye_lashes_lower_R", group: "face", meshCols: 6, meshRows: 2 },
  { zIndex: 28, id: "eye_L_lashes_lower", label: "아래 속눈썹 L", role: "eye_lashes_lower_L", group: "face", meshCols: 6, meshRows: 2 },
  { zIndex: 29, id: "eye_R_lashes_upper", label: "위 속눈썹 R", role: "eye_lashes_upper_R", group: "face", meshCols: 8, meshRows: 4 },
  { zIndex: 30, id: "eye_L_lashes_upper", label: "위 속눈썹 L", role: "eye_lashes_upper_L", group: "face", meshCols: 8, meshRows: 4 },
  { zIndex: 31, id: "eye_R_crease", label: "쌍꺼풀 R", role: "eye_crease_R", group: "face", meshCols: 6, meshRows: 2 },
  { zIndex: 32, id: "eye_L_crease", label: "쌍꺼풀 L", role: "eye_crease_L", group: "face", meshCols: 6, meshRows: 2 },
  { zIndex: 33, id: "eye_R_closed", label: "감은 눈 R", role: "eye_closed_R", group: "face", meshCols: 8, meshRows: 4 },
  { zIndex: 34, id: "eye_L_closed", label: "감은 눈 L", role: "eye_closed_L", group: "face", meshCols: 8, meshRows: 4 },
  { zIndex: 35, id: "mouth_cavity", label: "입안", role: "mouth_cavity", group: "face", meshCols: 10, meshRows: 8 },
  { zIndex: 36, id: "mouth_tongue", label: "혀", role: "mouth_tongue", group: "face", meshCols: 8, meshRows: 6, clipBy: "mouth_cavity" },
  { zIndex: 37, id: "mouth_teeth", label: "치아", role: "mouth_teeth", group: "face", meshCols: 8, meshRows: 4, clipBy: "mouth_cavity" },
  { zIndex: 38, id: "mouth_lip_open", label: "열린 입술", role: "mouth_lip_open", group: "face", meshCols: 10, meshRows: 6 },
  { zIndex: 39, id: "mouth_closed", label: "닫힌 입", role: "mouth_closed", group: "face", meshCols: 10, meshRows: 4 },
  { zIndex: 40, id: "mouth_pout", label: "오므린 입", role: "mouth_pout", group: "face", meshCols: 8, meshRows: 6 },
  { zIndex: 41, id: "brow_R", label: "눈썹 R", role: "brow_R", group: "face", meshCols: 8, meshRows: 4 },
  { zIndex: 42, id: "brow_L", label: "눈썹 L", role: "brow_L", group: "face", meshCols: 8, meshRows: 4 },
  { zIndex: 43, id: "hair_side_R", label: "옆머리 R", role: "side_hair_R", group: "hair", meshCols: 12, meshRows: 16 },
  { zIndex: 44, id: "hair_side_L", label: "옆머리 L", role: "side_hair_L", group: "hair", meshCols: 12, meshRows: 16 },
  { zIndex: 45, id: "hair_bangs", label: "앞머리", role: "bangs", group: "hair", meshCols: 16, meshRows: 16 },
  { zIndex: 46, id: "ahoge", label: "바보털", role: "ahoge", group: "hair", meshCols: 6, meshRows: 8 },
];

const EXACT_ID_ROLE_MAP = new Map<string, StudioPartRole>(
  CANONICAL_47_PARTS.map((p) => [p.id, p.role]),
);

function detectSide(id: string): "L" | "R" | null {
  if (/(^|_)l($|_)/i.test(id) || id.includes("eyeL") || id.includes("browL")) return "L";
  if (/(^|_)r($|_)/i.test(id) || id.includes("eyeR") || id.includes("browR")) return "R";
  return null;
}

/**
 * Resolves any canonical 47-part ID, dynamic hair/accessory ID, or legacy flat2rig
 * 18-part ID into a unified `StudioPartRole`.
 */
export function resolveStudioRole(partId: string, legacyRole?: PartRole): StudioPartRole {
  const exact = EXACT_ID_ROLE_MAP.get(partId);
  if (exact) return exact;

  const lower = partId.toLowerCase();
  const side = detectSide(partId);

  // Explicit legacy flat2rig & community part names
  if (lower === "face" || lower.startsWith("face_base")) return "face_base";
  if (lower === "face_detail" || lower === "face_overlay") return "face_detail";
  if (lower.includes("blush")) return "blush";
  if (lower.includes("nose")) return "nose";
  if (lower.includes("collar_back")) return "collar_back";
  if (lower.includes("neck_shadow")) return "neck_shadow";
  if (lower === "neck" || lower === "body" || lower.startsWith("body_inner")) return "body_inner";
  if (lower === "clothes" || lower.startsWith("clothes_") || lower.includes("jacket")) return "jacket_torso";
  if (lower.includes("skirt")) return "skirt";
  if (lower.includes("ribbon")) return "ribbon";
  if (lower.includes("strap")) return "strap";
  if (lower.includes("glasses")) return "glasses";
  if (lower.includes("headwear") || lower.includes("hat") || lower.includes("headdress")) return "headwear";
  if (lower.includes("ahoge")) return "ahoge";
  if (lower.includes("twintail")) return side === "R" ? "twintail_R" : "twintail_L";
  if (lower.includes("back_hair_strand") || lower.includes("hair_back_strand")) return "back_hair_strand";

  if (lower.startsWith("hair_front") || lower.includes("bangs") || legacyRole === "hair_front") {
    return "bangs";
  }
  if (lower.startsWith("hair_side_l") || legacyRole === "hair_side_L") return "side_hair_L";
  if (lower.startsWith("hair_side_r") || legacyRole === "hair_side_R") return "side_hair_R";
  if (lower.startsWith("hair_back") || lower.startsWith("back_hair") || legacyRole === "hair_back") {
    return "back_hair";
  }

  if (lower.includes("animal_ear") || lower.includes("cat_ear") || lower.includes("head_fin")) {
    return side === "R" ? "animal_ear_R" : "animal_ear_L";
  }
  if (lower.startsWith("ear")) return side === "R" ? "ear_R" : "ear_L";
  if (lower.startsWith("arm") || lower.includes("hands") || legacyRole === "hands") {
    return side === "R" ? "arm_R" : "arm_L";
  }

  if (lower.startsWith("brow") || legacyRole === "brow") {
    return side === "R" ? "brow_R" : "brow_L";
  }

  // Eye parts (supports both `eyeL_white` and `eye_L_sclera` variants)
  if (lower.startsWith("eye") || legacyRole === "eye") {
    const eyeSide: "L" | "R" = side ?? "L";
    if (lower.includes("sclera") || lower.includes("white")) {
      return eyeSide === "R" ? "eye_sclera_R" : "eye_sclera_L";
    }
    if (lower.includes("iris")) {
      return eyeSide === "R" ? "eye_iris_R" : "eye_iris_L";
    }
    if (lower.includes("highlight_sub")) {
      return eyeSide === "R" ? "eye_highlight_sub_R" : "eye_highlight_sub_L";
    }
    if (lower.includes("highlight")) {
      return eyeSide === "R" ? "eye_highlight_main_R" : "eye_highlight_main_L";
    }
    if (lower.includes("starry")) {
      return eyeSide === "R" ? "eye_starry_R" : "eye_starry_L";
    }
    if (lower.includes("lower")) {
      return eyeSide === "R" ? "eye_lashes_lower_R" : "eye_lashes_lower_L";
    }
    if (lower.includes("crease")) {
      return eyeSide === "R" ? "eye_crease_R" : "eye_crease_L";
    }
    if (lower.includes("closed")) {
      return eyeSide === "R" ? "eye_closed_R" : "eye_closed_L";
    }
    return eyeSide === "R" ? "eye_lashes_upper_R" : "eye_lashes_upper_L";
  }

  // Mouth parts
  if (lower.startsWith("mouth") || legacyRole === "mouth") {
    if (lower.includes("tongue")) return "mouth_tongue";
    if (lower.includes("teeth")) return "mouth_teeth";
    if (lower.includes("cavity") || lower.includes("inner")) return "mouth_cavity";
    if (lower.includes("closed")) return "mouth_closed";
    if (lower.includes("pout")) return "mouth_pout";
    if (lower.includes("lower") || lower.includes("upper") || lower.includes("lip")) return "mouth_lip_open";
    return "mouth_lip_open";
  }

  if (legacyRole === "body" || legacyRole === "neck") return "body_inner";
  if (legacyRole === "clothes") return "jacket_torso";
  if (legacyRole === "face") return "face_base";
  if (legacyRole === "hat") return "headwear";

  return "accessory";
}

export function resolveStudioGroup(role: StudioPartRole): StudioPartGroup {
  if (
    role === "back_hair" ||
    role === "back_hair_strand" ||
    role === "side_hair_L" ||
    role === "side_hair_R" ||
    role === "bangs" ||
    role === "ahoge" ||
    role === "twintail_L" ||
    role === "twintail_R"
  ) {
    return "hair";
  }
  if (role === "face_base" || role === "ear_L" || role === "ear_R") {
    return "head";
  }
  if (
    role === "body_inner" ||
    role === "neck_shadow" ||
    role === "collar_back" ||
    role === "jacket_torso" ||
    role === "skirt" ||
    role === "cloth_sway" ||
    role === "arm_L" ||
    role === "arm_R"
  ) {
    return "body";
  }
  if (
    role === "ribbon" ||
    role === "strap" ||
    role === "headwear" ||
    role === "animal_ear_L" ||
    role === "animal_ear_R" ||
    role === "glasses" ||
    role === "accessory"
  ) {
    return "accessory";
  }
  return "face";
}

export function resolveStudioCapabilities(partIds: readonly string[]): StudioRigCapabilities {
  const roles = new Set(partIds.map((id) => resolveStudioRole(id)));
  const hasDualHighlights =
    (roles.has("eye_highlight_main_L") || roles.has("eye_highlight_main_R")) &&
    (roles.has("eye_highlight_sub_L") || roles.has("eye_highlight_sub_R"));
  const hasStarryEyes = roles.has("eye_starry_L") || roles.has("eye_starry_R");
  const hasClosedEyes = roles.has("eye_closed_L") || roles.has("eye_closed_R");
  const hasMultiLayerMouth =
    roles.has("mouth_cavity") &&
    (roles.has("mouth_tongue") || roles.has("mouth_teeth") || roles.has("mouth_pout"));
  const hasNeckShadow = roles.has("neck_shadow");
  const hasIndependentEars = roles.has("ear_L") || roles.has("ear_R");
  const hasBustLayer = roles.has("body_inner") || roles.has("jacket_torso");
  const hasAnimalEars = roles.has("animal_ear_L") || roles.has("animal_ear_R");

  let tier: StudioRigCapabilities["tier"] = "legacy18";
  if (
    partIds.length >= 40 &&
    hasDualHighlights &&
    hasClosedEyes &&
    hasMultiLayerMouth &&
    hasIndependentEars
  ) {
    tier = "full47";
  } else if (
    partIds.length >= 22 ||
    hasClosedEyes ||
    hasMultiLayerMouth ||
    hasNeckShadow ||
    hasIndependentEars
  ) {
    tier = "hybrid";
  }

  return {
    tier,
    partCount: partIds.length,
    hasDualHighlights,
    hasStarryEyes,
    hasClosedEyes,
    hasMultiLayerMouth,
    hasNeckShadow,
    hasIndependentEars,
    hasBustLayer,
    hasAnimalEars,
  };
}

/**
 * Derives canonical StudioRigPivots from flat2rig's 5 core landmarks (`AGENTS.md §1`).
 * Character L = larger X, character R = smaller X.
 */
export function deriveStudioPivotsFromLandmarks(
  landmarks: Landmarks,
  width: number,
  height: number,
): StudioRigPivots {
  const eyeCx = (landmarks.eyeL.x + landmarks.eyeR.x) * 0.5;
  const headH = Math.max(24, landmarks.chin.y - landmarks.crown.y);
  const eyeSpan = Math.max(12, Math.abs(landmarks.eyeL.x - landmarks.eyeR.x));

  const headPivot: [number, number] = [
    eyeCx,
    landmarks.chin.y - headH * 0.08,
  ];
  const neckPivot: [number, number] = [
    eyeCx,
    Math.min(height * 0.92, landmarks.chin.y + headH * 0.24),
  ];

  const chestY = Math.min(height * 0.9, neckPivot[1] + headH * 0.45);
  const bustHalfW = eyeSpan * 0.65;

  return {
    headPivot,
    neckPivot,
    eyeLCenter: [landmarks.eyeL.x, landmarks.eyeL.y],
    eyeRCenter: [landmarks.eyeR.x, landmarks.eyeR.y],
    mouthCenter: [landmarks.mouth.x, landmarks.mouth.y],
    collarTopY: (headPivot[1] + neckPivot[1]) * 0.5,
    bust: {
      left: [Math.min(width, eyeCx + bustHalfW), chestY],
      right: [Math.max(0, eyeCx - bustHalfW), chestY],
      radius: [Math.max(16, eyeSpan * 0.6), Math.max(16, eyeSpan * 0.55)],
      amount: 1,
    },
  };
}
