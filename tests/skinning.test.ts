import { beforeAll, describe, expect, it } from "vitest";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { initializeCanvas } from "ag-psd";
import { deform, deformUncoupled } from "../src/engine";
import { loadProject, saveProject } from "../src/io";
import { pngDataUrl } from "../src/layerProject";
import { resolveClippingTargets } from "../src/rig/render";
import {
  deformMeshVertices,
  skinBasisEvaluator,
  skinningCacheFrom,
  skinningCacheMatches,
  usesAutoGlue,
  type SkinningCache,
} from "../src/rig/skinning";
import {
  createDefaultProjectRigState,
  REST,
  type Landmarks,
  type Mesh,
  type Parameters,
  type Part,
  type Project,
} from "../src/types";
import parity from "./fixtures/skinning-parity.json";

beforeAll(() => {
  initializeCanvas(
    (w, h) => createCanvas(w, h) as unknown as HTMLCanvasElement,
    (w, h) => new ImageData(w, h) as unknown as globalThis.ImageData,
  );
});

const lm = parity.landmarks as Landmarks;

function oneVertex(point: number[], skinWeights: number[]): Mesh {
  const p = { x: point[0], y: point[1] };
  return { vertices: [p], triangles: [], uv: [p], skinWeights: new Float32Array(skinWeights) };
}

describe("v0.3 Auto-Glue skinning", () => {
  it("matches Rust core::deform_mesh_vertex on the shared fixture", () => {
    expect(parity.cases).toHaveLength(12);
    for (const c of parity.cases) {
      const params: Parameters = { ...REST, ...c.params };
      for (const v of parity.vertices) {
        const [got] = deformMeshVertices(
          oneVertex(v.point, v.skinWeights),
          { id: v.partId },
          lm,
          params,
        );
        const want = c.outputs.find((o) => o.label === v.label)!.out;
        expect(Math.hypot(got.x - want[0], got.y - want[1])).toBeLessThan(1e-5);
      }
    }
  });

  it("keeps the hoisted bases equal to deformUncoupled", () => {
    const params: Parameters = {
      ...REST,
      angleX: 30,
      angleY: -30,
      angleZ: 30,
      bodyAngleX: -10,
      bodyAngleY: 10,
      bodyAngleZ: -10,
      breath: 1,
      hair: 1,
      hairSide: -0.5,
      hairBack: 1,
    };
    const out = new Float64Array(12);
    const evaluate = skinBasisEvaluator(lm, params);
    for (const [x, y] of [
      [512, 130],
      [300, 400],
      [700, 620],
      [520, 660],
      [80, 1000],
    ]) {
      evaluate(x, y, out);
      const field = (id: string) => deformUncoupled({ x, y }, { id }, lm, params);
      const head = field("face");
      const want = [head, field("neck"), field("clothes")];
      for (const id of ["hair_front", "hair_side_L", "hair_back"]) {
        const p = field(id);
        want.push({ x: p.x - head.x, y: p.y - head.y });
      }
      want.forEach((p, i) => {
        expect(out[i * 2]).toBeCloseTo(p.x, 8);
        expect(out[i * 2 + 1]).toBeCloseTo(p.y, 8);
      });
    }
  });

  it("falls back to deform without weights, with a wrong length, and on facial parts", () => {
    const params: Parameters = { ...REST, angleZ: 30, hairBack: 1 };
    const base = oneVertex([720, 840], []);
    for (const mesh of [
      { ...base, skinWeights: undefined },
      { ...base, skinWeights: new Float32Array(5) },
    ]) {
      expect(deformMeshVertices(mesh, { id: "hair_back" }, lm, params)).toEqual([
        deform({ x: 720, y: 840 }, { id: "hair_back" }, lm, params),
      ]);
    }
    expect(
      deformMeshVertices(oneVertex([624, 352], [0, 0, 1, 0, 0, 0]), { id: "eyeL_iris" }, lm, params),
    ).toEqual([deform({ x: 624, y: 352 }, { id: "eyeL_iris" }, lm, params)]);
  });

  it("leaves face_overlay bands unclipped: they move with the face and their rest pixels must stay", () => {
    const fillMask = new Uint8Array([255]);
    const targets = resolveClippingTargets([
      { id: "face", fillMask },
      { id: "face_overlay", fillMask },
      { id: "face_overlay_2", fillMask },
    ]);
    expect(targets).toEqual({});
  });
});

const W = 16;

function project(): Project {
  const part = (id: string, order: number, x0: number, x1: number): Part => {
    const mask = new Uint8Array(W * W);
    const rgba = new Uint8ClampedArray(W * W * 4);
    for (let i = 0; i < mask.length; i++) {
      if (i % W < x0 || i % W >= x1) continue;
      mask[i] = 255;
      rgba.set([200, 180, 160, 255], i * 4);
    }
    return {
      id,
      name: id,
      group: "Head",
      color: "#f2c6b4",
      visible: true,
      status: "draft",
      mask,
      texture: pngDataUrl(rgba, W, W),
      compositeOrder: order,
    } as Part;
  };
  const image = pngDataUrl(new Uint8ClampedArray(W * W * 4).fill(255), W, W);
  return {
    schemaVersion: 4,
    name: "skin",
    width: W,
    height: W,
    originalWidth: W,
    originalHeight: W,
    source: image,
    original: image,
    landmarks: {
      eyeL: { x: 10, y: 6 },
      eyeR: { x: 6, y: 6 },
      mouth: { x: 8, y: 10 },
      chin: { x: 8, y: 13 },
      crown: { x: 8, y: 2 },
    },
    // Array order is deliberately not the composite order.
    parts: [part("face", 1, 4, 12), part("hair_back", 0, 0, 16)],
    revision: 0,
    provider: "psd-layer-input",
    ...createDefaultProjectRigState(),
    createdAt: "2026-12-01T00:00:00.000Z",
  } as Project;
}

function solved(p: Project): SkinningCache {
  const mesh = (weights?: number[]): Mesh => {
    const vertices = [
      { x: 1.25, y: 2 },
      { x: 9, y: 2.5 },
      { x: 4, y: 12 },
    ];
    return {
      vertices,
      triangles: [0, 1, 2],
      uv: vertices.map((v) => ({ x: v.x / W, y: v.y / W })),
      ...(weights
        ? { skinWeights: new Float32Array(vertices.flatMap(() => weights)) }
        : {}),
    };
  };
  return skinningCacheFrom(p, [
    { id: "face", mesh: mesh(), samples: [] },
    { id: "hair_back", mesh: mesh([0.25, 0, 0.75, 0, 0, 0.5]), samples: [] },
  ])!;
}

describe("v4 skinning cache", () => {
  it("stores and restores meshes and weights without leaking into rig.json or the schema", async () => {
    const p = project();
    const cache = solved(p);
    const bytes = await saveProject(p, { skinning: cache });
    const files = unzipSync(bytes);
    expect(files["skins/hair_back.f32"].byteLength).toBe(3 * 8 * 4);
    const rig = JSON.parse(strFromU8(files["rig.json"]));
    expect(rig.schemaVersion).toBe(4);
    expect(rig.skinningCache.parts.map((x: { id: string }) => x.id)).toEqual(["hair_back", "face"]);

    const loaded = loadProject(bytes);
    expect(skinningCacheMatches(loaded.skinningCache, loaded)).toBe(true);
    const [hair, face] = loaded.skinningCache!.parts;
    expect(hair.mesh).toEqual(cache.parts[0].mesh);
    expect(face.mesh).toEqual(cache.parts[1].mesh);

    // A reopened project keeps its cache on the next save.
    expect(unzipSync(await saveProject(loaded))["skins/hair_back.f32"]).toEqual(
      files["skins/hair_back.f32"],
    );
    expect(unzipSync(await saveProject(p, { version: 3, skinning: cache }))["skins/face.f32"]).toBe(
      undefined,
    );
  });

  it("is not stored from the browser fallback, which has no weights", () => {
    const p = project();
    const cache = solved(p);
    expect(
      skinningCacheFrom(
        p,
        cache.parts.map((x) => ({
          id: x.id,
          mesh: { ...x.mesh, skinWeights: undefined },
          samples: [],
        })),
      ),
    ).toBe(undefined);
  });

  it("goes stale when a mask, the order or a landmark changes, but not on visibility", async () => {
    const p = project();
    const cache = solved(p);
    const face = p.parts[0];
    const hair = p.parts[1];
    expect(skinningCacheMatches(cache, { ...p, parts: [{ ...face, visible: false }, hair] })).toBe(true);
    const stale: Project[] = [
      { ...p, parts: [{ ...face, mask: face.mask.slice() }, hair] },
      { ...p, parts: [{ ...face, fillMask: new Uint8Array(W * W) }, hair] },
      { ...p, parts: [{ ...face, compositeOrder: 0 }, { ...hair, compositeOrder: 1 }] },
      { ...p, landmarks: { ...p.landmarks, chin: { x: 8, y: 12 } } },
    ];
    for (const s of stale) {
      expect(skinningCacheMatches(cache, s)).toBe(false);
      const files = unzipSync(await saveProject(s, { skinning: cache }));
      expect(Object.keys(files).some((k) => k.startsWith("skins/"))).toBe(false);
    }
  });

  it("is off for single-image projects, including ones whose file already holds a cache", async () => {
    const p = project();
    const cache = solved(p);
    const single: Project = { ...p, provider: "mobilesam-vit-t+landmark-partition-v1" };
    expect(usesAutoGlue(p)).toBe(true);
    expect(usesAutoGlue(single)).toBe(false);
    expect(skinningCacheMatches(cache, single)).toBe(false);
    expect(
      Object.keys(unzipSync(await saveProject(single, { skinning: cache }))).some((k) =>
        k.startsWith("skins/"),
      ),
    ).toBe(false);
    const files = unzipSync(await saveProject(p, { skinning: cache }));
    const rig = JSON.parse(strFromU8(files["rig.json"]));
    files["rig.json"] = new TextEncoder().encode(
      JSON.stringify({ ...rig, provider: single.provider }),
    );
    expect(loadProject(zipSync(files)).skinningCache).toBe(undefined);
  });

  it("ignores missing, damaged, foreign or outdated caches and still opens the project", async () => {
    const p = project();
    const files = unzipSync(await saveProject(p, { skinning: solved(p) }));
    const rig = JSON.parse(strFromU8(files["rig.json"]));
    const reopen = (change: Record<string, Uint8Array | null>, record: unknown = rig.skinningCache) => {
      const next: Record<string, Uint8Array> = { ...files };
      for (const [k, v] of Object.entries(change)) {
        if (v) next[k] = v;
        else delete next[k];
      }
      next["rig.json"] = new TextEncoder().encode(JSON.stringify({ ...rig, skinningCache: record }));
      const loaded = loadProject(zipSync(next));
      expect(loaded.parts).toHaveLength(2);
      return loaded.skinningCache;
    };
    expect(reopen({})).toBeDefined();
    const f32 = files["skins/hair_back.f32"];
    const poke = (at: number, value: number) => {
      const copy = f32.slice();
      new DataView(copy.buffer).setFloat32(at * 4, value, true);
      return copy;
    };
    expect(reopen({ "skins/hair_back.f32": null })).toBe(undefined);
    expect(reopen({ "skins/hair_back.f32": f32.slice(0, -4) })).toBe(undefined);
    expect(reopen({ "skins/hair_back.f32": poke(0, NaN) })).toBe(undefined);
    expect(reopen({ "skins/hair_back.f32": poke(6, 0.9) })).toBe(undefined);
    expect(reopen({ "skins/face.u32": new Uint8Array(12).fill(9) })).toBe(undefined);
    expect(reopen({ "masks/face.bin": new Uint8Array(W * W).fill(1) })).toBe(undefined);
    expect(reopen({}, { ...rig.skinningCache, version: 999 })).toBe(undefined);
    expect(reopen({}, { ...rig.skinningCache, parts: [null, null] })).toBe(undefined);
    expect(reopen({}, "junk")).toBe(undefined);
    expect(reopen({}, null)).toBe(undefined);
  });
});
