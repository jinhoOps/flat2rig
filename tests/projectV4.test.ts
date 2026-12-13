import fs from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { unzipSync, zipSync } from "fflate";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { initializeCanvas, readPsd, writePsdUint8Array } from "ag-psd";
import {
  analyzeArtPsdReimport,
  applyArtPsdReimport,
  exportEditableArtPsd,
  loadProject,
  saveProject,
} from "../src/io";
import {
  buildPsdParts,
  encodePngRgba,
  layerSourceRecord,
  openPsdSession,
  partsFromLayerBuild,
  pngDataUrl,
} from "../src/layerProject";
import {
  extractLayerCanvasRgba,
  partRgbaFromTexture,
} from "../src/projectReimport";
import { effectiveMask } from "../src/engine";
import { createDefaultProjectRigState, type Part, type Project } from "../src/types";

beforeAll(() => {
  initializeCanvas(
    (w, h) => createCanvas(w, h) as unknown as HTMLCanvasElement,
    (w, h) => new ImageData(w, h) as unknown as globalThis.ImageData,
  );
});

function makeRgba(w: number, h: number, fn: (x: number, y: number) => [number, number, number, number]) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fn(x, y);
      const i = (y * w + x) * 4;
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = a;
    }
  }
  return out;
}

function makeTestProject(): Project {
  const w = 16;
  const h = 16;
  const faceRgba = makeRgba(w, h, (x, y) =>
    x >= 2 && x < 14 && y >= 2 && y < 14 ? [240, 200, 180, 255] : [0, 0, 0, 0],
  );
  const hairRgba = makeRgba(w, h, (x, y) =>
    x >= 4 && x < 12 && y >= 2 && y < 7 ? [60, 80, 140, 255] : [0, 0, 0, 0],
  );
  const faceMask = new Uint8Array(w * h);
  const faceFill = new Uint8Array(w * h);
  const hairMask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const ha = hairRgba[i * 4 + 3];
    const fa = faceRgba[i * 4 + 3];
    hairMask[i] = ha;
    if (fa > 0) {
      if (ha > 0) faceFill[i] = fa;
      else faceMask[i] = fa;
    }
  }
  const rigState = createDefaultProjectRigState("ld");
  const blankPng = pngDataUrl(new Uint8ClampedArray(w * h * 4), w, h);
  const parts: Part[] = [
    {
      id: "face",
      name: "얼굴",
      group: "얼굴",
      color: "#f59e0b",
      role: "face",
      visible: true,
      status: "approved",
      mask: faceMask,
      fillMask: faceFill,
      texture: pngDataUrl(faceRgba, w, h),
      provenance: "layer",
      fillKind: "external",
      compositeOrder: 0,
    },
    {
      id: "hair_front_1",
      name: "앞머리 1",
      group: "앞옆머리",
      color: "#3b82f6",
      role: "hair_front",
      visible: true,
      status: "draft",
      mask: hairMask,
      texture: pngDataUrl(hairRgba, w, h),
      provenance: "layer",
      fillKind: "none",
      compositeOrder: 1,
    },
  ];
  return {
    schemaVersion: 4,
    name: "v4-test",
    width: w,
    height: h,
    originalWidth: w,
    originalHeight: h,
    source: blankPng,
    original: blankPng,
    landmarks: {
      eyeL: { x: 10, y: 8 },
      eyeR: { x: 6, y: 8 },
      mouth: { x: 8, y: 11 },
      chin: { x: 8, y: 13 },
      crown: { x: 8, y: 2 },
    },
    landmarkProvenance: {
      eyeL: "manual",
      eyeR: "manual",
      mouth: "manual",
      chin: "manual",
      crown: "manual",
    },
    parts,
    revision: 1,
    provider: "psd-layer-input",
    ...rigState,
    createdAt: "2026-11-19T00:00:00.000Z",
  };
}

describe("Project schema v4 & PhotoCraft art.psd roundtrip", () => {
  it("saves v4 with art.psd + rig.json and round-trips bit-for-bit", async () => {
    const project = makeTestProject();
    const bytes = await saveProject(project);
    const entries = unzipSync(bytes);

    expect(entries["art.psd"]).toBeDefined();
    expect(entries["rig.json"]).toBeDefined();
    expect(entries["source.png"]).toBeDefined();
    expect(entries["original.png"]).toBeDefined();
    expect(entries["project.json"]).toBeUndefined();

    const rigJson = JSON.parse(new TextDecoder().decode(entries["rig.json"]));
    expect(rigJson.schemaVersion).toBe(4);
    expect(rigJson.parts[0].texture).toBeUndefined();
    expect(rigJson.artPsdMeta).toHaveLength(2);

    const loaded = loadProject(bytes);
    expect(loaded.schemaVersion).toBe(4);
    expect(loaded.parts).toHaveLength(2);
    expect(loaded.parts[0].mask).toEqual(project.parts[0].mask);
    expect(loaded.parts[0].fillMask).toEqual(project.parts[0].fillMask);
    expect(loaded.parts[1].id).toBe("hair_front_1");
    expect(loaded.landmarks).toEqual(project.landmarks);
    expect(loaded.rigProfile).toEqual(project.rigProfile);

    const origFace = partRgbaFromTexture(project.parts[0], 16, 16);
    const loadedFace = partRgbaFromTexture(loaded.parts[0], 16, 16);
    expect(loadedFace).toEqual(origFace);
  });

  it("round-trips T9/T15 metadata and shapeAssets in v4, handles offset layers, and rejects missing active layers", async () => {
    const project = makeTestProject();
    project.parts[0] = {
      ...project.parts[0],
      fillRegion: "flat_cel",
      fillSynth: "palette_levelset",
      fillLines: "extended",
    };
    const assetMask = new Uint8Array(16 * 16).fill(128);
    const assetFill = new Uint8Array(16 * 16).fill(64);
    const assetPng = encodePngRgba(makeRgba(16, 16, () => [10, 20, 30, 255]), 16, 16);
    project.shapeAssets = {
      asset_smile_l: {
        assetId: "asset_smile_l",
        region: "eye_L",
        recipeVersion: 1,
        hidesPartIds: ["eyeL_upper"],
        layers: [
          {
            partId: "eyeL_closed_arc",
            bounds: { left: 0, top: 0, width: 16, height: 16 },
            mask: assetMask,
            fillMask: assetFill,
            pngBytes: assetPng,
            hasMask: true,
            hasFillMask: true,
            hasTexturePng: true,
          },
        ],
      },
    };

    const bytes = await saveProject(project);
    const loaded = loadProject(bytes);
    expect(loaded.parts[0].fillRegion).toBe("flat_cel");
    expect(loaded.parts[0].fillSynth).toBe("palette_levelset");
    expect(loaded.parts[0].fillLines).toBe("extended");
    const restoredLayer = loaded.shapeAssets?.asset_smile_l?.layers[0];
    expect(restoredLayer?.mask).toEqual(assetMask);
    expect(restoredLayer?.fillMask).toEqual(assetFill);
    expect(restoredLayer?.pngBytes).toEqual(assetPng);

    // Offset & semi-transparent layer extraction
    const extracted = extractLayerCanvasRgba(
      {
        name: "patch",
        left: -2,
        top: 3,
        imageData: {
          width: 4,
          height: 2,
          data: makeRgba(4, 2, (x) => [10 * x + 20, 40, 60, 200]),
        },
      },
      16,
      16,
      0.5,
    );
    // Source (2, 0) lands at canvas (0, 3) with alpha = round(200 * 0.5) = 100
    const canvasIdx = (3 * 16 + 0) * 4;
    expect([extracted[canvasIdx], extracted[canvasIdx + 1], extracted[canvasIdx + 2], extracted[canvasIdx + 3]]).toEqual([40, 40, 60, 100]);
    // Outside patch remains transparent
    expect(extracted[0]).toBe(0);

    // Corrupt art.psd by removing 'face' layer while face mask has pixels
    const entries = unzipSync(bytes);
    const artPsd = readPsd(entries["art.psd"], {
      useImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true,
    });
    artPsd.children = artPsd.children!.filter((l) => l.name !== "face");
    entries["art.psd"] = writePsdUint8Array(artPsd, {
      trimImageData: false,
      noBackground: true,
      generateThumbnail: false,
    });
    expect(() => loadProject(zipSync(entries))).toThrow("art.psd에 파츠 'face' 레이어가 없습니다.");
  });

  it("preserves v3 save/load compatibility", async () => {
    const project = makeTestProject();
    const bytes = await saveProject(project, { version: 3 });
    const entries = unzipSync(bytes);
    expect(entries["project.json"]).toBeDefined();
    expect(entries["rig.json"]).toBeUndefined();

    const loaded = loadProject(bytes);
    expect(loaded.schemaVersion).toBe(3);
    expect(loaded.parts[0].mask).toEqual(project.parts[0].mask);
  });

  it("reimports hidden-only edit without visible-change warning and preserves landmarks", () => {
    const project = makeTestProject();
    const artBytes = exportEditableArtPsd(project);
    const psd = readPsd(artBytes, {
      useImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true,
    });

    // Edit face pixel at (6, 4) which is completely covered by hair_front_1
    const faceLayer = psd.children!.find((l) => l.name === "face")!;
    const lx = 6 - (faceLayer.left ?? 0);
    const ly = 4 - (faceLayer.top ?? 0);
    const idx = (ly * faceLayer.imageData!.width + lx) * 4;
    faceLayer.imageData!.data[idx] = 111;
    faceLayer.imageData!.data[idx + 1] = 222;

    const editedBytes = writePsdUint8Array(psd, {
      trimImageData: false,
      noBackground: true,
      generateThumbnail: false,
    });
    const { project: updated, report } = applyArtPsdReimport(project, editedBytes);

    expect(report.hasVisibleChanges).toBe(false);
    expect(report.parts.find((p) => p.id === "face")?.status).toBe("hiddenOnlyChanged");
    expect(report.parts.find((p) => p.id === "hair_front_1")?.status).toBe("unchanged");

    const updatedFace = updated.parts.find((p) => p.id === "face")!;
    expect(updatedFace.provenance).toBe("manual");
    expect(updatedFace.fillKind).toBe("manual");
    expect(updated.landmarks).toEqual(project.landmarks);
    expect(updated.landmarkProvenance).toEqual(project.landmarkProvenance);
    expect(updated.expressions).toEqual(project.expressions);
  });

  it("warns on visible-area edits and non-normal blend modes", () => {
    const project = makeTestProject();
    const artBytes = exportEditableArtPsd(project);
    const psd = readPsd(artBytes, {
      useImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true,
    });

    // Edit visible face pixel at (8, 10)
    const faceLayer = psd.children!.find((l) => l.name === "face")!;
    const lx = 8 - (faceLayer.left ?? 0);
    const ly = 10 - (faceLayer.top ?? 0);
    const idx = (ly * faceLayer.imageData!.width + lx) * 4;
    faceLayer.imageData!.data[idx] = 10;

    // Add a new hair_front_2 layer with multiply blend mode
    psd.children!.push({
      name: "hair_front_2",
      left: 0,
      top: 0,
      right: 16,
      bottom: 16,
      blendMode: "multiply",
      imageData: {
        width: 16,
        height: 16,
        data: makeRgba(16, 16, (x, y) => (x === 0 && y === 0 ? [50, 50, 50, 255] : [0, 0, 0, 0])),
      },
    });

    const editedBytes = writePsdUint8Array(psd, {
      trimImageData: false,
      noBackground: true,
      generateThumbnail: false,
    });
    const report = analyzeArtPsdReimport(project, editedBytes);
    expect(report.hasVisibleChanges).toBe(true);
    expect(report.hasBlendWarnings).toBe(true);
    const faceRep = report.parts.find((p) => p.id === "face")!;
    expect(faceRep.status).toBe("visibleChanged");
    expect(faceRep.changedVisiblePx).toBe(1);
    expect(report.parts.find((p) => p.id === "hair_front_2")?.status).toBe("added");
  });

  it("preserves fillMask == layerAlpha invariant on semi-transparent overlap", () => {
    const project = makeTestProject();
    const w = 16;
    const h = 16;
    const psdBytes = writePsdUint8Array(
      {
        width: w,
        height: h,
        children: [
          {
            name: "face",
            left: 0,
            top: 0,
            right: w,
            bottom: h,
            imageData: {
              width: w,
              height: h,
              data: makeRgba(w, h, () => [200, 150, 120, 255]),
            },
          },
          {
            name: "hair_front_1",
            left: 0,
            top: 0,
            right: w,
            bottom: h,
            imageData: {
              width: w,
              height: h,
              data: makeRgba(w, h, () => [40, 60, 100, 128]),
            },
          },
        ],
      },
      { trimImageData: false, noBackground: true, generateThumbnail: false },
    );

    const { project: updated } = applyArtPsdReimport(project, psdBytes);
    const face = updated.parts.find((p) => p.id === "face")!;
    expect(face.mask[0]).toBe(127);
    expect(face.fillMask![0]).toBe(255);
    expect(effectiveMask(face)[0]).toBe(255);
  });

  it("blocks unsupported blend modes in applyArtPsdReimport by default", () => {
    const project = makeTestProject();
    const artBytes = exportEditableArtPsd(project);
    const psd = readPsd(artBytes, {
      useImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true,
    });
    psd.children![0].blendMode = "overlay";
    const editedBytes = writePsdUint8Array(psd, {
      trimImageData: false,
      noBackground: true,
      generateThumbnail: false,
    });

    const report = analyzeArtPsdReimport(project, editedBytes);
    expect(report.hasUnsupportedBlendModes).toBe(true);
    expect(() => applyArtPsdReimport(project, editedBytes)).toThrow("지원하지 않는 블렌드 모드");
  });

  it("benchmarks Himikan PSD buildPsdParts + partsFromLayerBuild + v4 save/load", async () => {
    const himikanPath = "C:/Users/kjh/orca/flat2rig/ref/Himikan Live2D 입문강좌용 모델.psd";
    if (!fs.existsSync(himikanPath)) return;
    const bytes = new Uint8Array(fs.readFileSync(himikanPath));

    const t0 = performance.now();
    const session = await openPsdSession(bytes, "himikan.psd");
    const t1 = performance.now();
    const build = buildPsdParts(session);
    const t2 = performance.now();
    const parts = partsFromLayerBuild(build);
    const t3 = performance.now();
    const compositePng = pngDataUrl(build.composite, build.width, build.height);
    const project: Project = {
      ...makeTestProject(),
      width: build.width,
      height: build.height,
      originalWidth: build.width,
      originalHeight: build.height,
      source: compositePng,
      original: compositePng,
      parts,
      layerSource: layerSourceRecord(session, build),
    };
    const v4Bytes = await saveProject(project);
    const t4 = performance.now();
    const reloaded = loadProject(v4Bytes);
    const t5 = performance.now();

    console.log(
      `[Himikan Benchmark] openPsdSession=${(t1 - t0).toFixed(0)}ms, buildPsdParts=${(t2 - t1).toFixed(0)}ms, partsFromLayerBuild=${(t3 - t2).toFixed(0)}ms, saveV4=${(t4 - t3).toFixed(0)}ms, loadV4=${(t5 - t4).toFixed(0)}ms, parts=${parts.length}`,
    );
    expect(parts.length).toBeGreaterThan(10);
    expect(reloaded.schemaVersion).toBe(4);
    expect(reloaded.parts.length).toBe(project.parts.length);
  }, 120000);
});

describe("projects saved with the removed studio engine", () => {
  it("open with the extra fields dropped", async () => {
    const project = makeTestProject();
    const old = {
      ...project,
      rigProfile: {
        ...project.rigProfile,
        // Deliberately incomplete: a field nothing reads any more must not fail the load.
        studioPivots: { headPivot: [8, 12], bust: "?" },
      },
      playback: {
        ...project.playback,
        physicsEnabled: false,
        physicsIntensity: 99,
        physicsWind: -1,
        bangsShadow: true,
        bangsThrough: true,
      },
    } as unknown as Project;

    for (const version of [3, 4] as const) {
      const loaded = loadProject(await saveProject(old, { version }));
      expect(loaded.parts.map((p) => p.id)).toEqual(project.parts.map((p) => p.id));
      expect(loaded.rigProfile).not.toHaveProperty("studioPivots");
      for (const key of ["physicsEnabled", "physicsIntensity", "physicsWind", "bangsShadow", "bangsThrough"])
        expect(loaded.playback).not.toHaveProperty(key);
      expect(loaded.playback.autoBlink).toBe(project.playback.autoBlink);
    }
  });
});
