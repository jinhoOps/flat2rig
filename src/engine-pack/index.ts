/**
 * flat2rig `Project` → LangCore Live2D Studio character pack (files only, nothing is written).
 * Works from the engine's public file format; no engine code is used (LangCore is AGPL-3.0).
 */
import { effectiveMask } from "../engine";
import { lashOnLid } from "./smileEye";
import { softTurnReason, turnSigns, turnStrength } from "./headTurn";
import { encodePngRgba } from "../layerProject";
import type { Part, Project, ShapeSubstituteAsset } from "../types";
import { partLabel } from "../types";
import { engineTarget, isValidPackId, makePackId, uniqueId, type EngineGroup, type PartPlace } from "./ids";
import {
  blendIssue,
  noSmileDrawingIssue,
  faceTurnIssue,
  landmarkIssues,
  layerIssues,
  missingEyeWhiteIssue,
  mouthInFaceIssue,
  singleLayerEyeIssue,
  softTurnIssue,
  staticMouthIssue,
  unmappedIssue,
  type EnginePackIssue,
} from "./issues";
import {
  buildPackJson,
  buildRig,
  chinHeight,
  derivePivots,
  RIG_EYE_DISTANCE,
  rigScale,
  type RigPartSpec,
  type Vec,
} from "./rig";
import {
  alphaBounds,
  assetRaster,
  avatarRaster,
  compositeRasters,
  cropRaster,
  decodeFullCanvas,
  meanColor,
  partTexture,
  resizeRaster,
  sourcePixelsLoader,
  type Bounds,
  type Raster,
} from "./textures";

export type { EnginePackIssue } from "./issues";
export { makePackId } from "./ids";

export interface EnginePackFile {
  /** Relative to the engine folder, forward slashes. */
  path: string;
  bytes: Uint8Array;
}

export interface EnginePack {
  packId: string;
  files: EnginePackFile[];
  /** How far the head turns, after "auto" was resolved. */
  headTurn?: "large" | "soft";
  /** When any issue is an `error`, `files` is empty. */
  issues: EnginePackIssue[];
}

export interface EnginePackLayer {
  id: string;
  name: string;
  group: EngineGroup;
  /** flat2rig parts composited into this layer, bottom → top (empty for shape-asset drawings). */
  partIds: string[];
  /** A stand-in the engine needs for blinking: nothing is clipped to it. */
  helper?: boolean;
  /** Full-canvas straight RGBA, built on demand. */
  pixels: () => Uint8ClampedArray;
}

const ONE_LAYER_EYE = /^eye([LR])_all$/;
const EYE_DETAIL = (side: string) => ["white", "iris", "upper", "lower"].map((p) => `eye${side}_${p}`);

/** Visible, non-empty parts in composite order. A parent part is dropped when its details exist. */
export function exportableParts(project: Project): Part[] {
  const usable = project.parts
    .map((part, index) => ({ part, order: part.compositeOrder ?? index, index }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map(({ part }) => part)
    .filter((p) => p.visible && p.status !== "missing" && effectiveMask(p).some((v) => v > 0));
  const ids = new Set(usable.map((p) => p.id));
  return usable.filter((p) => {
    const eye = ONE_LAYER_EYE.exec(p.id);
    if (eye) return !EYE_DETAIL(eye[1]).some((id) => ids.has(id));
    if (p.id === "mouth_all") return !["mouth_upper", "mouth_lower", "mouth_inner"].some((id) => ids.has(id));
    return true;
  });
}

function placeOf(project: Project, part: Part): PartPlace {
  const mask = effectiveMask(part);
  let sum = 0,
    x = 0,
    y = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    sum += mask[i];
    x += mask[i] * (i % project.width);
    y += mask[i] * Math.floor(i / project.width);
  }
  const { eyeL, eyeR, chin } = project.landmarks;
  return {
    side: x / (sum || 1) > (eyeL.x + eyeR.x) / 2 ? "L" : "R",
    onHead: y / (sum || 1) < chin.y,
  };
}

/** A face detail that sits wholly between the eyes and the mouth is a nose: the engine turns it apart. */
function isNose(project: Project, part: Part): boolean {
  if (part.id !== "face_detail") return false;
  const mask = effectiveMask(part);
  const rgba = new Uint8ClampedArray(mask.length * 4);
  for (let i = 0; i < mask.length; i++) rgba[i * 4 + 3] = mask[i];
  const box = alphaBounds({ data: rgba, width: project.width, height: project.height });
  if (!box) return false;
  const { eyeL, eyeR, mouth } = project.landmarks;
  const gap = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y);
  const eyeY = (eyeL.y + eyeR.y) / 2;
  return box.w < gap * 0.5 && box.y > eyeY && box.y + box.h < mouth.y;
}

function presetAsset(project: Project, region: "eye_L" | "eye_R" | "mouth", kinds: string[]) {
  for (const kind of kinds) {
    const preset = project.shapePresets.find((s) => s.region === region && s.kind === kind && s.assetId);
    const asset = preset?.assetId ? project.shapeAssets?.[preset.assetId] : undefined;
    if (asset) return asset;
  }
  return undefined;
}

/** `*_skin` layers paint over the rest drawing; the engine fades the closed mouth out itself. */
const isDrawing = (partId: string) => !/skin/i.test(partId);

/**
 * Engine layers in composite order: parts mapped and merged, then closed eyes and the open mouth
 * from shape assets where the parts have none.
 */
export function planEngineLayers(
  project: Project,
  parts: Part[] = exportableParts(project),
): { layers: EnginePackLayer[]; issues: EnginePackIssue[] } {
  const { width, height } = project;
  const source = sourcePixelsLoader(project);
  const textures = new Map<Part, Uint8ClampedArray>();
  const texture = (p: Part) => {
    let t = textures.get(p);
    if (!t) textures.set(p, (t = partTexture(project, p, source)));
    return t;
  };
  const composite = (members: Part[]) => () => compositeRasters(members.map(texture), width, height);
  // A merged layer sits at its topmost member (the neck above the collar's back). Lower members must
  // not climb over the clothes between them, so those pixels are cut out; hair moves on its own and
  // cuts nothing.
  const merged = (members: Part[]) => () => {
    const top = parts.indexOf(members[members.length - 1]);
    const rasters = members.map((member) => {
      const between = parts
        .slice(parts.indexOf(member) + 1, top)
        .filter((p) => !members.includes(p) && !p.id.startsWith("hair"));
      if (!between.length) return texture(member);
      const cut = texture(member).slice();
      for (const cover of between.map(texture))
        for (let i = 3; i < cut.length; i += 4) cut[i] = (cut[i] * (255 - cover[i])) / 255;
      return cut;
    });
    return compositeRasters(rasters, width, height);
  };

  const issues: EnginePackIssue[] = [];
  const used = new Set<string>();
  const layers: EnginePackLayer[] = [];
  const merges = new Map<string, { layer: EnginePackLayer; members: Part[] }>();
  for (const part of parts) {
    if (part.blendMode && part.blendMode !== "normal") issues.push(blendIssue(part.id, partLabel(part.id, part.name), part.blendMode));
    if (ONE_LAYER_EYE.test(part.id)) issues.push(singleLayerEyeIssue(part.id));
    const target = isNose(project, part)
      ? { id: "nose", group: "face" as const, known: true, merge: undefined }
      : engineTarget(part.id, placeOf(project, part));
    if (!target.known) issues.push(unmappedIssue(part.id, partLabel(part.id, part.name)));
    const joined = target.merge ? merges.get(target.merge) : undefined;
    if (joined) {
      joined.members.push(part);
      joined.layer.partIds.push(part.id);
      layers.push(...layers.splice(layers.indexOf(joined.layer), 1));
      continue;
    }
    const members = [part];
    const layer: EnginePackLayer = {
      id: uniqueId(target.id, used),
      name: part.name,
      group: target.group,
      partIds: [part.id],
      pixels: target.merge ? merged(members) : composite(members),
    };
    layers.push(layer);
    if (target.merge) merges.set(target.merge, { layer, members });
  }

  // Hidden PSD states (closed eyes, open mouth) go where the PSD had them, ahead of any stand-in drawing.
  let previous: { after: string | null; layer: EnginePackLayer } | undefined;
  for (const state of project.stateLayers ?? []) {
    const target = engineTarget(state.id, { side: "L", onHead: true });
    const anchor = layers.findIndex((l) => state.after !== null && l.partIds.includes(state.after));
    const at =
      previous && previous.after === state.after
        ? layers.indexOf(previous.layer) + 1
        : anchor >= 0 || state.after === null
          ? anchor + 1
          : layers.length;
    const layer: EnginePackLayer = {
      id: uniqueId(target.id, used),
      name: state.id,
      group: target.group,
      partIds: [],
      pixels: () => decodeFullCanvas(state.texture, project, `상태 레이어 ${state.id}`),
    };
    layers.splice(at, 0, layer);
    previous = { after: state.after, layer };
  }

  const mouthIndex = () => {
    const at = layers.findIndex((l) => l.id.startsWith("mouth_"));
    if (at >= 0) return at;
    const face = layers.findIndex((l) => l.id === "face_base");
    return face >= 0 ? face + 1 : layers.length;
  };
  const addAssetLayer = (
    id: string,
    name: string,
    asset: ShapeSubstituteAsset,
    pick: (partId: string) => boolean,
    at: number,
  ) => {
    const pixels = assetRaster(asset, (l) => pick(l.partId), width, height);
    if (!pixels) return false;
    used.add(id);
    layers.splice(at, 0, { id, name, group: "face", partIds: [], pixels: () => pixels });
    return true;
  };

  for (const side of ["L", "R"] as const) {
    if (used.has(`eye_${side}_closed`)) continue;
    const asset = presetAsset(project, `eye_${side}`, ["closed"]);
    if (!asset) continue;
    let last = -1;
    layers.forEach((l, i) => l.id.startsWith(`eye_${side}_`) && (last = i));
    addAssetLayer(`eye_${side}_closed`, `감은 눈 ${side}`, asset, isDrawing, last >= 0 ? last + 1 : mouthIndex());
  }

  const missingWhite = addEyeApertures(layers, used, width, height);
  if (missingWhite.length) issues.push(missingEyeWhiteIssue(missingWhite));
  const moved = addLashSmileEyes(project, layers, used);
  // A drawing named for the smile is what it should show; anything else in that slot is standing in.
  const unsmiled = ["L", "R"].filter(
    (side) =>
      used.has(`eye_${side}_closed`) && !project.stateLayers?.some((s) => s.smile && s.id === `eye${side}_closed`),
  );
  if (unsmiled.length) issues.push(noSmileDrawingIssue(moved.length > 0));

  // A mouth painted into the face cannot be hidden, so drawings are not laid over it.
  const hasMouth = parts.some((p) => p.id.startsWith("mouth"));
  if (!hasMouth) issues.push(mouthInFaceIssue());

  // The mouth opens only when there is something to show: the drawn inner mouth, else a shape asset.
  if (hasMouth && !used.has("mouth_cavity") && !used.has("mouth_lip_open")) {
    const asset = presetAsset(project, "mouth", ["a", "o", "e", "i"]);
    if (asset) {
      const at = mouthIndex();
      const inner = (partId: string) => /inner|cavity|tongue|teeth/i.test(partId);
      const hasInner = addAssetLayer("mouth_cavity", "벌린 입 안", asset, inner, at);
      addAssetLayer("mouth_lip_open", "벌린 입술", asset, (id) => isDrawing(id) && !inner(id), at + (hasInner ? 1 : 0));
    }
  }
  if (hasMouth && !used.has("mouth_cavity") && !used.has("mouth_lip_open")) {
    // `mouth_closed` would fade away with nothing behind it.
    const closed = layers.find((l) => l.id === "mouth_closed");
    if (closed) {
      closed.id = uniqueId("face_mouth", used);
      issues.push(staticMouthIssue());
    }
  }

  // `mouth_cavity` is hidden at rest, so whatever of the drawn inner mouth shows at rest (above the
  // face, between the lips) has to be part of the resting `mouth_closed` picture too.
  const inner = parts.find((p) => p.id === "mouth_inner");
  const face = parts.findIndex((p) => p.id === "face");
  if (inner && parts.indexOf(inner) > face) {
    const rest = merges.get("mouth_closed");
    if (rest) {
      const members = parts.filter((p) => p === inner || rest.members.includes(p));
      rest.layer.pixels = composite(members);
    } else {
      const at = layers.findIndex((l) => l.id === "mouth_cavity");
      used.add("mouth_closed");
      layers.splice(at + 1, 0, {
        id: "mouth_closed",
        name: inner.name,
        group: "face",
        partIds: [inner.id],
        pixels: composite([inner]),
      });
    }
  }
  return { layers, issues };
}

/**
 * The engine closes an eye along the outline of `eye_*_sclera`; without one the lashes vanish on a
 * blink. A missing white is stood in for by the face's own pixels inside an ellipse around the iris,
 * which looks the same at rest. Returns the sides that needed it.
 */
function addEyeApertures(layers: EnginePackLayer[], used: Set<string>, width: number, height: number): string[] {
  const sides: string[] = [];
  for (const side of ["L", "R"]) {
    const face = layers.find((l) => l.id === "face_base");
    if (!face || used.has(`eye_${side}_sclera`)) continue;
    const shape =
      layers.find((l) => l.id === `eye_${side}_iris`) ?? layers.find((l) => l.id === `eye_${side}_lashes_upper`);
    if (!shape) continue;
    const box = alphaBounds({ data: shape.pixels(), width, height });
    if (!box) continue;
    const skin = face.pixels();
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = box.y; y < box.y + box.h; y++) {
      for (let x = box.x; x < box.x + box.w; x++) {
        const dx = (x + 0.5 - box.x) / box.w - 0.5,
          dy = (y + 0.5 - box.y) / box.h - 0.5;
        if (dx * dx + dy * dy > 0.25) continue;
        const i = (y * width + x) * 4;
        data.set(skin.subarray(i, i + 4), i);
      }
    }
    const id = `eye_${side}_sclera`;
    used.add(id);
    layers.splice(layers.indexOf(face) + 1, 0, {
      id,
      name: `눈 윤곽 대용 ${side}`,
      group: "face",
      partIds: [],
      helper: true,
      pixels: () => data,
    });
    sides.push(side);
  }
  return sides;
}

/**
 * A smile swaps the open eye for `eye_*_closed`; without that layer the eye vanishes. Where neither the
 * art nor a shape asset has one, the art's own upper lash is moved down to stand in. Returns those sides.
 */
function addLashSmileEyes(project: Project, layers: EnginePackLayer[], used: Set<string>): string[] {
  const { width, height, landmarks } = project;
  const sides: string[] = [];
  for (const side of ["L", "R"]) {
    const id = `eye_${side}_closed`;
    const find = (piece: string) => layers.find((l) => l.id === `eye_${side}_${piece}`);
    const lash = find("lashes_upper") ?? find("iris");
    const opening = find("sclera") ?? find("iris");
    if (used.has(id) || !lash || !opening) continue;
    const pixels = lashOnLid(lash.pixels(), opening.pixels(), width, height, landmarks.eyeL, landmarks.eyeR);
    if (!pixels) continue;
    let last = 0;
    layers.forEach((l, i) => l.id.startsWith(`eye_${side}_`) && (last = i));
    used.add(id);
    layers.splice(last + 1, 0, { id, name: `감은 눈 ${side}`, group: "face", partIds: [], pixels: () => pixels });
    sides.push(side);
  }
  return sides;
}

/** Which layer each layer is clipped to. */
export function clipTarget(id: string, ids: ReadonlySet<string>): string | undefined {
  const eye = /^eye_([LR])_(iris|highlight_main|highlight_sub|starry)/.exec(id);
  const want = eye ? `eye_${eye[1]}_sclera` : id === "mouth_tongue" || id === "mouth_teeth" ? "mouth_cavity" : "";
  if (want) return ids.has(want) ? want : undefined;
  return id === "face_detail" && ids.has("face_base") ? "face_base" : undefined;
}

/** A small margin so the mesh edge never samples the outermost drawn pixel. */
function padded(box: Bounds, width: number, height: number): Bounds {
  const x = Math.max(0, box.x - 2),
    y = Math.max(0, box.y - 2);
  return { x, y, w: Math.min(width, box.x + box.w + 2) - x, h: Math.min(height, box.y + box.h + 2) - y };
}

/** Where an arm hangs from: the middle of its topmost band (texture canvas pixels). */
function shoulderPoint(crop: Raster, box: Bounds): [number, number] | undefined {
  const band = Math.max(1, Math.round(crop.height * 0.12));
  let sum = 0,
    x = 0;
  for (let row = 0; row < band; row++)
    for (let col = 0; col < crop.width; col++) {
      const a = crop.data[(row * crop.width + col) * 4 + 3];
      sum += a;
      x += a * col;
    }
  return sum ? [box.x + x / sum, box.y + crop.height * 0.05] : undefined;
}

const json = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);

export async function buildEnginePack(
  project: Project,
  options: { packId?: string; maxCanvas?: number } = {},
): Promise<EnginePack> {
  if (options.packId !== undefined && !isValidPackId(options.packId))
    throw new Error("packId는 소문자·숫자·하이픈 40자 이하여야 합니다.");
  const packId = options.packId ?? makePackId(project.name);
  const issues = landmarkIssues(project);
  const failed = () => issues.some((i) => i.severity === "error");
  if (failed()) return { packId, files: [], issues };

  const { width, height } = project;
  // Textures are limited by `maxCanvas`; rig coordinates are a further scale of the texture canvas.
  const scale = Math.min(1, (options.maxCanvas ?? 2048) / Math.max(width, height));
  const textureWidth = Math.max(1, Math.round(width * scale));
  const textureHeight = Math.max(1, Math.round(height * scale));
  const { eyeL, eyeR, chin, crown } = project.landmarks;
  const gap = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y) * scale;

  const plan = planEngineLayers(project);
  issues.push(...plan.issues);

  const root = `public/characters/${packId}`;
  const files: EnginePackFile[] = [];
  const rendered: { layer: EnginePackLayer; bounds: Bounds; shoulder?: [number, number] }[] = [];
  const seen: { id: string; data: Uint8ClampedArray }[] = [];
  const rest: Uint8ClampedArray[] = [];
  let accent: string | undefined;
  for (const layer of plan.layers) {
    const raster = resizeRaster({ data: layer.pixels(), width, height }, textureWidth, textureHeight);
    const tight = alphaBounds(raster);
    if (!tight) continue;
    const bounds = padded(tight, textureWidth, textureHeight);
    const crop = cropRaster(raster, bounds);
    if (layer.id.startsWith("hair_bangs") || (!accent && layer.group === "hair")) accent = meanColor(crop);
    // The avatar shows the resting face: no closed eyes, no open mouth.
    if (!/^(eye_[LR]_closed|mouth_cavity|mouth_lip_open|mouth_tongue|mouth_teeth)/.test(layer.id))
      rest.push(raster.data);
    files.push({ path: `${root}/parts/${layer.id}.png`, bytes: encodePngRgba(crop.data, bounds.w, bounds.h) });
    if (/^(back_hair|hair_|headdress|face_base)/.test(layer.id)) seen.push({ id: layer.id, data: raster.data });
    rendered.push({ layer, bounds, shoulder: /^arm_[LR]$/.test(layer.id) ? shoulderPoint(crop, bounds) : undefined });
    // Let the webview stay responsive on large projects.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const choice = project.engineExport?.headTurn ?? "auto";
  const at = (p: { x: number; y: number }) => ({ x: p.x * scale, y: p.y * scale });
  const signs =
    choice === "large"
      ? undefined
      : turnSigns(seen, textureWidth, textureHeight, { eyeL: at(eyeL), eyeR: at(eyeR), chin: at(chin), crown: at(crown) });
  const reason = choice === "auto" && signs ? softTurnReason(signs) : undefined;
  const headTurn = choice === "soft" || reason ? "soft" : "large";
  if (reason) issues.push(softTurnIssue(reason));
  const k = rigScale(gap);
  const units = (v: number) => Math.round(v * k * 100) / 100;
  const specs: RigPartSpec[] = rendered.map(({ layer, bounds, shoulder }) => ({
    id: layer.id,
    name: layer.name,
    group: layer.group,
    bounds: { x: units(bounds.x), y: units(bounds.y), w: units(bounds.w), h: units(bounds.h) },
    ...(shoulder ? { pivot: [units(shoulder[0]), units(shoulder[1])] as Vec } : {}),
  }));

  const ids = new Set(specs.map((s) => s.id));
  issues.push(
    ...layerIssues({
      ids,
      hasNeckOrBody: plan.layers.some((l) => l.group === "body" && ids.has(l.id)),
      hasMouth: !plan.issues.some((i) => i.code === "mouth_in_face"),
    }),
  );
  if (failed()) return { packId, files: [], issues };
  const clippable = new Set(ids);
  for (const layer of plan.layers) if (layer.helper) clippable.delete(layer.id);
  for (const spec of specs) {
    const clipBy = clipTarget(spec.id, clippable);
    if (clipBy) spec.clipBy = clipBy;
  }

  const pivots = derivePivots(project, scale * k);
  const turn = chinHeight(project);
  if (turn === undefined) issues.push(faceTurnIssue());
  const rig = buildRig({
    packId,
    modelName: project.name,
    canvasWidth: Math.max(1, Math.round(textureWidth * k)),
    canvasHeight: Math.max(1, Math.round(textureHeight * k)),
    pivots,
    chinHeight: turn,
    turnStrength: turnStrength(choice, signs),
    parts: specs,
  });
  const avatar = avatarRaster(
    { data: compositeRasters(rest, textureWidth, textureHeight), width: textureWidth, height: textureHeight },
    { x: chin.x * scale, y: chin.y * scale },
    { x: crown.x * scale, y: crown.y * scale },
  );
  const pack = buildPackJson({
    packId,
    name: project.name,
    accent: accent ?? "#6BA5FF",
    scale: (gap * k) / RIG_EYE_DISTANCE,
  });
  return {
    packId,
    headTurn,
    files: [
      { path: `src/characters/${packId}/pack.json`, bytes: json(pack) },
      { path: `${root}/rig.json`, bytes: json(rig) },
      { path: `${root}/avatar.png`, bytes: encodePngRgba(avatar.data, avatar.width, avatar.height) },
      ...files,
    ],
    issues,
  };
}
