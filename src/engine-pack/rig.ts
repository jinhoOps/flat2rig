/** `rig.json` (schema 2) and `pack.json` (schema 1) builders. All rig coordinates are canvas pixels. */
import type { Point, Project } from "../types";
import type { EngineGroup } from "./ids";
import type { Bounds } from "./textures";

export type Vec = [number, number];

export interface RigPivots {
  headPivot: Vec;
  neckPivot: Vec;
  eyeLCenter: Vec;
  eyeRCenter: Vec;
  mouthCenter: Vec;
}

export interface RigPartSpec {
  id: string;
  name: string;
  group: EngineGroup;
  bounds: Bounds;
  clipBy?: string;
}

export interface EngineRigPart {
  id: string;
  name: string;
  group: EngineGroup;
  zIndex: number;
  pivot: Vec;
  meshCols: number;
  meshRows: number;
  src: string;
  bounds: Bounds;
  visible: true;
  opacity: 1;
  clipBy?: string;
}

export interface EngineRig extends RigPivots {
  schema: 2;
  modelName: string;
  version: string;
  canvasWidth: number;
  canvasHeight: number;
  bust: false;
  parts: EngineRigPart[];
}

/** Neck pivot distance below the chin, in head heights. */
const NECK_DROP = 0.14;

const round = (v: number) => Math.round(v * 10) / 10;

/** How far off the eyes' midline a detection may sit, in eye distances, before it counts as a miss. */
const MOUTH_OFF_MIDLINE = 0.12;
const CHIN_OFF_MIDLINE = 0.15;

/**
 * Mouth and chin with detector misses moved back onto the face's midline (the perpendicular through
 * the middle of the eyes), keeping their height. Hands or a small mouth can pull both onto a cheek.
 * Points the user placed are left alone.
 */
function faceCentre(project: PivotSource): { mouth: Point; chin: Point } {
  const { eyeL, eyeR, mouth, chin } = project.landmarks;
  const span = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y);
  if (!span) return { mouth, chin };
  const mid = { x: (eyeL.x + eyeR.x) / 2, y: (eyeL.y + eyeR.y) / 2 };
  const across = { x: (eyeL.x - eyeR.x) / span, y: (eyeL.y - eyeR.y) / span };
  const settle = (p: Point, id: "mouth" | "chin", limit: number): Point => {
    if (project.landmarkProvenance?.[id] === "manual") return p;
    const off = (p.x - mid.x) * across.x + (p.y - mid.y) * across.y;
    if (Math.abs(off) <= limit * span) return p;
    return { x: p.x - across.x * off, y: p.y - across.y * off };
  };
  return { mouth: settle(mouth, "mouth", MOUTH_OFF_MIDLINE), chin: settle(chin, "chin", CHIN_OFF_MIDLINE) };
}

type PivotSource = Pick<Project, "landmarks" | "rigProfile" | "landmarkProvenance">;

/** From landmarks (chin = head pivot), or `rigProfile.studioPivots` when the project carries them. */
export function derivePivots(project: PivotSource, scale: number): RigPivots {
  const lm = { ...project.landmarks, ...faceCentre(project) };
  const at = (p: Point): Vec => [round(p.x * scale), round(p.y * scale)];
  const headH = Math.hypot(lm.chin.x - lm.crown.x, lm.chin.y - lm.crown.y) || 1;
  const down = { x: (lm.chin.x - lm.crown.x) / headH, y: (lm.chin.y - lm.crown.y) / headH };
  const derived: RigPivots = {
    headPivot: at(lm.chin),
    neckPivot: at({ x: lm.chin.x + down.x * headH * NECK_DROP, y: lm.chin.y + down.y * headH * NECK_DROP }),
    eyeLCenter: at(lm.eyeL),
    eyeRCenter: at(lm.eyeR),
    mouthCenter: at(lm.mouth),
  };
  const saved = project.rigProfile.studioPivots;
  if (!saved) return derived;
  for (const key of Object.keys(derived) as (keyof RigPivots)[]) {
    const v = saved[key];
    if (v && v.every(Number.isFinite)) derived[key] = [round(v[0] * scale), round(v[1] * scale)];
  }
  return derived;
}

/** The point a part turns or sways around, from its engine id. */
export function partPivot(id: string, bounds: Bounds, pivots: RigPivots): Vec {
  const cx = round(bounds.x + bounds.w / 2);
  const cy = round(bounds.y + bounds.h / 2);
  if (id.startsWith("eye_L")) return pivots.eyeLCenter;
  if (id.startsWith("eye_R")) return pivots.eyeRCenter;
  if (id.startsWith("mouth_")) return pivots.mouthCenter;
  if (id.startsWith("face_base")) return pivots.headPivot;
  if (id.startsWith("body_inner") || id.startsWith("neck_")) return pivots.neckPivot;
  // Hanging things sway from their top edge.
  if (/^(back_hair|hair_|twintail|ribbon|skirt|strap|arm_|sleeve)/.test(id)) return [cx, bounds.y];
  if (id === "ahoge") return [cx, bounds.y + bounds.h];
  return [cx, cy];
}

const cells = (length: number, size: number) => Math.max(2, Math.min(16, Math.round(length / size)));

/** `parts` in composite order, bottom first. */
export function buildRig(input: {
  packId: string;
  modelName: string;
  canvasWidth: number;
  canvasHeight: number;
  pivots: RigPivots;
  parts: RigPartSpec[];
}): EngineRig {
  const { packId, pivots } = input;
  return {
    schema: 2,
    modelName: input.modelName,
    version: "1.0.0",
    canvasWidth: input.canvasWidth,
    canvasHeight: input.canvasHeight,
    ...pivots,
    bust: false,
    parts: input.parts.map((p, i) => ({
      id: p.id,
      name: p.name,
      group: p.group,
      zIndex: i,
      pivot: partPivot(p.id, p.bounds, pivots),
      meshCols: cells(p.bounds.w, 48),
      meshRows: cells(p.bounds.h, 48),
      src: `./characters/${packId}/parts/${p.id}.png`,
      bounds: p.bounds,
      visible: true,
      opacity: 1,
      ...(p.clipBy ? { clipBy: p.clipBy } : {}),
    })),
  };
}

export function buildPackJson(input: {
  packId: string;
  name: string;
  accent: string;
  lashBend: boolean;
  scale: number;
}) {
  const name = input.name.trim() || input.packId;
  const text = (studio: string, tagline: string, hint: string, keywords: string) => ({
    name,
    studioTitle: `${name} ${studio}`,
    tagline,
    featureHint: hint,
    keywords,
  });
  return {
    schema: 1,
    id: input.packId,
    order: 900,
    accent: input.accent,
    assetBase: `./characters/${input.packId}`,
    rig: "rig.json",
    avatar: { candidates: ["avatar.png"], badgeStyle: "portrait" },
    render: {
      bangsShadow: { alpha: 0.12, offsetY: Math.max(1, Math.round(7 * input.scale)) },
      ...(input.lashBend ? { lashBend: true } : {}),
    },
    license: "All Rights Reserved",
    i18n: {
      "zh-CN": text("工作室", "由 flat2rig 制作的角色", "移动头部、眨眼、张嘴", "flat2rig, 自制角色"),
      en: text("Studio", "Character made with flat2rig", "Turn the head, blink and talk", "flat2rig, custom character"),
      ko: text("스튜디오", "flat2rig로 만든 캐릭터", "고개·눈·입이 움직입니다", "flat2rig, 내 캐릭터"),
    },
  };
}
