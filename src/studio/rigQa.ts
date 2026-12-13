/**
 * Phase 2: Studio 47-part auto-pivot derivation (leveraging 28-pt HRNet landmarks when present),
 * rear-hair behind-face coverage check, and overall rig readiness QA.
 */
import type { Landmark28Point, Part, Project } from "../types";
import {
  deriveStudioPivotsFromLandmarks,
  resolveStudioCapabilities,
  resolveStudioRole,
} from "./partHierarchy";
import type { StudioRigCapabilities, StudioRigPivots } from "./types";

export interface RearHairCoverageReport {
  hasRearHair: boolean;
  hasFace: boolean;
  facePixels: number;
  coveredPixels: number;
  coverageRatio: number;
  status: "ok" | "warn" | "missing";
}

export interface StudioRigQaIssue {
  severity: "high" | "medium" | "low";
  message: string;
}

export interface StudioRigQaReport {
  capabilities: StudioRigCapabilities;
  pivots: StudioRigPivots;
  rearHair: RearHairCoverageReport;
  missingKeyFillIds: string[];
  missingExpressionPartIds: string[];
  score: number;
  issues: StudioRigQaIssue[];
}

function meanLandmarkSubset(
  pts: readonly Landmark28Point[],
  indices: readonly number[],
): [number, number] | null {
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (const idx of indices) {
    const p = pts[idx];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    sx += p.x;
    sy += p.y;
    count++;
  }
  return count > 0 ? [sx / count, sy / count] : null;
}

/**
 * Derives studio rig pivots from `project.rigProfile.studioPivots` (manual override)
 * or falls back to 28-point HRNet landmarks refined onto the base 5 landmarks.
 */
export function deriveStudioPivotsFromProject(
  project: Pick<Project, "landmarks" | "landmarks28" | "width" | "height" | "rigProfile">,
): StudioRigPivots {
  if (project.rigProfile?.studioPivots) {
    const p = project.rigProfile.studioPivots;
    return {
      headPivot: [p.headPivot[0], p.headPivot[1]],
      neckPivot: [p.neckPivot[0], p.neckPivot[1]],
      eyeLCenter: [p.eyeLCenter[0], p.eyeLCenter[1]],
      eyeRCenter: [p.eyeRCenter[0], p.eyeRCenter[1]],
      mouthCenter: [p.mouthCenter[0], p.mouthCenter[1]],
      ...(p.collarTopY !== undefined ? { collarTopY: p.collarTopY } : {}),
      ...(p.bust !== undefined
        ? {
            bust: p.bust
              ? {
                  left: [p.bust.left[0], p.bust.left[1]],
                  right: [p.bust.right[0], p.bust.right[1]],
                  radius: [p.bust.radius[0], p.bust.radius[1]],
                  amount: p.bust.amount,
                }
              : null,
          }
        : {}),
    };
  }

  const base = deriveStudioPivotsFromLandmarks(
    project.landmarks,
    project.width,
    project.height,
  );
  const pts = project.landmarks28;
  if (!pts || pts.length < 28) {
    return base;
  }

  // Verified 28-pt HRNet anime landmark layout (`src-tauri/src/analysis/landmarks.rs`):
  // eyeR: 11..16 (viewer left), eyeL: 17..22 (viewer right), mouth: 24..27, chin: 2.
  const eyeR = meanLandmarkSubset(pts, [11, 12, 13, 14, 15, 16]);
  const eyeL = meanLandmarkSubset(pts, [17, 18, 19, 20, 21, 22]);
  const mouth = meanLandmarkSubset(pts, [24, 25, 26, 27]);
  const chinPt = pts[2];

  const resolvedEyeL = eyeL ?? base.eyeLCenter;
  const resolvedEyeR = eyeR ?? base.eyeRCenter;
  const resolvedMouth = mouth ?? base.mouthCenter;
  const chinY =
    chinPt && Number.isFinite(chinPt.y) ? chinPt.y : project.landmarks.chin.y;

  const eyeCx = (resolvedEyeL[0] + resolvedEyeR[0]) * 0.5;
  const headH = Math.max(24, chinY - project.landmarks.crown.y);
  const eyeSpan = Math.max(12, Math.abs(resolvedEyeL[0] - resolvedEyeR[0]));

  const headPivot: [number, number] = [eyeCx, chinY - headH * 0.08];
  const neckPivot: [number, number] = [
    eyeCx,
    Math.min(project.height * 0.92, chinY + headH * 0.24),
  ];
  const chestY = Math.min(project.height * 0.9, neckPivot[1] + headH * 0.45);
  const bustHalfW = eyeSpan * 0.65;

  return {
    headPivot,
    neckPivot,
    eyeLCenter: resolvedEyeL,
    eyeRCenter: resolvedEyeR,
    mouthCenter: resolvedMouth,
    collarTopY: (headPivot[1] + neckPivot[1]) * 0.5,
    bust: {
      left: [Math.min(project.width, eyeCx + bustHalfW), chestY],
      right: [Math.max(0, eyeCx - bustHalfW), chestY],
      radius: [Math.max(16, eyeSpan * 0.6), Math.max(16, eyeSpan * 0.55)],
      amount: 1,
    },
  };
}

/**
 * Checks whether `hair_back` / `back_hair` effective pixels (`mask | fillMask`) cover the
 * occluded region behind `face` / `face_base` so head turns do not expose empty holes.
 */
export function computeRearHairCoverage(
  parts: readonly Part[],
  width: number,
  height: number,
): RearHairCoverageReport {
  const n = Math.max(0, width * height);
  const active = parts.filter((p) => p.visible && p.status !== "missing");
  const faceParts = active.filter((p) => resolveStudioRole(p.id, p.role) === "face_base");
  const rearParts = active.filter((p) => {
    const r = resolveStudioRole(p.id, p.role);
    return r === "back_hair" || r === "back_hair_strand";
  });

  if (faceParts.length === 0) {
    return {
      hasRearHair: rearParts.length > 0,
      hasFace: false,
      facePixels: 0,
      coveredPixels: 0,
      coverageRatio: 0,
      status: rearParts.length > 0 ? "warn" : "missing",
    };
  }
  if (rearParts.length === 0) {
    let facePixels = 0;
    for (let i = 0; i < n; i++) {
      for (const fp of faceParts) {
        if ((fp.mask[i] ?? 0) > 16 || (fp.fillMask?.[i] ?? 0) > 16) {
          facePixels++;
          break;
        }
      }
    }
    return {
      hasRearHair: false,
      hasFace: true,
      facePixels,
      coveredPixels: 0,
      coverageRatio: 0,
      status: "missing",
    };
  }

  let facePixels = 0;
  let coveredPixels = 0;
  for (let i = 0; i < n; i++) {
    let isFace = false;
    for (const fp of faceParts) {
      if ((fp.mask[i] ?? 0) > 16 || (fp.fillMask?.[i] ?? 0) > 16) {
        isFace = true;
        break;
      }
    }
    if (!isFace) continue;
    facePixels++;
    for (const rp of rearParts) {
      if ((rp.mask[i] ?? 0) > 16 || (rp.fillMask?.[i] ?? 0) > 16) {
        coveredPixels++;
        break;
      }
    }
  }

  const coverageRatio = facePixels > 0 ? coveredPixels / facePixels : 0;
  const status: RearHairCoverageReport["status"] =
    facePixels === 0 ? "warn" : coverageRatio >= 0.65 ? "ok" : "warn";

  return {
    hasRearHair: true,
    hasFace: true,
    facePixels,
    coveredPixels,
    coverageRatio,
    status,
  };
}

function hasAnyFill(part: Part): boolean {
  if (!part.fillMask) return false;
  for (let i = 0; i < part.fillMask.length; i++) {
    if (part.fillMask[i] > 8) return true;
  }
  return false;
}

/**
 * Evaluates a flat2rig project against 47-part studio readiness, behind-face hair coverage,
 * essential hidden-fill zones, and facial expression prerequisites.
 */
export function analyzeStudioRigQa(project: Project): StudioRigQaReport {
  const activeParts = project.parts.filter((p) => p.visible && p.status !== "missing");
  const capabilities = resolveStudioCapabilities(activeParts.map((p) => p.id));
  const pivots = deriveStudioPivotsFromProject(project);
  const rearHair = computeRearHairCoverage(activeParts, project.width, project.height);

  const missingKeyFillIds: string[] = [];
  for (const part of activeParts) {
    const role = resolveStudioRole(part.id, part.role);
    if (
      (role === "face_base" ||
        role === "body_inner" ||
        role === "back_hair" ||
        role === "eye_sclera_L" ||
        role === "eye_sclera_R" ||
        role === "mouth_cavity") &&
      !hasAnyFill(part)
    ) {
      missingKeyFillIds.push(part.id);
    }
  }

  const roles = new Set(activeParts.map((p) => resolveStudioRole(p.id, p.role)));
  const missingExpressionPartIds: string[] = [];
  if (!roles.has("eye_sclera_L")) missingExpressionPartIds.push("eye_L_sclera");
  if (!roles.has("eye_sclera_R")) missingExpressionPartIds.push("eye_R_sclera");
  if (!roles.has("eye_iris_L")) missingExpressionPartIds.push("eye_L_iris");
  if (!roles.has("eye_iris_R")) missingExpressionPartIds.push("eye_R_iris");
  if (!roles.has("mouth_lip_open") && !roles.has("mouth_cavity")) {
    missingExpressionPartIds.push("mouth_lip_open");
  }

  const issues: StudioRigQaIssue[] = [];
  let score = 100;

  if (rearHair.status === "missing") {
    score -= 25;
    issues.push({
      severity: "high",
      message: "뒷머리 파츠가 없어 고개 회전 시 배경 빈 틈이 노출될 수 있습니다.",
    });
  } else if (rearHair.status === "warn") {
    score -= 12;
    issues.push({
      severity: "medium",
      message: `얼굴 뒤 뒷머리 보완 비율이 낮습니다 (${Math.round(rearHair.coverageRatio * 100)}%).`,
    });
  }

  if (missingExpressionPartIds.length > 0) {
    score -= Math.min(30, missingExpressionPartIds.length * 10);
    issues.push({
      severity: "high",
      message: `기본 표정 필수 파츠 누락: ${missingExpressionPartIds.join(", ")}`,
    });
  }

  if (missingKeyFillIds.length > 0) {
    score -= Math.min(25, missingKeyFillIds.length * 5);
    issues.push({
      severity: "medium",
      message: `숨은 영역(fillMask)이 비어 있는 주요 파츠 ${missingKeyFillIds.length}개: ${missingKeyFillIds.slice(0, 4).join(", ")}`,
    });
  }

  if (capabilities.tier === "legacy18") {
    score -= 5;
    issues.push({
      severity: "low",
      message: "18파츠 호환 모드입니다. 귀·눈 하이라이트·감은 눈/입 세부 레이어를 추가하면 47파츠 스튜디오 표현력이 높아집니다.",
    });
  }

  return {
    capabilities,
    pivots,
    rearHair,
    missingKeyFillIds,
    missingExpressionPartIds,
    score: Math.max(0, Math.min(100, score)),
    issues,
  };
}
