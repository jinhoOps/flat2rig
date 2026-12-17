/** 「입 여닫기」 on a single-drawing mouth shows the project's open-mouth state layers. */
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../src/images", async (original) => ({
  ...(await original<typeof import("../src/images")>()),
  canvas: (w: number, h: number) => createCanvas(w, h),
  loadImage: (url: string) => loadImage(url),
}));

import { evaluateRigFrame } from "../src/rig/evaluate";
import {
  buildProjectSubstituteTextures,
  renderCharacterFrame,
  type SubstituteLayerTexture,
} from "../src/rig/render";
import { newPart } from "../src/io";
import { createDefaultExpressionPresets, createDefaultRigProfile, createDefaultShapePresets, REST, type Project } from "../src/types";

const W = 64;
const H = 64;
const square = (color: string, y: number, height: number) => {
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  g.fillStyle = color;
  g.fillRect(22, y, 20, height);
  return c;
};

describe("open mouth from state layers", () => {
  let project: Project;
  let textures: Map<string, SubstituteLayerTexture>;
  const mouth = square("#000000", 30, 2);

  beforeAll(async () => {
    const part = { ...newPart(W, H), id: "mouth_all", name: "입", role: "mouth" as const };
    project = {
      width: W,
      height: H,
      parts: [part],
      landmarks: { eyeL: { x: 42, y: 20 }, eyeR: { x: 22, y: 20 }, mouth: { x: 32, y: 31 }, chin: { x: 32, y: 56 }, crown: { x: 32, y: 4 } },
      rigProfile: createDefaultRigProfile(),
      shapePresets: createDefaultShapePresets("ld"),
      expressions: createDefaultExpressionPresets(),
      activeExpressionId: "neutral",
      playback: { defaultExpressionId: "neutral", autoBlink: false, blinkIntervalSec: 4, autoBreath: false, autoIdle: false, shortcuts: {} },
      shapeAssets: {},
      stateLayers: [{ id: "mouth_inner", after: "mouth_all", texture: square("#ff0000", 30, 20).toDataURL() }],
    } as unknown as Project;
    textures = await buildProjectSubstituteTextures(project);
  });

  /** Rows of the centre column that show the open drawing (red). */
  const redRows = (open: number) => {
    const c = createCanvas(W, H);
    renderCharacterFrame({
      ctx: c.getContext("2d") as unknown as CanvasRenderingContext2D,
      project,
      evaluated: evaluateRigFrame({ project, userParameters: { ...REST, mouth: open }, deterministic: true }),
      partTextures: new Map([["mouth_all", mouth as unknown as HTMLCanvasElement]]),
      meshes: new Map(),
      substituteTextures: textures,
      previewDeform: true,
    });
    const data = c.getContext("2d").getImageData(32, 0, 1, H).data;
    let rows = 0;
    for (let y = 0; y < H; y++) if (data[y * 4] > 128 && data[y * 4 + 3] > 128) rows++;
    return rows;
  };

  it("stays shut at rest and under a closed-mouth expression's small value", () => {
    expect(redRows(0)).toBe(0);
    expect(redRows(0.06)).toBe(0);
  });

  it("opens further as the value rises", () => {
    const half = redRows(0.5);
    const full = redRows(1);
    expect(half).toBeGreaterThan(6);
    expect(full).toBeGreaterThan(half);
  });
});
