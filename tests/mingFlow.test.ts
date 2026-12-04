import { beforeAll, describe, expect, it } from "vitest";
import { createCanvas, ImageData, loadImage } from "@napi-rs/canvas";
import { initializeCanvas } from "ag-psd";
import { encodePngRgba } from "../src/layerProject";
import { MING_TOOL_ID, mingHeadBox, type RgbaImage } from "../src/ming";
import {
  loadMingSettings,
  mingWorkingSize,
  onWhite,
  runMingDecomposeFlow,
  saveMingSettings,
  type MingRunRequest,
} from "../src/mingFlow";

beforeAll(() => {
  initializeCanvas(
    (w, h) => createCanvas(w, h) as unknown as HTMLCanvasElement,
    (w, h) => new ImageData(w, h) as unknown as globalThis.ImageData,
  );
});

function img(
  w: number,
  h: number,
  at: (x: number, y: number) => number[],
): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) data.set(at(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
}

async function decode(bytes: Uint8Array): Promise<RgbaImage> {
  const im = await loadImage(Buffer.from(bytes));
  const c = createCanvas(im.width, im.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(im, 0, 0);
  const d = ctx.getImageData(0, 0, im.width, im.height);
  return {
    width: d.width,
    height: d.height,
    data: new Uint8ClampedArray(d.data),
  };
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

describe("Ming flow helpers", () => {
  it("keeps the aspect at about 1024² in multiples of 16", () => {
    expect(mingWorkingSize(2000, 3000)).toEqual({ width: 832, height: 1248 });
    expect(mingWorkingSize(1024, 1024)).toEqual({ width: 1024, height: 1024 });
  });

  it("composites transparency on white", () => {
    const out = onWhite(img(1, 1, () => [0, 0, 0, 128]));
    expect(Array.from(out)).toEqual([127, 127, 127, 255]);
  });

  it("stores settings and falls back on bad values", () => {
    const s = new MemStorage() as unknown as Storage;
    expect(loadMingSettings(s).serverUrl).toBe("http://127.0.0.1:8188");
    saveMingSettings(
      { serverUrl: "http://gpu:8188", seed: 7, steps: 500, headPass: "on" },
      s,
    );
    expect(loadMingSettings(s)).toEqual({
      serverUrl: "http://gpu:8188",
      seed: 7,
      steps: 12,
      headPass: "on",
    });
  });
});

// Face 6..9 of 16 → original 24..39; widened by a quarter / 35% above / 10% below.
const expectedBox = mingHeadBox(
  { x: 6, y: 6, width: 4, height: 4 },
  { width: 16, height: 16 },
  64,
  64,
);
let out0Box: { x: number; y: number; width: number; height: number } | null =
  null;

describe("runMingDecomposeFlow", () => {
  it("sends the generic prompt at the working size and opens the fused PSD as a B1 session", async () => {
    // 32×32 original: grey body, red square on top, transparent edges.
    const original = img(32, 32, (x, y) =>
      x >= 10 && x <= 21 && y >= 10 && y <= 21
        ? [200, 20, 20, 255]
        : x >= 4 && x <= 27
          ? [120, 120, 120, 255]
          : [0, 0, 0, 0],
    );
    let sent: MingRunRequest | null = null;
    const empty = img(16, 16, () => [0, 0, 0, 0]);
    // Generic prompt: front hair, eyelash, irides, eyewhite, eyebrow, mouth, face, neck, topwear, back hair, bg.
    const face = img(16, 16, (x, y) =>
      x >= 5 && x <= 10 && y >= 5 && y <= 10
        ? [190, 30, 30, 255]
        : [0, 0, 0, 0],
    );
    const topwear = img(16, 16, (x) =>
      x >= 2 && x <= 13 ? [118, 122, 120, 255] : [0, 0, 0, 0],
    );
    const bg = img(16, 16, () => [255, 255, 255, 255]);
    const layers = [
      empty,
      empty,
      empty,
      empty,
      empty,
      empty,
      face,
      empty,
      topwear,
      empty,
      bg,
    ];
    const out = await runMingDecomposeFlow(
      {
        readFile: async () => ({
          name: "chara.png",
          bytes: encodePngRgba(original.data, 32, 32),
        }),
        decode,
        decompose: async (req) => {
          sent = req;
          const composite = encodePngRgba(onWhite(original), 32, 32);
          return {
            layersPngBase64: [
              b64(composite),
              ...layers.map((l) => b64(encodePngRgba(l.data, 16, 16))),
            ],
            elapsedSec: 600,
            promptId: "p1",
          };
        },
      },
      {
        serverUrl: "http://127.0.0.1:8188",
        seed: 3,
        steps: 12,
        headPass: "off",
      },
      {
        dit: "d.safetensors",
        textEncoder: "t.safetensors",
        vae: "v.safetensors",
      },
      "C:/art/chara.png",
      9,
    );
    expect(sent).not.toBeNull();
    const req = sent as unknown as MingRunRequest;
    expect(req.layers).toBe(11);
    expect([req.width, req.height]).toEqual([1024, 1024]);
    expect(req.seed).toBe(3);
    expect(req.prompt).toContain("Layer 11: Background");
    expect(out.session.fileName).toBe("chara.ming.psd");
    expect(out.session.psd.generator).toBe(MING_TOOL_ID);
    expect(out.session.psd.layers.map((l) => l.name)).toEqual([
      "topwear",
      "face",
    ]);
    expect(out.session.mappings.map((m) => m.target)).toEqual([
      "clothes",
      "face",
    ]);
    // Under the face the topwear layer was generated; the composite is the original.
    expect(
      out.fused.layers.find((l) => l.name === "topwear")!.generatedPx,
    ).toBe(144);
    for (let i = 0; i < original.data.length; i++)
      expect(out.fused.composite[i]).toBe(original.data[i]);
  });

  it("runs a head-crop pass for a small face and keeps its eye layers at the crop's resolution", async () => {
    // 64×64 original: skin face (x,y 24..39) with a white eye (x 28..31, y 30..31) on a grey body.
    const original = img(64, 64, (x, y) => {
      if (x >= 28 && x <= 31 && y >= 30 && y <= 31) return [250, 250, 250, 255];
      if (x >= 24 && x <= 39 && y >= 24 && y <= 39) return [240, 200, 180, 255];
      return x >= 8 && x <= 55 ? [120, 120, 120, 255] : [0, 0, 0, 0];
    });
    const blank = (w: number, h: number) => img(w, h, () => [0, 0, 0, 0]);
    const requests: MingRunRequest[] = [];
    const out = await runMingDecomposeFlow(
      {
        readFile: async () => ({
          name: "small.png",
          bytes: encodePngRgba(original.data, 64, 64),
        }),
        decode,
        decompose: async (req) => {
          requests.push(req);
          const W = 16,
            H = 16;
          const L = Array.from({ length: 11 }, () => blank(W, H));
          if (requests.length === 1) {
            // Full pass at 16×16: face 6..9, no usable eye.
            L[6] = img(W, H, (x, y) =>
              x >= 6 && x <= 9 && y >= 6 && y <= 9
                ? [240, 200, 180, 255]
                : [0, 0, 0, 0],
            );
            L[8] = img(W, H, (x) =>
              x >= 2 && x <= 13 ? [120, 120, 120, 255] : [0, 0, 0, 0],
            );
          } else {
            // Head pass over the crop: an eyewhite layer where the eye is.
            const b = out0Box!;
            L[3] = img(W, H, (x, y) => {
              const ox = b.x + ((x + 0.5) * b.width) / W,
                oy = b.y + ((y + 0.5) * b.height) / H;
              return ox >= 28 && ox <= 32 && oy >= 30 && oy <= 32
                ? [250, 250, 250, 255]
                : [0, 0, 0, 0];
            });
          }
          return {
            layersPngBase64: [
              b64(encodePngRgba(onWhite(original), 64, 64)),
              ...L.map((l) => b64(encodePngRgba(l.data, W, H))),
            ],
            elapsedSec: 60,
            promptId: `p${requests.length}`,
          };
        },
      },
      {
        serverUrl: "http://127.0.0.1:8188",
        seed: 1,
        steps: 12,
        headPass: "auto",
      },
      { dit: "d", textEncoder: "t", vae: "v" },
      "small.png",
      undefined,
      undefined,
      (label) => {
        if (label.startsWith("2차")) out0Box = expectedBox;
      },
    );
    expect(requests).toHaveLength(2);
    expect(out.runs).toHaveLength(2);
    expect(out.headBox).toEqual(expectedBox);
    expect([requests[1].width, requests[1].height]).toEqual(
      Object.values(mingWorkingSize(expectedBox.width, expectedBox.height)),
    );
    const white = out.fused.layers.find((l) => l.name === "eyewhite")!;
    expect(white.visiblePx).toBeGreaterThan(0);
    expect(out.session.psd.layers.map((l) => l.name)).toContain("eyewhite");
    for (let i = 0; i < original.data.length; i++)
      expect(out.fused.composite[i]).toBe(original.data[i]);
  });

  it("refuses to run without model files", async () => {
    await expect(
      runMingDecomposeFlow(
        {
          readFile: async () => ({ name: "x", bytes: new Uint8Array() }),
          decode,
          decompose: async () => ({
            layersPngBase64: [],
            elapsedSec: 0,
            promptId: "",
          }),
        },
        {
          serverUrl: "http://127.0.0.1:8188",
          seed: 1,
          steps: 1,
          headPass: "off",
        },
        { dit: null, textEncoder: "t", vae: "v" },
        "x.png",
      ),
    ).rejects.toThrow(/모델 파일/);
  });
});
