/**
 * Clean-room 47-part deformer implementing:
 * - Unified Body -> Neck -> Head forward kinematics (zero head-neck detachment)
 * - Symmetric 2.5D head projection (zero AngleX*AngleY diagonal eye shear)
 * - 4x4 cubic Bézier surface warp for face cheeks/jaw and root-locked S-wave hair
 * - 1D cubic Bézier curve shaping for lashes, brows, and lips
 */
import {
  clampNumber,
  createIdentitySurfaceOffsets,
  evalCubicBezier1D,
  evalCubicBezierSurfaceDelta,
  fillCheekJawSurface,
  fillHairWaveSurface,
  type GridMesh,
} from "./bezierWarp";
import type {
  StudioParameters,
  StudioPartRole,
  StudioPartSpec,
  StudioPhysicsOutputs,
  StudioRigPivots,
} from "./types";

const DEG_TO_RAD = Math.PI / 180;

function smoothstep01(t: number): number {
  const c = clampNumber(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function getRoleDepthParallax(role: StudioPartRole): number {
  switch (role) {
    case "ear_L":
    case "ear_R":
      return -0.58;
    case "back_hair":
    case "back_hair_strand":
      return -0.42;
    case "face_base":
      return 0.14;
    case "blush":
    case "face_detail":
    case "mouth_cavity":
    case "mouth_tongue":
    case "mouth_teeth":
    case "mouth_lip_open":
    case "mouth_closed":
    case "mouth_pout":
      return 0.52;
    case "eye_sclera_L":
    case "eye_sclera_R":
    case "eye_closed_L":
    case "eye_closed_R":
    case "eye_crease_L":
    case "eye_crease_R":
    case "eye_lashes_lower_L":
    case "eye_lashes_lower_R":
    case "eye_lashes_upper_L":
    case "eye_lashes_upper_R":
    case "brow_L":
    case "brow_R":
      return 0.56;
    case "eye_iris_L":
    case "eye_iris_R":
    case "eye_highlight_main_L":
    case "eye_highlight_main_R":
    case "eye_highlight_sub_L":
    case "eye_highlight_sub_R":
    case "eye_starry_L":
    case "eye_starry_R":
      return 0.62;
    case "bangs":
    case "side_hair_L":
    case "side_hair_R":
    case "twintail_L":
    case "twintail_R":
    case "ahoge":
    case "headwear":
    case "glasses":
    case "animal_ear_L":
    case "animal_ear_R":
      return 0.78;
    case "nose":
      return 1.25;
    default:
      return 0.35;
  }
}

function getHeadScale(pivots: StudioRigPivots, canvasH: number): number {
  const eyeDist = Math.hypot(
    pivots.eyeLCenter[0] - pivots.eyeRCenter[0],
    pivots.eyeLCenter[1] - pivots.eyeRCenter[1],
  );
  return Math.max(24, eyeDist * 2.2, canvasH * 0.18);
}

/**
 * Stage 1 FK: Evaluates torso & lower-body deformation around the lower torso anchor.
 * Identical equation is shared by torso meshes and the neck/head chain origin.
 */
export function evalBodyPoint(
  x: number,
  y: number,
  pivots: StudioRigPivots,
  params: StudioParameters,
  canvasW: number,
  canvasH: number,
  out: [number, number],
): void {
  const anchorX = pivots.neckPivot[0];
  const anchorY = Math.min(canvasH * 0.96, pivots.neckPivot[1] + canvasH * 0.32);
  const torsoSpan = Math.max(24, anchorY - pivots.neckPivot[1]);
  const upperWeight = clampNumber((anchorY - y) / torsoSpan, 0, 1.35);

  const dx = x - anchorX;
  const dy = y - anchorY;
  const rollRad = clampNumber(params.bodyAngleZ, -15, 15) * DEG_TO_RAD * 0.85 * Math.min(1, upperWeight + 0.15);
  const cosR = Math.cos(rollRad);
  const sinR = Math.sin(rollRad);

  const rx = dx * cosR - dy * sinR;
  const ry = dx * sinR + dy * cosR;

  const bodyYaw = clampNumber(params.bodyAngleX / 10, -1, 1);
  const bodyPitch = clampNumber(params.bodyAngleY / 10, -1, 1);
  const breath = clampNumber(params.breath, 0, 1);

  const shiftX = bodyYaw * Math.max(8, canvasW * 0.012) * upperWeight;
  const shiftY =
    bodyPitch * Math.max(6, canvasH * 0.008) * upperWeight -
    breath * Math.max(3, canvasH * 0.0055) * smoothstep01(upperWeight);
  const breathExpandX =
    dx * breath * 0.018 * smoothstep01(clampNumber(1 - Math.abs(upperWeight - 0.55) * 1.4, 0, 1));

  out[0] = anchorX + rx + shiftX + breathExpandX;
  out[1] = anchorY + ry + shiftY;
}

/**
 * Stage 2 FK: Evaluates smooth 3-tier neck bend composed onto `evalBodyPoint`.
 * From `collarTopY` (or `neckPivot[1]`) up to `headPivot[1]`, head motion smoothly
 * ramps from 0% to 100%, guaranteeing zero gap between torso, neck, and head.
 */
export function evalNeckPoint(
  x: number,
  y: number,
  pivots: StudioRigPivots,
  params: StudioParameters,
  canvasW: number,
  canvasH: number,
  out: [number, number],
): void {
  const bodyPt: [number, number] = [0, 0];
  evalBodyPoint(x, y, pivots, params, canvasW, canvasH, bodyPt);

  const neckOriginBody: [number, number] = [0, 0];
  evalBodyPoint(
    pivots.neckPivot[0],
    pivots.neckPivot[1],
    pivots,
    params,
    canvasW,
    canvasH,
    neckOriginBody,
  );

  const collarBottomY = pivots.collarTopY ?? pivots.neckPivot[1];
  const headTopY = pivots.headPivot[1];
  const neckHeight = Math.max(8, collarBottomY - headTopY);
  const t = smoothstep01((collarBottomY - y) / neckHeight);

  if (t <= 0) {
    out[0] = bodyPt[0];
    out[1] = bodyPt[1];
    return;
  }

  const headScale = getHeadScale(pivots, canvasH);
  const yawShift = clampNumber(params.angleX / 30, -1, 1) * headScale * 0.08 * t;
  const pitchShift = clampNumber(params.angleY / 30, -1, 1) * headScale * 0.06 * t;
  const rollRad = clampNumber(params.angleZ, -35, 35) * DEG_TO_RAD * 0.45 * t;

  const relX = bodyPt[0] - neckOriginBody[0];
  const relY = bodyPt[1] - neckOriginBody[1];
  const cosR = Math.cos(rollRad);
  const sinR = Math.sin(rollRad);

  out[0] = neckOriginBody[0] + relX * cosR - relY * sinR + yawShift;
  out[1] = neckOriginBody[1] + relX * sinR + relY * cosR + pitchShift;
}

/**
 * Computes the live world-space head pivot after Body + Neck forward kinematics.
 */
export function computeLiveHeadPivot(
  pivots: StudioRigPivots,
  params: StudioParameters,
  canvasW: number,
  canvasH: number,
): [number, number] {
  const live: [number, number] = [0, 0];
  evalNeckPoint(
    pivots.headPivot[0],
    pivots.headPivot[1],
    pivots,
    params,
    canvasW,
    canvasH,
    live,
  );
  return live;
}

/**
 * Symmetric 2.5D head projection anchored strictly to `liveHeadPivot`.
 * Uses pure roll (`AngleZ`), symmetric horizontal yaw foreshortening (`cos(yaw)`),
 * and role depth parallax — intentionally avoiding any linear `AngleX * AngleY` eye shear.
 */
export function applyHeadProjection(
  localX: number,
  localY: number,
  depthParallax: number,
  pivots: StudioRigPivots,
  liveHeadPivot: readonly [number, number],
  params: StudioParameters,
  canvasH: number,
  out: [number, number],
): void {
  const headScale = getHeadScale(pivots, canvasH);
  const yawRad = clampNumber(params.angleX, -35, 35) * DEG_TO_RAD;
  const pitchRad = clampNumber(params.angleY, -35, 35) * DEG_TO_RAD;
  const rollRad = clampNumber(params.angleZ, -35, 35) * DEG_TO_RAD;

  const dx = localX - pivots.headPivot[0];
  const dy = localY - pivots.headPivot[1];

  const yawScale = Math.cos(yawRad * 0.52);
  const pitchScale = Math.cos(pitchRad * 0.45);
  const px = dx * yawScale + Math.sin(yawRad) * headScale * (0.22 + depthParallax * 0.14);
  const py = dy * pitchScale - Math.sin(pitchRad) * headScale * (0.18 + depthParallax * 0.10);

  const cosR = Math.cos(rollRad);
  const sinR = Math.sin(rollRad);

  out[0] = liveHeadPivot[0] + px * cosR - py * sinR;
  out[1] = liveHeadPivot[1] + px * sinR + py * cosR;
}

function isHeadAttachedRole(role: StudioPartRole): boolean {
  switch (role) {
    case "body_inner":
    case "neck_shadow":
    case "collar_back":
    case "jacket_torso":
    case "skirt":
    case "cloth_sway":
    case "arm_L":
    case "arm_R":
    case "ribbon":
    case "strap":
      return false;
    default:
      return true;
  }
}

function applyBustDisplacement(
  x: number,
  y: number,
  pivots: StudioRigPivots,
  params: StudioParameters,
  physics: StudioPhysicsOutputs,
  out: [number, number],
): void {
  out[0] = x;
  out[1] = y;
  const bust = pivots.bust;
  if (!bust || bust.amount <= 0) return;

  const rx = Math.max(8, bust.radius[0]);
  const ry = Math.max(8, bust.radius[1]);
  const dLeft = ((x - bust.left[0]) / rx) ** 2 + ((y - bust.left[1]) / ry) ** 2;
  const dRight = ((x - bust.right[0]) / rx) ** 2 + ((y - bust.right[1]) / ry) ** 2;
  const w = Math.max(Math.exp(-dLeft * 1.5), Math.exp(-dRight * 1.5));
  if (w < 1e-4) return;

  const amp = bust.amount * clampNumber(rx * 0.14, 2, 16);
  out[0] += (params.bustX + physics.bustX * 0.7) * amp * w;
  out[1] += (params.bustY + physics.bustY * 0.7 - params.breath * 0.35) * amp * w;
}

/**
 * Deforms every vertex of `grid` for a `StudioPartSpec` into `outXY` (length `grid.vertexCount * 2`).
 */
export function deformStudioPartMesh(
  part: Pick<StudioPartSpec, "role">,
  grid: GridMesh,
  pivots: StudioRigPivots,
  params: StudioParameters,
  physics: StudioPhysicsOutputs,
  canvasW: number,
  canvasH: number,
  outXY: Float32Array,
): void {
  const role = part.role;
  const headScale = getHeadScale(pivots, canvasH);
  const liveHeadPivot = computeLiveHeadPivot(pivots, params, canvasW, canvasH);
  const depth = getRoleDepthParallax(role);

  const surfaceOffsets = createIdentitySurfaceOffsets();
  if (role === "face_base") {
    fillCheekJawSurface(
      surfaceOffsets,
      params.cheekPuff,
      params.mouthOpenY,
      params.angleX,
      headScale * 0.08,
    );
  } else if (role === "back_hair" || role === "back_hair_strand") {
    fillHairWaveSurface(
      surfaceOffsets,
      params.hairBack * 0.55 + physics.hairBackMid,
      params.hairBack + physics.hairBackTip,
      Math.abs(params.angleX / 30) * 0.25,
      Math.max(10, grid.bounds.w * 0.07),
    );
  } else if (role === "side_hair_L" || role === "side_hair_R" || role === "twintail_L" || role === "twintail_R") {
    fillHairWaveSurface(
      surfaceOffsets,
      params.hairSide * 0.55 + physics.hairSideMid,
      params.hairSide + physics.hairSideTip,
      Math.abs(params.angleZ / 30) * 0.2,
      Math.max(8, grid.bounds.w * 0.08),
    );
  } else if (role === "bangs" || role === "ahoge") {
    const drive =
      role === "ahoge"
        ? params.hairFront * 0.65 + physics.ahoge
        : params.hairFront + physics.hairFront;
    fillHairWaveSurface(
      surfaceOffsets,
      drive * 0.5,
      drive,
      0,
      Math.max(6, grid.bounds.h * 0.06),
    );
  }

  const headAttached = isHeadAttachedRole(role);
  const deltaTmp: [number, number] = [0, 0];
  const worldTmp: [number, number] = [0, 0];
  const bustTmp: [number, number] = [0, 0];

  const vCount = grid.vertexCount;
  for (let i = 0; i < vCount; i++) {
    const off = i * 2;
    let x = grid.restXY[off];
    let y = grid.restXY[off + 1];
    const u = grid.localUV[off];
    const v = grid.localUV[off + 1];

    // 1. Local role-specific deformation in rest coordinates
    if (
      role === "face_base" ||
      role === "back_hair" ||
      role === "back_hair_strand" ||
      role === "side_hair_L" ||
      role === "side_hair_R" ||
      role === "twintail_L" ||
      role === "twintail_R" ||
      role === "bangs" ||
      role === "ahoge"
    ) {
      evalCubicBezierSurfaceDelta(surfaceOffsets, u, v, deltaTmp);
      x += deltaTmp[0];
      y += deltaTmp[1];
    } else if (role === "eye_sclera_L" || role === "eye_sclera_R") {
      const open = role === "eye_sclera_L" ? params.eyeLOpen : params.eyeROpen;
      const smile = role === "eye_sclera_L" ? params.eyeLSmile : params.eyeRSmile;
      const eyeCy = role === "eye_sclera_L" ? pivots.eyeLCenter[1] : pivots.eyeRCenter[1];
      const upperDrop = (1 - clampNumber(open, 0, 1.2)) * (1 - v);
      const smileLift = clampNumber(smile, 0, 1) * v * 0.28;
      y = eyeCy + (y - eyeCy) * (1 - upperDrop * 0.85) - smileLift * grid.bounds.h;
    } else if (
      role === "eye_iris_L" ||
      role === "eye_iris_R" ||
      role === "eye_highlight_main_L" ||
      role === "eye_highlight_main_R" ||
      role === "eye_highlight_sub_L" ||
      role === "eye_highlight_sub_R" ||
      role === "eye_starry_L" ||
      role === "eye_starry_R"
    ) {
      const gazeRange = Math.max(4, headScale * 0.055);
      const isHighlight =
        role === "eye_highlight_main_L" ||
        role === "eye_highlight_main_R" ||
        role === "eye_highlight_sub_L" ||
        role === "eye_highlight_sub_R";
      const jellyScale = isHighlight ? 1.0 : 0.45;
      x += params.eyeBallX * gazeRange + physics.eyeJellyX * gazeRange * 0.35 * jellyScale;
      y -= params.eyeBallY * gazeRange * 0.85 - physics.eyeJellyY * gazeRange * 0.35 * jellyScale;
    } else if (
      role === "eye_lashes_upper_L" ||
      role === "eye_lashes_upper_R" ||
      role === "eye_crease_L" ||
      role === "eye_crease_R"
    ) {
      const isL = role === "eye_lashes_upper_L" || role === "eye_crease_L";
      const open = isL ? params.eyeLOpen : params.eyeROpen;
      const smile = isL ? params.eyeLSmile : params.eyeRSmile;
      const lidDrop = (1 - clampNumber(open, 0, 1.2)) * Math.max(6, grid.bounds.h * 0.72);
      const arch = evalCubicBezier1D(
        0,
        -smile * 4.5,
        -smile * 4.5,
        physics.lashWiggle * (isL ? 2.5 : -2.5),
        isL ? u : 1 - u,
      );
      y += lidDrop + arch * (1 - v * 0.4);
    } else if (role === "eye_lashes_lower_L" || role === "eye_lashes_lower_R") {
      const isL = role === "eye_lashes_lower_L";
      const smile = isL ? params.eyeLSmile : params.eyeRSmile;
      const open = isL ? params.eyeLOpen : params.eyeROpen;
      const lift = clampNumber(smile, 0, 1) * 4.2 + (1 - clampNumber(open, 0, 1)) * 1.4;
      y -= lift * (0.4 + 0.6 * Math.sin(u * Math.PI));
    } else if (role === "brow_L" || role === "brow_R") {
      const isL = role === "brow_L";
      const browY = isL ? params.browLY : params.browRY;
      const browAngle = isL ? params.browLAngle : params.browRAngle;
      const browForm = isL ? params.browLForm : params.browRForm;
      const tLocal = isL ? u : 1 - u;
      const yShift = -browY * Math.max(5, headScale * 0.045);
      const tilt = (tLocal - 0.5) * browAngle * Math.max(4, headScale * 0.035);
      const curve = evalCubicBezier1D(0, browForm * 5.0, browForm * 5.0, 0, tLocal);
      y += yShift + tilt - curve;
    } else if (
      role === "mouth_cavity" ||
      role === "mouth_tongue" ||
      role === "mouth_teeth" ||
      role === "mouth_lip_open" ||
      role === "mouth_closed" ||
      role === "mouth_pout"
    ) {
      const cx = pivots.mouthCenter[0];
      const cy = pivots.mouthCenter[1];
      const relX = x - cx;
      const relY = y - cy;
      const open = clampNumber(params.mouthOpenY, 0, 1);
      const form = clampNumber(params.mouthForm, -1, 1);
      const funnel = clampNumber(params.mouthFunnel, 0, 1);
      const pucker = clampNumber(params.mouthPucker, 0, 1);
      const widthScale = 1 + form * 0.16 - pucker * 0.24 - funnel * 0.10;
      const heightScale =
        role === "mouth_closed"
          ? 1
          : 1 + open * 0.45 + funnel * 0.25;
      const cornerLift = form * Math.abs(u - 0.5) * 6.0;
      const lateral = params.mouthX * Math.max(3, headScale * 0.025);
      x = cx + relX * widthScale + lateral;
      y = cy + relY * heightScale - cornerLift;
    } else if (role === "animal_ear_L" || role === "animal_ear_R") {
      const perk =
        (params.eyeLSmile + params.eyeRSmile) * 0.5 * 4.5 +
        physics.earBounce * 6.0;
      y -= perk * (1 - v * 0.5);
      x += physics.earBounce * (role === "animal_ear_L" ? 3.5 : -3.5) * (1 - v);
    }

    // 2. Forward Kinematics projection
    if (headAttached) {
      applyHeadProjection(x, y, depth, pivots, liveHeadPivot, params, canvasH, worldTmp);
    } else if (role === "body_inner" || role === "neck_shadow") {
      evalNeckPoint(x, y, pivots, params, canvasW, canvasH, worldTmp);
      if (role === "neck_shadow") {
        worldTmp[0] += clampNumber(params.angleX / 30, -1, 1) * headScale * 0.05;
        worldTmp[1] += clampNumber(params.angleY / 30, -1, 1) * headScale * 0.04;
      } else {
        applyBustDisplacement(worldTmp[0], worldTmp[1], pivots, params, physics, bustTmp);
        worldTmp[0] = bustTmp[0];
        worldTmp[1] = bustTmp[1];
      }
    } else if (role === "collar_back") {
      evalBodyPoint(x, y, pivots, params, canvasW, canvasH, worldTmp);
    } else if (role === "jacket_torso") {
      evalBodyPoint(x, y, pivots, params, canvasW, canvasH, worldTmp);
      applyBustDisplacement(worldTmp[0], worldTmp[1], pivots, params, physics, bustTmp);
      worldTmp[0] = bustTmp[0];
      worldTmp[1] = bustTmp[1];
    } else if (role === "skirt" || role === "cloth_sway") {
      const sway = (physics.skirtMid * (1 - v * 0.5) + physics.skirtTip * v) * v;
      const flare = params.breath * 3.5 * (u - 0.5) * v;
      evalBodyPoint(
        x + sway * Math.max(8, grid.bounds.w * 0.06) + flare,
        y - Math.abs(sway) * 2.0 * v,
        pivots,
        params,
        canvasW,
        canvasH,
        worldTmp,
      );
    } else if (role === "ribbon" || role === "strap") {
      const whip = (physics.ribbonMid * (1 - v * 0.4) + physics.ribbonTip * v) * v;
      evalBodyPoint(
        x + whip * Math.max(6, grid.bounds.w * 0.1),
        y - Math.abs(whip) * 1.5 * v,
        pivots,
        params,
        canvasW,
        canvasH,
        worldTmp,
      );
    } else if (role === "arm_L" || role === "arm_R") {
      const sign = role === "arm_L" ? 1 : -1;
      const swing = (params.armSway + physics.armSway * 0.65) * sign * v;
      evalBodyPoint(
        x + swing * Math.max(6, grid.bounds.w * 0.08),
        y - Math.abs(swing) * 2.0 * v,
        pivots,
        params,
        canvasW,
        canvasH,
        worldTmp,
      );
    } else {
      evalBodyPoint(x, y, pivots, params, canvasW, canvasH, worldTmp);
    }

    outXY[off] = worldTmp[0];
    outXY[off + 1] = worldTmp[1];
  }
}
