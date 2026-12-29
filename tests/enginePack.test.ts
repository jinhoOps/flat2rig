import { describe, expect, it } from "vitest";
import { defaultLandmarks } from "../src/engine";
import { buildEnginePack, clipTarget, exportableParts, makePackId, type EnginePack } from "../src/engine-pack";
import { engineTarget, uniqueId } from "../src/engine-pack/ids";
import { layerIssues, landmarkIssues } from "../src/engine-pack/issues";
import { buildRig, chinHeight, derivePivots, partPivot, RIG_EYE_DISTANCE, rigScale } from "../src/engine-pack/rig";
import { alphaBounds, decodeDataUrlPng, resizeRaster } from "../src/engine-pack/textures";
import { softStrength, turnStrength } from "../src/engine-pack/headTurn";
import { encodePngRgba, pngDataUrl } from "../src/layerProject";
import { decodePngRgba } from "../src/projectReimport";
import { mappingTargetOptions } from "../src/psdLayers";
import { createDefaultProjectRigState, inferPartRole, PARENT_PART_DEFS, PART_DEFS, type Part, type Project } from "../src/types";

const W = 100,
  H = 100;
type Rect = [number, number, number, number];
type Rgb = [number, number, number];

function mask(...rects: Rect[]) {
  const out = new Uint8Array(W * H);
  for (const [x0, y0, x1, y1] of rects)
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out[y * W + x] = 255;
  return out;
}

function part(id: string, rect: Rect, color: Rgb, extra: Partial<Part> = {}): Part {
  const m = mask(rect);
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < m.length; i++) if (m[i]) rgba.set([...color, 255], i * 4);
  return {
    id,
    name: id,
    group: "",
    color: "#000000",
    visible: true,
    status: "draft",
    mask: m,
    texture: pngDataUrl(rgba, W, H),
    fillKind: "external",
    ...extra,
  };
}

const face = () => part("face", [30, 20, 70, 60], [240, 200, 190]);
const eyes = (side: "L" | "R") => {
  const x = side === "L" ? 56 : 36;
  return [
    part(`eye${side}_white`, [x, 32, x + 8, 38], [255, 255, 255]),
    part(`eye${side}_iris`, [x + 2, 32, x + 6, 38], [40, 60, 200]),
    part(`eye${side}_upper`, [x, 30, x + 8, 32], [20, 10, 10]),
  ];
};
const full = () => [
  part("hair_back", [20, 10, 80, 80], [80, 40, 120]),
  part("body", [25, 70, 75, 100], [200, 160, 150]),
  part("neck", [45, 55, 55, 75], [235, 200, 190]),
  face(),
  ...eyes("R"),
  ...eyes("L"),
  part("mouth_inner", [46, 48, 54, 52], [120, 20, 30]),
  part("mouth_upper", [44, 48, 56, 50], [200, 100, 110]),
  part("hair_front", [28, 14, 72, 30], [10, 200, 40]),
];

function project(parts: Part[], extra: Partial<Project> = {}): Project {
  const source = pngDataUrl(new Uint8ClampedArray(W * H * 4), W, H);
  return {
    schemaVersion: 3,
    name: "테스트 캐릭터",
    width: W,
    height: H,
    originalWidth: W,
    originalHeight: H,
    source,
    original: source,
    landmarks: defaultLandmarks(W, H),
    parts,
    revision: 0,
    provider: "layers",
    ...createDefaultProjectRigState("ld"),
    createdAt: "2026-12-13T00:00:00.000Z",
    // These small drawings are about the full rig; "auto" has its own tests.
    engineExport: { headTurn: "large" },
    ...extra,
  };
}

const bytesOf = (pack: EnginePack, path: string) => pack.files.find((f) => f.path.endsWith(path))!.bytes;
const jsonOf = (pack: EnginePack, path: string) => JSON.parse(new TextDecoder().decode(bytesOf(pack, path)));
const codes = (pack: EnginePack) => pack.issues.map((i) => i.code);
const idsOf = (pack: EnginePack): string[] => jsonOf(pack, "rig.json").parts.map((p: { id: string }) => p.id);
const pixel = (pack: EnginePack, id: string, x: number, y: number) => {
  const spec = jsonOf(pack, "rig.json").parts.find((p: { id: string }) => p.id === id);
  const png = decodePngRgba(bytesOf(pack, `parts/${id}.png`));
  const i = ((y - spec.bounds.y) * png.width + (x - spec.bounds.x)) * 4;
  return Array.from(png.data.slice(i, i + 4));
};

describe("pack id", () => {
  it("slugs names, hashes lossy ones and stays within 40 characters", () => {
    expect(makePackId("My Character 2")).toBe("f2r-my-character-2");
    const korean = makePackId("수떼앙");
    expect(korean).toMatch(/^f2r-[0-9a-f]{6}$/);
    expect(makePackId("수떼앙")).toBe(korean);
    expect(makePackId("내 캐릭터 2")).not.toBe(makePackId("새 캐릭터 2"));
    expect(makePackId("x".repeat(80) + " 수")).toHaveLength(40);
    expect(makePackId("!!!")).toMatch(/^f2r-[0-9a-z-]+$/);
  });
});

describe("id mapping", () => {
  const head = { side: "L", onHead: true } as const;
  const id = (partId: string, place: Parameters<typeof engineTarget>[1] = head) => engineTarget(partId, place).id;

  it("names hanging things so that the engine swings them", () => {
    expect(["acc_earring_L", "acc_earring_R", "acc_earring_L_2", "acc_earwear", "strap", "strap_2", "strap_R"].map((p) => id(p))).toEqual([
      "hair_bangs_earring_L", "hair_bangs_earring_R", "hair_bangs_earring_L_2", "face_earwear", "strap_L", "strap_L_2", "strap_R",
    ]);
  });

  it("maps flat2rig ids to engine ids", () => {
    expect(
      Object.fromEntries(
        [
          "hair_back", "hair_back_2", "body", "neck", "face", "face_detail", "eyeR_white", "eyeR_iris", "eyeR_lower",
          "eyeR_upper", "eyeL_highlight_main", "browL", "mouth_inner", "mouth_lower", "mouth_upper", "mouth_all",
          "hair_front", "hair_front_overlay", "hair_side_L_2", "clothes", "clothes_back_2", "clothes_inner", "hands",
          "hands_R", "hat", "acc_glasses", "acc_hairpin", "other_objects", "acc_ribbon",
        ].map((p) => [p, id(p)]),
      ),
    ).toEqual({
      hair_back: "back_hair",
      hair_back_2: "hair_back_2",
      body: "body_inner",
      neck: "body_inner",
      face: "face_base",
      face_detail: "face_detail",
      eyeR_white: "eye_R_sclera",
      eyeR_iris: "eye_R_iris",
      eyeR_lower: "eye_R_lashes_lower",
      eyeR_upper: "eye_R_lashes_upper",
      eyeL_highlight_main: "eye_L_highlight_main",
      browL: "brow_L",
      mouth_inner: "mouth_cavity",
      mouth_lower: "mouth_closed",
      mouth_upper: "mouth_closed",
      mouth_all: "mouth_closed",
      hair_front: "hair_bangs",
      hair_front_overlay: "hair_bangs_overlay",
      hair_side_L_2: "hair_side_L_2",
      clothes: "jacket_torso",
      clothes_back_2: "jacket_torso_back_2",
      clothes_inner: "body_clothes_inner",
      hands: "hand_front",
      hands_R: "hand_R",
      hat: "headdress_hat",
      acc_glasses: "glasses",
      acc_hairpin: "headdress_hairpin",
      other_objects: "headdress_objects",
      acc_ribbon: "headdress_ribbon",
    });
    expect(id("acc_ribbon", { side: "L", onHead: false })).toBe("body_acc_ribbon");
    expect(id("hair_side", { side: "R", onHead: true })).toBe("hair_side_R");
  });

  it("recognises every id the app offers and never collides outside the deliberate merges", () => {
    const offered = [...new Set([...mappingTargetOptions(), ...PART_DEFS.map((d) => d[0]), ...PARENT_PART_DEFS.map((d) => d[0])])];
    const used = new Map<string, string[]>();
    for (const partId of offered) {
      const target = engineTarget(partId, head);
      expect(target.known, partId).toBe(true);
      if (!target.merge && !partId.endsWith("_all")) used.set(target.id, [...(used.get(target.id) ?? []), partId]);
    }
    expect([...used.values()].filter((v) => v.length > 1)).toEqual([]);
    const taken = new Set<string>();
    expect([uniqueId("a", taken), uniqueId("a", taken), uniqueId("a", taken)]).toEqual(["a", "a_2", "a_3"]);
  });

  it("marks unknown ids and follows the head or body by position", () => {
    expect(engineTarget("mystery", head)).toEqual({ id: "face_mystery", group: "head", known: false });
    expect(engineTarget("mystery", { side: "L", onHead: false })).toMatchObject({ id: "body_mystery", group: "body" });
  });
});

describe("rig scale and head turn", () => {
  const at = (eyeL: [number, number], eyeR: [number, number], chin: [number, number]) => ({
    landmarks: {
      ...defaultLandmarks(W, H),
      eyeL: { x: eyeL[0], y: eyeL[1] },
      eyeR: { x: eyeR[0], y: eyeR[1] },
      chin: { x: chin[0], y: chin[1] },
    },
    landmarkProvenance: { eyeL: "manual", eyeR: "manual", mouth: "manual", chin: "manual", crown: "manual" } as const,
  });

  it("shrinks large art to the engine's eye distance and never enlarges small art", () => {
    expect(rigScale(230)).toBe(0.5);
    expect(rigScale(RIG_EYE_DISTANCE)).toBe(1);
    expect(rigScale(40)).toBe(1);
  });

  it("measures the chin height of an upright face in eye distances", () => {
    expect(chinHeight(at([70, 30], [30, 30], [50, 62]))).toBe(0.8);
    expect(chinHeight(at([70, 30], [30, 30], [50, 40]))).toBe(0.5);
    expect(chinHeight(at([60, 30], [40, 30], [50, 66]))).toBe(1.5);
  });

  it("measures a tilted face along its own axis", () => {
    // The same face turned 30° about the middle of the eyes.
    const c = Math.cos(Math.PI / 6),
      s = Math.sin(Math.PI / 6);
    const turn = (x: number, y: number): [number, number] => [50 + x * c - y * s, 40 + x * s + y * c];
    expect(chinHeight(at(turn(20, 0), turn(-20, 0), turn(0, 32)))).toBe(0.8);
  });

  it("gives nothing for points that cannot be a face", () => {
    expect(chinHeight(at([70, 60], [30, 60], [50, 20]))).toBeUndefined(); // chin above the eyes
    expect(chinHeight(at([30, 30], [70, 30], [50, 62]))).toBeUndefined(); // eyes swapped
    expect(chinHeight(at([50, 30], [50, 30], [50, 62]))).toBeUndefined(); // one point for two eyes
    expect(chinHeight(at([54, 30], [46, 30], [50, 90]))).toBeUndefined(); // chin far below
    expect(chinHeight(at([70, 30], [30, 30], [68, 62]))).toBe(0.8); // a placed chin off the midline still counts
  });

  it("writes large art in rig units while the textures keep their size", async () => {
    const big = 400;
    const square = (id: string, x0: number, y0: number, x1: number, y1: number): Part => {
      const m = new Uint8Array(big * big);
      const rgba = new Uint8ClampedArray(big * big * 4);
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          m[y * big + x] = 255;
          rgba.set([200, 180, 170, 255], (y * big + x) * 4);
        }
      return { id, name: id, group: "", color: "#000000", visible: true, status: "draft", mask: m, texture: pngDataUrl(rgba, big, big), fillKind: "external" };
    };
    const p = project([square("face", 50, 50, 350, 350)], {
      width: big,
      height: big,
      source: pngDataUrl(new Uint8ClampedArray(big * big * 4), big, big),
      landmarks: at([315, 150], [85, 150], [200, 380]).landmarks,
    });
    const pack = await buildEnginePack(p, { packId: "f2r-big" });
    const rig = jsonOf(pack, "rig.json");
    expect([rig.canvasWidth, rig.canvasHeight]).toEqual([200, 200]);
    expect(rig.eyeLCenter[0] - rig.eyeRCenter[0]).toBe(RIG_EYE_DISTANCE);
    expect(rig.faceTurn).toEqual({ chinHeight: 1 });
    expect(rig.parts[0].bounds).toEqual({ x: 24, y: 24, w: 152, h: 152 });
    expect(decodePngRgba(bytesOf(pack, "parts/face_base.png")).width).toBe(304);
  });

  it("leaves faceTurn out and says so when the chin is above the eyes", async () => {
    const p = project(full());
    p.landmarks = { ...p.landmarks, chin: { x: 50, y: 5 } };
    p.landmarkProvenance = { eyeL: "manual", eyeR: "manual", mouth: "manual", chin: "manual", crown: "manual" };
    const pack = await buildEnginePack(p);
    expect(jsonOf(pack, "rig.json").faceTurn).toBeUndefined();
    expect(codes(pack)).toContain("no_face_turn");
  });
});

describe("engine part ids as PSD layer names", () => {
  it("round-trips the recipe's names to the same engine ids", () => {
    const place = { side: "L", onHead: true } as const;
    for (const [part, engine] of [
      ["hair_back", "back_hair"], ["hair_back_low", "back_hair_low"], ["neck", "body_inner"], ["clothes", "jacket_torso"],
      ["arm_L", "arm_L"], ["arm_R", "arm_R"], ["clothes_collar_front", "collar_front"], ["ear_L", "ear_L"],
      ["face", "face_base"], ["nose", "nose"], ["hat_back", "headdress_back"], ["acc_glasses", "glasses"],
      ["eyeL_crease", "eye_L_crease"], ["eyeL_highlight_main", "eye_L_highlight_main"], ["mouth_lip_open", "mouth_lip_open"],
      ["mouth_pout", "mouth_pout"], ["mouth_all", "mouth_closed"],
    ])
      expect(engineTarget(part, place).id, part).toBe(engine);
    expect(inferPartRole("arm_L")).toBe("hands");
  });
});

describe("rig and textures", () => {
  it("derives pivots from landmarks and scales them", () => {
    const p = project([]);
    const pivots = derivePivots(p, 0.5);
    // Eyes at y 31, chin at 48: the pivots sit a quarter of that height either side of the chin.
    expect(pivots.headPivot).toEqual([25, 21.88]);
    expect(pivots.neckPivot).toEqual([25, 26.13]);
    expect(pivots.eyeLCenter[0]).toBeGreaterThan(pivots.eyeRCenter[0]);
  });

  it("moves a detected mouth and chin that sit on a cheek back to the midline", () => {
    const p = project([]);
    p.landmarks = {
      ...p.landmarks,
      eyeL: { x: 70, y: 30 },
      eyeR: { x: 30, y: 30 },
      mouth: { x: 62, y: 44 },
      chin: { x: 75, y: 55 },
    };
    p.landmarkProvenance = { eyeL: "model", eyeR: "model", mouth: "model", chin: "model", crown: "estimated" };
    expect(derivePivots(p, 1)).toMatchObject({ mouthCenter: [50, 44], headPivot: [50, 48.75] });

    p.landmarkProvenance = { ...p.landmarkProvenance, mouth: "manual", chin: "manual" };
    // A chin the user placed keeps its height; the pivot stays on the face's midline.
    expect(derivePivots(p, 1)).toMatchObject({ mouthCenter: [62, 44], headPivot: [50, 48.75] });
  });

  it("builds schema 2 parts in the given order", () => {
    const pivots = derivePivots(project([]), 1);
    const bounds = { x: 10, y: 10, w: 200, h: 40 };
    const rig = buildRig({
      packId: "f2r-a",
      modelName: "a",
      canvasWidth: W,
      canvasHeight: H,
      pivots,
      parts: [
        { id: "back_hair", name: "뒷머리", group: "hair", bounds },
        { id: "eye_L_iris", name: "눈", group: "face", bounds, clipBy: "eye_L_sclera" },
      ],
    });
    expect(rig).toMatchObject({ schema: 2, bust: false, canvasWidth: W });
    expect(rig.parts.map((p) => p.zIndex)).toEqual([0, 1]);
    expect(rig.parts[0]).toMatchObject({ src: "./characters/f2r-a/parts/back_hair.png", pivot: [50, 31], meshCols: 16, meshRows: 14 });
    expect(rig.parts[1].clipBy).toBe("eye_L_sclera");
    expect(partPivot("mouth_closed", bounds, pivots)).toEqual(pivots.mouthCenter);
  });

  it("resizes in premultiplied alpha and finds tight bounds", () => {
    // One opaque red pixel beside a transparent green one must stay red, at half alpha.
    const small = resizeRaster({ data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 0]), width: 2, height: 1 }, 1, 1);
    expect(Array.from(small.data)).toEqual([255, 0, 0, 128]);
    expect(alphaBounds(small)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(alphaBounds({ data: new Uint8ClampedArray(4), width: 1, height: 1 })).toBeUndefined();
    // Near-invisible specks in far corners must not stretch the bounds.
    const specked = new Uint8ClampedArray(10 * 10 * 4);
    specked[(2 * 10 + 3) * 4 + 3] = 255;
    specked[3] = 1;
    specked[(9 * 10 + 9) * 4 + 3] = 8;
    expect(alphaBounds({ data: specked, width: 10, height: 10 })).toEqual({ x: 3, y: 2, w: 1, h: 1 });
    const url = pngDataUrl(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1);
    expect(Array.from(decodeDataUrlPng(url).data)).toEqual([1, 2, 3, 4]);
  });
});

describe("issues", () => {
  it("separates unusable packs from limited ones", () => {
    expect(layerIssues({ ids: new Set(), hasNeckOrBody: false }).map((i) => [i.severity, i.code])).toEqual([
      ["error", "no_visible_parts"],
    ]);
    const bare = layerIssues({ ids: new Set(["hair_bangs"]), hasNeckOrBody: false });
    expect(bare.map((i) => i.code)).toEqual(["no_face", "no_closed_eyes", "no_mouth_interior", "no_neck_body"]);
    expect(bare.every((i) => /[가-힣]/.test(i.message))).toBe(true);
    const lm = defaultLandmarks(W, H);
    expect(landmarkIssues({ landmarks: { ...lm, chin: { x: NaN, y: 0 } } })[0].code).toBe("no_landmarks");
    const estimated = { eyeL: "estimated", eyeR: "estimated", mouth: "estimated", chin: "estimated", crown: "estimated" } as const;
    expect(landmarkIssues({ landmarks: lm, landmarkProvenance: estimated })[0].severity).toBe("warning");
  });
});

describe("buildEnginePack", () => {
  it("writes the pack files with matching textures and rig", async () => {
    const pack = await buildEnginePack(project(full()));
    expect(pack.packId).toBe(makePackId("테스트 캐릭터"));
    const rig = jsonOf(pack, "rig.json");
    expect(pack.files.map((f) => f.path).sort()).toEqual(
      [
        `src/characters/${pack.packId}/pack.json`,
        `public/characters/${pack.packId}/rig.json`,
        `public/characters/${pack.packId}/avatar.png`,
        ...rig.parts.map((p: { id: string }) => `public/characters/${pack.packId}/parts/${p.id}.png`),
      ].sort(),
    );
    for (const spec of rig.parts) {
      const png = decodePngRgba(bytesOf(pack, `parts/${spec.id}.png`));
      expect([png.width, png.height]).toEqual([spec.bounds.w, spec.bounds.h]);
    }
    const info = jsonOf(pack, "pack.json");
    expect(info).toMatchObject({ schema: 1, id: pack.packId, rig: "rig.json", render: { lashBend: true } });
    expect(info.accent).toBe("#0AC828");
    for (const lang of ["zh-CN", "en", "ko"])
      expect(Object.values(info.i18n[lang]).every((v) => typeof v === "string" && v.length > 0)).toBe(true);
    expect(decodePngRgba(bytesOf(pack, "avatar.png")).width).toBe(256);
    expect(codes(pack)).toEqual(["no_smile_drawing"]);
    const iris = rig.parts.find((p: { id: string }) => p.id === "eye_L_iris");
    expect(iris.clipBy).toBe("eye_L_sclera");
  });

  it("merges the neck into body_inner above the torso and keeps the clothes between them on top", async () => {
    const parts = [
      part("body", [25, 70, 75, 100], [1, 1, 1]),
      part("clothes", [40, 72, 60, 100], [9, 9, 9]),
      part("neck", [45, 55, 55, 75], [2, 2, 2]),
      face(),
    ];
    const pack = await buildEnginePack(project(parts));
    expect(idsOf(pack)).toEqual(["jacket_torso", "body_inner", "face_base"]);
    expect(pixel(pack, "body_inner", 50, 60)).toEqual([2, 2, 2, 255]);
    expect(pixel(pack, "body_inner", 50, 73)).toEqual([2, 2, 2, 255]);
    // Torso under the clothes (and below the neck) must not cover them; beside them it stays.
    expect(pixel(pack, "body_inner", 50, 90)[3]).toBe(0);
    expect(pixel(pack, "body_inner", 30, 90)).toEqual([1, 1, 1, 255]);
  });

  it("keeps the drawn inner mouth in the resting picture and offers it as the cavity", async () => {
    const pack = await buildEnginePack(project(full()));
    expect(idsOf(pack)).toEqual(expect.arrayContaining(["mouth_cavity", "mouth_closed"]));
    expect(pixel(pack, "mouth_closed", 50, 51)).toEqual([120, 20, 30, 255]);
    expect(pixel(pack, "mouth_closed", 45, 49)).toEqual([200, 100, 110, 255]);
  });

  it("never drops a lone inner mouth at rest", async () => {
    const pack = await buildEnginePack(project([face(), part("mouth_inner", [46, 48, 54, 52], [120, 20, 30])]));
    expect(idsOf(pack)).toEqual(["face_base", "mouth_cavity", "mouth_closed"]);
  });

  it("takes closed eyes and the open mouth from shape assets", async () => {
    const layer = (partId: string, color: Rgb) => {
      const rgba = new Uint8ClampedArray(8 * 4 * 4);
      for (let i = 0; i < 32; i++) rgba.set([...color, 255], i * 4);
      return { partId, bounds: { left: 46, top: 46, width: 8, height: 4 }, pngBytes: encodePngRgba(rgba, 8, 4) };
    };
    const base = project(full().filter((p) => p.id !== "mouth_inner"));
    const eye = (side: string) => ({
      assetId: `closed_${side}`,
      region: `eye_${side}` as "eye_L",
      recipeVersion: 1,
      hidesPartIds: [],
      layers: [layer("eye_line", [5, 5, 5])],
    });
    base.shapeAssets = {
      closed_L: eye("L"),
      closed_R: eye("R"),
      open: {
        assetId: "open",
        region: "mouth",
        recipeVersion: 2,
        hidesPartIds: [],
        layers: [layer("mouth_sub_skin", [1, 1, 1]), layer("mouth_sub_inner", [2, 2, 2]), layer("mouth_sub_lip", [3, 3, 3])],
      },
    };
    base.shapePresets = base.shapePresets.map((s) =>
      s.id === "eye_L_closed" ? { ...s, assetId: "closed_L" }
      : s.id === "eye_R_closed" ? { ...s, assetId: "closed_R" }
      : s.id === "mouth_a" ? { ...s, assetId: "open" }
      : s,
    );
    const pack = await buildEnginePack(base);
    expect(idsOf(pack)).toEqual(
      expect.arrayContaining(["eye_L_closed", "eye_R_closed", "mouth_cavity", "mouth_lip_open", "mouth_closed"]),
    );
    expect(pixel(pack, "mouth_cavity", 46, 46)).toEqual([2, 2, 2, 255]);
    expect(pixel(pack, "mouth_lip_open", 46, 46)).toEqual([3, 3, 3, 255]);
    // A closed eye, not a smile drawing, so the pack says one can be added.
    expect(codes(pack)).toEqual(["no_smile_drawing"]);
    // Set with a closed-eye picture as well.
    expect(jsonOf(pack, "pack.json").render).toMatchObject({ lashBend: true, mouthLine: true });
  });

  it("keeps a closed mouth static when there is nothing to open", async () => {
    const pack = await buildEnginePack(project([face(), part("mouth_upper", [44, 48, 56, 50], [200, 100, 110])]));
    expect(idsOf(pack)).toEqual(["face_base", "face_mouth"]);
    expect(codes(pack)).toEqual(expect.arrayContaining(["static_mouth", "no_mouth_interior"]));
  });

  it("warns about a mouth painted into the face instead of drawing another one over it", async () => {
    const pack = await buildEnginePack(project([face()]));
    expect(idsOf(pack)).toEqual(["face_base"]);
    expect(codes(pack)).toContain("mouth_in_face");
    expect(codes(pack)).not.toContain("no_mouth_interior");
  });

  it("stands in for a missing eye white with the face's own pixels, without clipping to it", async () => {
    const parts = [face(), ...eyes("L").slice(1), ...eyes("R")];
    const pack = await buildEnginePack(project(parts));
    expect(idsOf(pack).slice(0, 2)).toEqual(["face_base", "eye_L_sclera"]);
    expect(pixel(pack, "eye_L_sclera", 60, 35)).toEqual([240, 200, 190, 255]);
    const rig = jsonOf(pack, "rig.json");
    const clip = (id: string) => rig.parts.find((p: { id: string }) => p.id === id).clipBy;
    expect(clip("eye_L_iris")).toBeUndefined();
    expect(clip("eye_R_iris")).toBe("eye_R_sclera");
    expect(pack.issues.find((i) => i.code === "no_eye_white")!.message).toContain("L");
  });

  it("skips hidden, missing and empty parts, and reports blend modes and unknown parts", async () => {
    const parts = [
      face(),
      part("hair_front", [28, 14, 72, 30], [1, 2, 3], { visible: false }),
      part("hair_back", [20, 10, 80, 80], [1, 2, 3], { status: "missing" }),
      part("browL", [0, 0, 0, 0], [1, 2, 3]),
      part("face_detail", [40, 40, 60, 46], [255, 128, 128], { blendMode: "multiply" }),
      part("mystery", [40, 80, 60, 90], [5, 5, 5]),
      part("eyeL_all", [56, 30, 64, 38], [1, 1, 1]),
    ];
    expect(exportableParts(project(parts)).map((p) => p.id)).toEqual(["face", "face_detail", "mystery", "eyeL_all"]);
    const pack = await buildEnginePack(project(parts));
    expect(codes(pack)).toEqual(expect.arrayContaining(["unsupported_blend", "unmapped_part", "single_layer_eye"]));
    expect(pack.issues.find((i) => i.code === "unmapped_part")!.partId).toBe("mystery");
    expect(clipTarget("face_detail", new Set(idsOf(pack)))).toBe("face_base");
  });

  it("returns no files when the pack would be unusable", async () => {
    const noFace = await buildEnginePack(project([part("hair_front", [28, 14, 72, 30], [1, 2, 3])]));
    expect(noFace.files).toEqual([]);
    expect(codes(noFace)).toContain("no_face");
    const empty = await buildEnginePack(project([]));
    expect(empty.files).toEqual([]);
    expect(codes(empty)).toContain("no_visible_parts");
    await expect(buildEnginePack(project([face()]), { packId: "../x" })).rejects.toThrow("packId");
  });

  it("scales textures, bounds and pivots together above maxCanvas", async () => {
    const pack = await buildEnginePack(project(full()), { maxCanvas: 50, packId: "f2r-small" });
    const rig = jsonOf(pack, "rig.json");
    expect([rig.canvasWidth, rig.canvasHeight]).toEqual([50, 50]);
    expect(rig.headPivot).toEqual([25, 21.88]);
    // Two pixels of margin around the drawn box.
    expect(rig.parts.find((p: { id: string }) => p.id === "face_base").bounds).toEqual({ x: 13, y: 8, w: 24, h: 24 });
  });

  it("recovers a browser-fallback part's colours from the source image", async () => {
    const src = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) src.set([7, 8, 9, 255], i * 4);
    const bare = { ...face(), texture: undefined, fillKind: "none" as const };
    const pack = await buildEnginePack(project([bare], { source: pngDataUrl(src, W, H) }));
    expect(pixel(pack, "face_base", 50, 40)).toEqual([7, 8, 9, 255]);
  });
});

describe("nose", () => {
  it("turns a face detail that is only a nose into the engine's nose, and leaves a wider one", async () => {
    const nose = await buildEnginePack(project([...full(), part("face_detail", [48, 34, 52, 40], [150, 90, 80])]));
    expect(idsOf(nose)).toContain("nose");
    const blush = await buildEnginePack(project([...full(), part("face_detail", [32, 34, 68, 40], [240, 150, 150])]));
    expect(idsOf(blush)).toContain("face_detail");
  });
});

describe("closed eyes and head turn in the pack", () => {
  it("draws a smile eye for art without one, and says so", async () => {
    const pack = await buildEnginePack(project(full()), { packId: "arc" });
    expect(idsOf(pack)).toEqual(expect.arrayContaining(["eye_L_closed", "eye_R_closed"]));
    expect(codes(pack)).toContain("no_smile_drawing");
    expect(codes(pack)).not.toContain("no_closed_eyes");
  });

  it("turns softly on auto when the art cannot carry it, with the reason", async () => {
    // No rear hair at all.
    const art = full().filter((p) => p.id !== "hair_back");
    const pack = await buildEnginePack(project(art, { engineExport: undefined }), { packId: "auto" });
    expect(pack.headTurn).toBe("soft");
    expect(pack.issues.find((i) => i.code === "soft_head_turn")?.message).toContain("뒷머리가 얼굴 뒤로");
  });

  it("writes a soft rig as the large one with only a weaker turn", async () => {
    const large = await buildEnginePack(project(full(), { engineExport: { headTurn: "large" } }), { packId: "turn" });
    expect(large.headTurn).toBe("large");
    // The slider end looks like the engine's full turn at about ±22, never further.
    expect(jsonOf(large, "rig.json").head9Axis.parallaxScale).toBeCloseTo(22 / 30, 2);
    const soft = await buildEnginePack(project(full(), { engineExport: { headTurn: "soft" } }), { packId: "turn" });
    expect(soft.headTurn).toBe("soft");
    const { head9Axis, ...rest } = jsonOf(soft, "rig.json");
    const { head9Axis: wide, ...largeRest } = jsonOf(large, "rig.json");
    expect(rest).toEqual(largeRest);
    expect(head9Axis.parallaxScale).toBeGreaterThan(0);
    expect(head9Axis.parallaxScale).toBeLessThan(wide.parallaxScale);
    // Chosen by hand, so there is nothing to explain.
    expect(codes(soft)).not.toContain("soft_head_turn");
  });

  it("turns further softly when only the front hair is one sheet", () => {
    const whole = { edgeCut: 0, rearBehind: 1, skinUnderBangs: 1, oneFrontSheet: true };
    expect(softStrength({ ...whole, skinUnderBangs: 0.5 })).toBeLessThan(softStrength(whole));
    expect(softStrength({ ...whole, rearBehind: 0 })).toBeLessThan(softStrength(whole));
    expect(softStrength({ ...whole, edgeCut: 2 })).toBeLessThan(softStrength(whole));
    const good = { ...whole, oneFrontSheet: false };
    expect(turnStrength("auto", good)).toBe(0.5);
    for (const signs of [good, whole, { ...whole, rearBehind: 0 }]) {
      expect(turnStrength("soft", signs)).toBeLessThan(turnStrength("auto", signs));
      expect(turnStrength("auto", signs)).toBeLessThan(turnStrength("large", signs));
    }
  });
});
