/** Puts replaced parts (`boxes.ts`, in canvas units) into an app project, and shows the face with them. */
import { resizeRaster } from "../engine-pack/textures";
import type { Project } from "../types";
import type { BoxKind, Character, PartNames, Replacement } from "./boxes";
import { alphaMask, createRaster, drawOver, maskBounds, place, type Raster, type Rect } from "./raster";

export const PROJECT_NAMES: PartNames = {
  closed: (side) => `eye${side}_closed`,
  white: (side) => `eye${side}_white`,
  lashes: (side) => `eye${side}_upper`,
  iris: (side) => `eye${side}_iris`,
  lower: (side) => `eye${side}_lower`,
  brow: (side) => `brow${side}`,
  stale: (side) => ["highlight", "starry", "crease", "all"].map((kind) => `eye${side}_${kind}`),
  mouth: { closed: "mouth_closed", round: "mouth_pout", inner: "mouth_inner", teeth: "mouth_teeth", tongue: "mouth_tongue", lip: "mouth_lip_open" },
};

/** A project's parts and state drawings as full-canvas pictures, bottom → top. */
export interface Drawn {
  id: string;
  image: Raster;
  state?: boolean;
}

export function characterOf(project: Project, drawn: readonly Drawn[]): Character {
  const { eyeL, eyeR, mouth } = project.landmarks;
  const parts = new Map<string, { bounds: Rect }>();
  let glasses: Character["glasses"];
  for (const { id, image } of drawn) {
    const bounds = maskBounds(alphaMask(image, 8));
    if (!bounds) continue;
    parts.set(id, { bounds });
    if (id === "acc_glasses") {
      const own = createRaster(bounds.w, bounds.h);
      for (let y = 0; y < bounds.h; y++) {
        const from = ((bounds.y + y) * image.width + bounds.x) * 4;
        own.data.set(image.data.subarray(from, from + bounds.w * 4), y * bounds.w * 4);
      }
      glasses = { image: own, bounds };
    }
  }
  // A new mouth hangs from the lip line: the shut mouth, any other mouth at rest, or the mouth point.
  if (!parts.has(PROJECT_NAMES.mouth.closed)) {
    const rest = ["mouth_all", "mouth_upper", "mouth_lower"].map((id) => parts.get(id)).find(Boolean);
    parts.set(PROJECT_NAMES.mouth.closed, rest ?? { bounds: { x: mouth.x, y: mouth.y, w: 0, h: 0 } });
  }
  return { eyeL, eyeR, parts, glasses };
}

export interface Edit {
  /** New full-canvas pictures by part id. */
  images: Map<string, Raster>;
  /** Parts and state drawings the new picture has no counterpart for. */
  removed: string[];
  /** Closed-eye ids that now hold a smile drawing. */
  smile: Set<string>;
}

export function editFrom(replacement: Replacement, kinds: readonly BoxKind[], width: number, height: number): Edit {
  const images = new Map<string, Raster>();
  for (const [id, { image, bounds }] of replacement.parts) {
    const w = Math.max(1, Math.round(bounds.w)),
      h = Math.max(1, Math.round(bounds.h));
    const sized = w < image.width ? resizeRaster(image, w, h) : image;
    images.set(id, place(sized, { scale: w / sized.width, dx: Math.round(bounds.x), dy: Math.round(bounds.y) }, width, height));
  }
  // The smile and the closed eye share one place; what was boxed last as either wins.
  const eyes = kinds.filter((k) => k === "eyes_smile" || k === "eyes_closed").pop();
  const smile = new Set(eyes === "eyes_smile" ? [...images.keys()].filter((id) => /^eye[LR]_closed$/.test(id)) : []);
  return { images, removed: replacement.removed, smile };
}

/** Where a drawing the project does not have yet goes: right above this part. */
function anchor(id: string, ids: readonly string[]): string | null {
  const side = /^eye([LR])_closed$/.exec(id)?.[1];
  const wanted = side ? [`eye${side}_upper`, `eye${side}_iris`, `eye${side}_white`] : ["mouth_closed", "mouth_all", "mouth_upper"];
  return [...wanted, "face", "face_base"].find((w) => ids.includes(w)) ?? ids[ids.length - 1] ?? null;
}

const IS_STATE = /^(eye[LR]_closed|mouth_(inner|teeth|tongue|lip_open|pout))$/;

export function editedProject(project: Project, edit: Edit, encode: (image: Raster) => string): Project {
  const parts = project.parts.filter((p) => !edit.removed.includes(p.id));
  let states = (project.stateLayers ?? []).filter((s) => !edit.removed.includes(s.id));
  const ids = parts.map((p) => p.id);
  for (const [id, image] of edit.images) {
    const texture = encode(image);
    const at = parts.findIndex((p) => p.id === id);
    if (at >= 0 || !IS_STATE.test(id)) {
      const mask = new Uint8Array(image.width * image.height);
      for (let i = 0; i < mask.length; i++) mask[i] = image.data[i * 4 + 3];
      const own = { mask, texture, provenance: "layer" as const, fillKind: "external" as const };
      if (at >= 0) parts[at] = { ...parts[at], ...own, fillMask: undefined };
      else {
        // A lower lash lies over its eye; anything else new goes on top.
        const side = /^eye([LR])_lower$/.exec(id)?.[1];
        const under = side ? parts.findIndex((p) => p.id === `eye${side}_iris` || p.id === `eye${side}_white`) : -1;
        const top = Math.max(0, ...parts.map((p, i) => p.compositeOrder ?? i));
        parts.push({
          id,
          name: id,
          group: "auto",
          color: "#888888",
          visible: true,
          status: "draft",
          confidence: 1,
          compositeOrder: under >= 0 ? (parts[under].compositeOrder ?? under) + 0.5 : top + 1,
          ...own,
        });
      }
      continue;
    }
    const smile = edit.smile.has(id) ? { smile: true } : {};
    const old = states.findIndex((s) => s.id === id);
    if (old >= 0) states[old] = { id, after: states[old].after, texture, ...smile };
    else states = [...states, { id, after: anchor(id, ids), texture, ...smile }];
  }
  return { ...project, parts, stateLayers: states };
}

/** The drawings in the order they lie, states right above the part they belong to. */
export function stacked(project: Project, image: (id: string, state: boolean) => Raster | undefined): Drawn[] {
  const order = project.parts
    .map((p, i) => ({ p, at: p.compositeOrder ?? i }))
    .sort((a, b) => a.at - b.at)
    .flatMap(({ p }): Drawn[] => {
      const own = p.visible && image(p.id, false);
      return own ? [{ id: p.id, image: own }] : [];
    });
  for (const state of project.stateLayers ?? []) {
    const own = image(state.id, true);
    if (!own) continue;
    let at = order.findIndex((d) => d.id === state.after) + 1;
    while (order[at]?.state) at++;
    order.splice(state.after === null ? 0 : at, 0, { id: state.id, image: own, state: true });
  }
  return order;
}

export type View = "rest" | "eyes" | "talk" | "round";

/** What a view shows of a stack: a flat picture, not the engine's motion. */
export function viewOf(drawn: readonly Drawn[], view: View, width: number, height: number): Raster {
  const has = (re: RegExp) => drawn.some((d) => re.test(d.id));
  const shut = view === "eyes" && has(/^eye[LR]_closed$/);
  const open = (view === "talk" && has(/^mouth_(inner|lip_open)$/)) || (view === "round" && has(/^mouth_pout$/));
  const out = createRaster(width, height);
  for (const { id, image, state } of drawn) {
    if (shut && /^eye[LR]_(white|iris|lower|upper|highlight|starry|crease|all)/.test(id)) continue;
    if (open && /^mouth_(closed|all|upper|lower)$/.test(id)) continue;
    if (state) {
      const wanted =
        (shut && /_closed$/.test(id)) ||
        (open && view === "talk" && /^mouth_(inner|teeth|tongue|lip_open)$/.test(id)) ||
        (open && view === "round" && id === "mouth_pout");
      if (!wanted) continue;
    }
    drawOver(out, image);
  }
  return out;
}

/** The part of the canvas a preview shows: brows to chin. */
export function faceBox(project: Project): Rect {
  const { eyeL, eyeR, chin } = project.landmarks;
  const g = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y);
  const x = Math.max(0, Math.round((eyeL.x + eyeR.x) / 2 - g * 1.2)),
    y = Math.max(0, Math.round((eyeL.y + eyeR.y) / 2 - g * 0.9));
  return { x, y, w: Math.min(project.width - x, Math.round(g * 2.4)), h: Math.min(project.height - y, Math.round(chin.y + g * 0.3) - y) };
}
