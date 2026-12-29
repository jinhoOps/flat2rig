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
  /** Overrides the pivot derived from the id (rig units). */
  pivot?: Vec;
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
  faceTurn?: { chinHeight: number };
  head9Axis?: ReturnType<typeof turnAt>;
  parts: EngineRigPart[];
}

/**
 * The engine's nine-pose head table, written only for the strength it scales the turn by. It reads that
 * only when a part is bound to a grid, so the hair and face get one that moves nothing.
 */
function turnAt(strength: number) {
  const still = Array<number>(16).fill(0);
  const unmoved = { center: { dx: still, dy: still } };
  return { version: 1 as const, parallaxScale: strength, groups: { hair: unmoved, face: unmoved } };
}

/**
 * The engine's motion is in canvas pixels, tuned for eyes about 40–120 px apart, so the rig is written at
 * this eye distance. Part pictures keep their own resolution (bounds and texture size are independent).
 */
export const RIG_EYE_DISTANCE = 115;

/** Rig units per texture pixel. Small art is never enlarged. */
export function rigScale(eyeDistance: number): number {
  return eyeDistance > RIG_EYE_DISTANCE ? RIG_EYE_DISTANCE / eyeDistance : 1;
}

/** Head and neck pivots sit this share of the eye-to-chin height above and below the chin. */
const PIVOT_OFFSET = 0.25;
const CHIN_HEIGHT_RANGE = [0.5, 1.5] as const;

const round = (v: number) => Math.round(v * 100) / 100;

/** Eye midpoint, unit axes of the face (across: character right → left; down: perpendicular) and eye distance. */
function faceAxes(eyeL: Point, eyeR: Point) {
  const gap = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y);
  const across = gap ? { x: (eyeL.x - eyeR.x) / gap, y: (eyeL.y - eyeR.y) / gap } : { x: 1, y: 0 };
  return {
    gap,
    across,
    down: { x: -across.y, y: across.x },
    mid: { x: (eyeL.x + eyeR.x) / 2, y: (eyeL.y + eyeR.y) / 2 },
  };
}

/** Chin below the eye line and off the midline, both in eye distances along the face's own axes. */
function chinOffset(project: PivotSource) {
  const { eyeL, eyeR, chin } = project.landmarks;
  const { gap, across, down, mid } = faceAxes(eyeL, eyeR);
  const x = chin.x - mid.x,
    y = chin.y - mid.y;
  return { gap, v: (x * down.x + y * down.y) / gap, u: (x * across.x + y * across.y) / gap };
}

/** Eye-to-chin height in eye distances within the engine's range, or undefined when it cannot be a face. */
function chinRatio(project: PivotSource): number | undefined {
  const { gap, u, v } = chinOffset({ ...project, landmarks: { ...project.landmarks, ...faceCentre(project) } });
  if (!(gap >= 4) || !(v > 0.2 && v < 2.2) || !(Math.abs(u) < 0.8)) return undefined;
  return Math.min(CHIN_HEIGHT_RANGE[1], Math.max(CHIN_HEIGHT_RANGE[0], v));
}

/** `faceTurn.chinHeight`, or undefined when the landmarks cannot be a face. */
export function chinHeight(project: PivotSource): number | undefined {
  const ratio = chinRatio(project);
  return ratio === undefined ? undefined : Math.round(ratio * 100) / 100;
}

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

type PivotSource = Pick<Project, "landmarks" | "landmarkProvenance">;

/**
 * Head and neck pivots on the face's midline, a quarter of the eye-to-chin height above and below the chin.
 * `scale` is rig units per canvas pixel.
 */
export function derivePivots(project: PivotSource, scale: number): RigPivots {
  const lm = { ...project.landmarks, ...faceCentre(project) };
  const at = (p: Point): Vec => [round(p.x * scale), round(p.y * scale)];
  const { gap, down, mid } = faceAxes(lm.eyeL, lm.eyeR);
  const height = (chinRatio(project) ?? 1) * gap;
  const onMidline = (t: number) => at({ x: mid.x + down.x * height * t, y: mid.y + down.y * height * t });
  return {
    headPivot: onMidline(1 - PIVOT_OFFSET),
    neckPivot: onMidline(1 + PIVOT_OFFSET),
    eyeLCenter: at(lm.eyeL),
    eyeRCenter: at(lm.eyeR),
    mouthCenter: at(lm.mouth),
  };
}

/** The point a part turns or sways around, from its engine id. */
export function partPivot(id: string, bounds: Bounds, pivots: RigPivots): Vec {
  const cx = round(bounds.x + bounds.w / 2);
  const cy = round(bounds.y + bounds.h / 2);
  if (id.startsWith("eye_L")) return pivots.eyeLCenter;
  if (id.startsWith("eye_R")) return pivots.eyeRCenter;
  if (id.startsWith("mouth_")) return pivots.mouthCenter;
  if (id.startsWith("face_base") || id.startsWith("headdress_back") || id.startsWith("headdress_main"))
    return pivots.headPivot;
  if (id.startsWith("body_inner") || id.startsWith("neck_")) return pivots.neckPivot;

  // The front hair parts turn around one root above the eyes; the rear mass around the eye line.
  const { gap, across, down, mid } = faceAxes(
    { x: pivots.eyeLCenter[0], y: pivots.eyeLCenter[1] },
    { x: pivots.eyeRCenter[0], y: pivots.eyeRCenter[1] },
  );
  const fromEyes = (u: number, v: number): Vec => [
    round(mid.x + (across.x * u + down.x * v) * gap),
    round(mid.y + (across.y * u + down.y * v) * gap),
  ];
  if (/^hair_bangs_earring/.test(id)) return [cx, bounds.y];
  if (/^hair_bangs/.test(id)) return fromEyes(0, -1.1);
  if (/^hair_side_L/.test(id)) return fromEyes(0.3, -1.1);
  if (/^hair_side_R/.test(id)) return fromEyes(-0.3, -1.1);
  if (/^back_hair(?!_low)/.test(id)) return fromEyes(0, 0);
  if (id.startsWith("glasses")) return fromEyes(0, 0);
  // Hanging things sway from their top edge.
  if (/^(hair_|twintail|ribbon|skirt|strap|arm_|sleeve)/.test(id)) return [cx, bounds.y];
  if (id === "ahoge") return [cx, bounds.y + bounds.h];
  return [cx, cy];
}

/** Mesh density of the parts that bend visibly (columns, rows), as in the hand-built packs. */
const MESH: readonly (readonly [RegExp, number, number])[] = [
  [/^back_hair_low/, 14, 12],
  [/^back_hair/, 16, 14],
  [/^hair_bangs/, 14, 12],
  [/^hair_side_/, 10, 14],
  [/^face_base/, 14, 14],
  [/^headdress_(back|main)/, 12, 12],
  [/^body_inner/, 16, 36],
  [/^jacket_torso/, 14, 12],
  [/^arm_/, 8, 10],
  [/^collar_front/, 10, 6],
  [/^ear_/, 4, 6],
  [/^(nose|eye_[LR]_highlight)/, 4, 4],
  [/^eye_[LR]_iris/, 6, 6],
  [/^eye_[LR]_(sclera|closed|lashes_upper)/, 8, 4],
  [/^eye_[LR]_(crease|lashes_lower)/, 6, 2],
  [/^mouth_(tongue|teeth)/, 6, 4],
  [/^mouth_closed/, 8, 4],
  [/^mouth_/, 8, 6],
  [/^brow_/, 8, 2],
  [/^glasses/, 8, 4],
];

const cells = (length: number, size: number) => Math.max(2, Math.min(16, Math.round(length / size)));

function mesh(id: string, bounds: Bounds): [number, number] {
  const known = MESH.find(([re]) => re.test(id));
  return known ? [known[1], known[2]] : [cells(bounds.w, 48), cells(bounds.h, 48)];
}

/** `parts` in composite order, bottom first. */
export function buildRig(input: {
  packId: string;
  modelName: string;
  canvasWidth: number;
  canvasHeight: number;
  pivots: RigPivots;
  chinHeight?: number;
  /** Share of the engine's full head turn; absent means all of it. */
  turnStrength?: number;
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
    ...(input.chinHeight !== undefined ? { faceTurn: { chinHeight: input.chinHeight } } : {}),
    ...(input.turnStrength !== undefined ? { head9Axis: turnAt(input.turnStrength) } : {}),
    parts: input.parts.map((p, i) => ({
      id: p.id,
      name: p.name,
      group: p.group,
      zIndex: i,
      pivot: p.pivot ?? partPivot(p.id, p.bounds, pivots),
      meshCols: mesh(p.id, p.bounds)[0],
      meshRows: mesh(p.id, p.bounds)[1],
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
  /** Rig units per engine pixel: 1 at `RIG_EYE_DISTANCE`, less for smaller art. */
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
      bangsShadow: { alpha: 0.1, offsetY: Math.max(1, Math.round(7 * input.scale)) },
      // With a closed-eye picture too: it keeps half-shut eyes sharp and a blink distinct from a smile.
      lashBend: true,
      mouthLine: true,
    },
    license: "All Rights Reserved",
    i18n: {
      "zh-CN": text("工作室", "由 flat2rig 制作的角色", "移动头部、眨眼、张嘴", "flat2rig, 自制角色"),
      en: text("Studio", "Character made with flat2rig", "Turn the head, blink and talk", "flat2rig, custom character"),
      ko: text("스튜디오", "flat2rig로 만든 캐릭터", "고개·눈·입이 움직입니다", "flat2rig, 내 캐릭터"),
    },
  };
}
