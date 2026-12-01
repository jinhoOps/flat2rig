import {
  buildHeadFrame,
  clamp,
  deform,
  NECK_SPAN_HH,
  toHeadLocal,
  type MeshQualityReport,
  type RigLandmarks,
  type ShapeDeformInput,
} from "../engine";
import type { RigPart } from "../native";
import { isExperimentalAutoProject } from "../workspace/layers";
import type {
  Landmarks,
  Mesh,
  Parameters,
  Part,
  Point,
  Project,
} from "../types";

/** Weights per vertex: `[head, neck, torso, swayFront, swaySide, swayBack]`. */
export const SKIN_CHANNELS = 6;
/** Stored weights from another solver are ignored. Raise this when `rig::skinning` results change. */
export const SKINNING_CACHE_VERSION = 1;

/** Eyes, brows, mouths and their substitutes keep their local formulas (Rust `is_local_facial_part`). */
export function isLocalFacialPart(id: string): boolean {
  return /^(eye|brow|mouth)/.test(id) || id.includes("_sub_");
}

export function hasSkinWeights(mesh: Mesh): mesh is Mesh & { skinWeights: Float32Array } {
  return mesh.skinWeights?.length === mesh.vertices.length * SKIN_CHANNELS;
}

/** Writes the six bases of a rest point as `[headX, headY, neckX, neckY, torsoX, ..., backX, backY]`. */
type BasisEvaluator = (x: number, y: number, out: Float64Array) => void;

/** Per-pose constants hoisted out of the vertex loop; mirrors Rust `core::SkinFrameContext`. */
export function skinBasisEvaluator(lm: Landmarks, params: Parameters): BasisEvaluator {
  const hf = buildHeadFrame(lm, 0, 0);
  const hh = hf.hh;
  const pivotX = hf.originX;
  const headPivotY = lm.chin.y;
  const bodyPivotY = lm.chin.y + hh * 1.15;
  const eyeMidV =
    (toHeadLocal(hf, lm.eyeL.x, lm.eyeL.y)[1] + toHeadLocal(hf, lm.eyeR.x, lm.eyeR.y)[1]) * 0.5;
  const angleZ = (params.angleZ * Math.PI) / 180;
  const headCos = Math.cos(angleZ);
  const headSin = Math.sin(angleZ);
  const hasBody =
    params.bodyAngleX !== 0 ||
    params.bodyAngleY !== 0 ||
    params.bodyAngleZ !== 0 ||
    params.breath !== 0;
  const bodyZ = (params.bodyAngleZ * 0.45 * Math.PI) / 180;
  const bodyCos = Math.cos(bodyZ);
  const bodySin = Math.sin(bodyZ);
  const bodyDx = params.bodyAngleX * hh * 0.0022;
  const bodyDy = params.bodyAngleY * hh * 0.0014 - params.breath * hh * 0.015;
  const sway = (value: number, amp: number) => clamp(value, -1.5, 1.5) * hh * 0.04 * amp;
  // Amplitude and root offset per channel: Rust `hair_sway_profile` of the first strand.
  const swayDx = [
    sway(params.hair, 1),
    sway(params.hair + params.hairSide, 1.22),
    sway(params.hair + params.hairBack, 0.85),
  ];
  const swayRootY = [lm.crown.y, lm.crown.y + hh * 0.15, lm.crown.y + hh * 0.1];

  const put = (
    x: number,
    y: number,
    scale: number,
    cos: number,
    sin: number,
    out: Float64Array,
    at: number,
  ) => {
    if (!hasBody) {
      out[at] = x;
      out[at + 1] = y;
      return;
    }
    const lift = clamp((bodyPivotY - y) / (hh * 1.35), 0, 1.35) * scale;
    const dx = x + bodyDx * lift - pivotX;
    const dy = y + bodyDy * lift - bodyPivotY;
    out[at] = pivotX + dx * cos - dy * sin;
    out[at + 1] = bodyPivotY + dx * sin + dy * cos;
  };
  const headPose = (x: number, y: number, out: Float64Array, at: number) => {
    const dx = x - pivotX;
    const dy = y - headPivotY;
    put(
      pivotX + dx * headCos - dy * headSin,
      headPivotY + dx * headSin + dy * headCos,
      1,
      bodyCos,
      bodySin,
      out,
      at,
    );
  };

  return (x, y, out) => {
    const rx = x - hf.originX;
    const ry = y - hf.originY;
    const u = rx * hf.exX + ry * hf.exY;
    const v = rx * hf.eyX + ry * hf.eyY;
    const du = params.angleX * hh * 0.0025 * (1 - Math.abs(v - eyeMidV) / (hh * 2));
    const dv = params.angleY * hh * 0.0018;
    const hx = hf.originX + hf.exX * (u + du) + hf.eyX * (v + dv);
    const hy = hf.originY + hf.exY * (u + du) + hf.eyY * (v + dv);
    headPose(hx, hy, out, 0);

    const neckW = clamp((hf.chinV + hh * NECK_SPAN_HH - v) / (hh * NECK_SPAN_HH), 0, 1);
    const neckZ = angleZ * neckW * 0.78;
    const nu = u + du * neckW;
    const nv = v + dv * neckW;
    const nx = hf.originX + hf.exX * nu + hf.eyX * nv - pivotX;
    const ny = hf.originY + hf.exY * nu + hf.eyY * nv - headPivotY;
    const nc = Math.cos(neckZ);
    const ns = Math.sin(neckZ);
    const follow = 0.45 + 0.55 * neckW;
    put(
      pivotX + nx * nc - ny * ns,
      headPivotY + nx * ns + ny * nc,
      follow,
      Math.cos(bodyZ * follow),
      Math.sin(bodyZ * follow),
      out,
      2,
    );

    put(x, y, 1, bodyCos, bodySin, out, 4);

    for (let c = 0; c < 3; c++) {
      const at = 6 + c * 2;
      if (swayDx[c] === 0) {
        out[at] = 0;
        out[at + 1] = 0;
        continue;
      }
      headPose(hx + swayDx[c] * clamp((hy - swayRootY[c]) / hh, 0, 1.8), hy, out, at);
      out[at] -= out[0];
      out[at + 1] -= out[1];
    }
  };
}

/** Poses every vertex of a mesh; mirrors Rust `core::deform_mesh_vertices_batch`. */
export function deformMeshVertices(
  mesh: Mesh,
  part: Pick<Part, "id" | "role">,
  lm: RigLandmarks,
  params: Parameters,
  shapeDeform?: ShapeDeformInput,
): Point[] {
  if (isLocalFacialPart(part.id) || !hasSkinWeights(mesh)) {
    return mesh.vertices.map((p) => deform(p, part, lm, params, shapeDeform));
  }
  const bases = skinBasisEvaluator(lm, params);
  const b = new Float64Array(SKIN_CHANNELS * 2);
  const w = mesh.skinWeights;
  return mesh.vertices.map((p, i) => {
    bases(p.x, p.y, b);
    let x = 0;
    let y = 0;
    for (let c = 0; c < SKIN_CHANNELS; c++) {
      const k = w[i * SKIN_CHANNELS + c];
      if (k === 0) continue;
      x += k * b[c * 2];
      y += k * b[c * 2 + 1];
    }
    return { x, y };
  });
}

/** Bottom-to-top order: the seam solver reads which part covers which. */
export function inCompositeOrder(parts: readonly Part[]): Part[] {
  return parts
    .map((part, i) => ({ part, i }))
    .sort((a, b) => (a.part.compositeOrder ?? a.i) - (b.part.compositeOrder ?? b.i))
    .map(({ part }) => part);
}

/** A solved rig together with the inputs it was solved from. */
export interface SkinningCache {
  width: number;
  height: number;
  landmarks: Landmarks;
  parts: {
    id: string;
    mask: Uint8Array;
    fillMask?: Uint8Array;
    mesh: Mesh;
    quality?: MeshQualityReport;
  }[];
}

type RigInputs = Pick<
  Project,
  "parts" | "width" | "height" | "landmarks" | "layerSource" | "provider"
>;

/** Single-image separation sizes its hidden areas for `deform`, so it stays on `deform`. */
export function usesAutoGlue(project: Pick<Project, "layerSource" | "provider">): boolean {
  return !isExperimentalAutoProject(project);
}

const LANDMARK_KEYS = ["eyeL", "eyeR", "mouth", "chin", "crown"] as const;

export function skinningCacheFrom(
  project: RigInputs,
  rig: readonly RigPart[],
): SkinningCache | undefined {
  const byId = new Map(rig.map((r) => [r.id, r]));
  const parts: SkinningCache["parts"] = [];
  for (const { id, mask, fillMask } of inCompositeOrder(project.parts)) {
    const r = byId.get(id);
    if (!r) return undefined;
    parts.push({ id, mask, fillMask, mesh: r.mesh, quality: r.quality });
  }
  // The browser fallback has no solver; its meshes are cheap to rebuild and must not be stored.
  if (!parts.some((p) => hasSkinWeights(p.mesh))) return undefined;
  return { width: project.width, height: project.height, landmarks: project.landmarks, parts };
}

/** True while every solver input (order, masks, landmarks, size) is the one the cache was made from. */
export function skinningCacheMatches(
  cache: SkinningCache | undefined,
  project: RigInputs,
): cache is SkinningCache {
  if (
    !cache ||
    !usesAutoGlue(project) ||
    cache.width !== project.width ||
    cache.height !== project.height
  )
    return false;
  if (
    cache.landmarks !== project.landmarks &&
    LANDMARK_KEYS.some(
      (k) =>
        cache.landmarks[k].x !== project.landmarks[k].x ||
        cache.landmarks[k].y !== project.landmarks[k].y,
    )
  )
    return false;
  const parts = inCompositeOrder(project.parts);
  return (
    parts.length === cache.parts.length &&
    parts.every((p, i) => {
      const c = cache.parts[i];
      return p.id === c.id && p.mask === c.mask && p.fillMask === c.fillMask;
    })
  );
}

/** 64-bit staleness fingerprint of the solver inputs (not a security hash). */
export function skinningInputHash(project: RigInputs): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b1;
  const word = (v: number) => {
    a = Math.imul(a ^ v, 0x01000193);
    b = Math.imul(b ^ (b >>> 15) ^ v, 0x85ebca6b);
  };
  const text = (s: string) => {
    for (let i = 0; i < s.length; i++) word(s.charCodeAt(i));
    word(0x10000);
  };
  const bytes = (m: Uint8Array | undefined) => {
    if (!m) {
      word(0x20000);
      return;
    }
    word(m.length);
    const n = m.length & ~3;
    for (let i = 0; i < n; i += 4)
      word(m[i] | (m[i + 1] << 8) | (m[i + 2] << 16) | (m[i + 3] << 24));
    for (let i = n; i < m.length; i++) word(m[i]);
  };
  text(`${SKINNING_CACHE_VERSION}/${project.width}x${project.height}`);
  for (const k of LANDMARK_KEYS) text(`${project.landmarks[k].x},${project.landmarks[k].y}`);
  for (const p of inCompositeOrder(project.parts)) {
    text(p.id);
    bytes(p.mask);
    bytes(p.fillMask);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/** `rig.json` side of the cache; geometry and weights live in `skins/<partId>.f32` / `.u32`. */
export interface SkinningCacheRecord {
  version: number;
  inputHash: string;
  parts: { id: string; vertices: number; skinned: boolean; quality?: MeshQualityReport }[];
}

export function encodeSkinningCache(
  cache: SkinningCache,
  project: RigInputs,
): { record: SkinningCacheRecord; files: Record<string, Uint8Array> } {
  const files: Record<string, Uint8Array> = {};
  const parts = cache.parts.map(({ id, mesh, quality }) => {
    const weights = hasSkinWeights(mesh) ? mesh.skinWeights : undefined;
    const n = mesh.vertices.length;
    const f32 = new DataView(new ArrayBuffer((n * 2 + (weights?.length ?? 0)) * 4));
    mesh.vertices.forEach((p, i) => {
      f32.setFloat32(i * 8, p.x, true);
      f32.setFloat32(i * 8 + 4, p.y, true);
    });
    weights?.forEach((w, k) => f32.setFloat32(n * 8 + k * 4, w, true));
    const u32 = new DataView(new ArrayBuffer(mesh.triangles.length * 4));
    mesh.triangles.forEach((v, k) => u32.setUint32(k * 4, v, true));
    files[`skins/${id}.f32`] = new Uint8Array(f32.buffer);
    files[`skins/${id}.u32`] = new Uint8Array(u32.buffer);
    return { id, vertices: n, skinned: Boolean(weights), ...(quality ? { quality } : {}) };
  });
  return {
    record: { version: SKINNING_CACHE_VERSION, inputHash: skinningInputHash(project), parts },
    files,
  };
}

/** Decodes a stored cache. Anything stale, foreign or damaged yields `undefined` (the app re-solves). */
export function decodeSkinningCache(
  raw: unknown,
  files: Record<string, Uint8Array>,
  project: RigInputs,
): SkinningCache | undefined {
  const record = raw as Partial<SkinningCacheRecord> | null | undefined;
  const parts = inCompositeOrder(project.parts);
  if (
    !record ||
    !usesAutoGlue(project) ||
    record.version !== SKINNING_CACHE_VERSION ||
    !Array.isArray(record.parts) ||
    record.parts.length !== parts.length ||
    record.inputHash !== skinningInputHash(project)
  )
    return undefined;
  const out: SkinningCache["parts"] = [];
  for (let i = 0; i < parts.length; i++) {
    const { id, mask, fillMask } = parts[i];
    const meta = record.parts[i];
    const f32 = files[`skins/${id}.f32`];
    const u32 = files[`skins/${id}.u32`];
    if (!meta || meta.id !== id || !f32 || !u32) return undefined;
    const n = meta.vertices;
    const stride = meta.skinned ? 2 + SKIN_CHANNELS : 2;
    if (
      !Number.isInteger(n) ||
      n < 0 ||
      f32.byteLength !== n * stride * 4 ||
      u32.byteLength % 12 !== 0
    )
      return undefined;
    const fv = new DataView(f32.buffer, f32.byteOffset, f32.byteLength);
    const tv = new DataView(u32.buffer, u32.byteOffset, u32.byteLength);
    const vertices: Point[] = [];
    for (let v = 0; v < n; v++) {
      const p = { x: fv.getFloat32(v * 8, true), y: fv.getFloat32(v * 8 + 4, true) };
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return undefined;
      vertices.push(p);
    }
    const triangles: number[] = [];
    for (let t = 0; t < u32.byteLength; t += 4) {
      const v = tv.getUint32(t, true);
      if (v >= n) return undefined;
      triangles.push(v);
    }
    const mesh: Mesh = {
      vertices,
      triangles,
      uv: vertices.map((p) => ({ x: p.x / project.width, y: p.y / project.height })),
    };
    if (meta.skinned) {
      const w = new Float32Array(n * SKIN_CHANNELS);
      for (let k = 0; k < w.length; k++) {
        w[k] = fv.getFloat32(n * 8 + k * 4, true);
        if (!(w[k] >= 0 && w[k] <= 1.0001)) return undefined;
      }
      for (let at = 0; at < w.length; at += SKIN_CHANNELS)
        if (Math.abs(w[at] + w[at + 1] + w[at + 2] - 1) > 1e-3) return undefined;
      mesh.skinWeights = w;
    }
    out.push({
      id,
      mask,
      fillMask,
      mesh,
      ...(Array.isArray(meta.quality?.warnings) ? { quality: meta.quality } : {}),
    });
  }
  return { width: project.width, height: project.height, landmarks: project.landmarks, parts: out };
}
