import { beforeAll, describe, expect, it } from "vitest";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { initializeCanvas } from "ag-psd";
import {
  alphaBox,
  fuseMingLayers,
  mergeHeadPass,
  mingDuplicateLayers,
  mingHeadBox,
  MING_GENERIC_PROMPT,
  MING_OPAQUE_MIN,
  MING_TOOL_ID,
  mingPsdBytes,
  parseMingPrompt,
  psdGenerator,
  type RgbaImage,
} from "../src/ming";
import { parsePsd, suggestMapping } from "../src/psdLayers";

beforeAll(() => {
  initializeCanvas(
    (w, h) => createCanvas(w, h) as unknown as HTMLCanvasElement,
    (w, h) => new ImageData(w, h) as unknown as globalThis.ImageData,
  );
});

type Px = [number, number, number, number];

function img(
  w: number,
  h: number,
  at: (x: number, y: number) => Px,
): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) data.set(at(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
}

const px = (
  im: { width: number; data: ArrayLike<number> },
  x: number,
  y: number,
) => Array.from({ length: 4 }, (_, c) => im.data[(y * im.width + x) * 4 + c]);

function layerPx(
  l: {
    left: number;
    top: number;
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
  },
  x: number,
  y: number,
) {
  const lx = x - l.left,
    ly = y - l.top;
  if (lx < 0 || ly < 0 || lx >= l.width || ly >= l.height) return [0, 0, 0, 0];
  return Array.from(
    l.rgba.subarray((ly * l.width + lx) * 4, (ly * l.width + lx) * 4 + 4),
  );
}

/** 16×16 original: an opaque grey body (x 2..13) with a red square (x,y 5..10) on top, transparent elsewhere.
 * Model layers at 8×8 (half size): front = square (slightly off colour), back = body including under the
 * square (a generated blue patch there), background = white. */
function scene(originalAlpha = 255) {
  const original = img(16, 16, (x, y) => {
    if (x >= 5 && x <= 10 && y >= 5 && y <= 10)
      return [200, 20, 20, originalAlpha];
    if (x >= 2 && x <= 13) return [120, 120, 120, originalAlpha];
    return [0, 0, 0, 0];
  });
  const front = img(8, 8, (x, y) =>
    x >= 3 && x <= 5 && y >= 3 && y <= 5 ? [190, 30, 30, 255] : [0, 0, 0, 0],
  );
  const back = img(8, 8, (x, y) => {
    if (x < 1 || x > 6) return [0, 0, 0, 0];
    if (x >= 3 && x <= 5 && y >= 3 && y <= 5) return [20, 20, 200, 255];
    return [118, 122, 120, 255];
  });
  const bg = img(8, 8, () => [255, 255, 255, 255]);
  return {
    original,
    layers: [front, back, bg],
    tags: ["topwear", "back hair", null] as (string | null)[],
  };
}

describe("parseMingPrompt", () => {
  it("maps the generic prompt roles to See-through tags front to back", () => {
    const roles = parseMingPrompt(MING_GENERIC_PROMPT);
    expect(roles.map((r) => r.tag)).toEqual([
      "front hair",
      "eyelash",
      "irides",
      "eyewhite",
      "eyebrow",
      "mouth",
      "face",
      "neck",
      "topwear",
      "back hair",
      null,
    ]);
    expect(roles[0]).toMatchObject({ layer: 1, label: "Front Hair" });
  });

  it("rejects an unknown role", () => {
    expect(() => parseMingPrompt("Layer 1: Tentacles. Many.")).toThrow(
      /Tentacles/,
    );
  });
});

describe("fuseMingLayers", () => {
  it("keeps every visible pixel from the original and takes only covered pixels from the model", () => {
    const { original, layers, tags } = scene();
    const fused = fuseMingLayers({ original, layers, tags });
    expect(fused.layers.map((l) => l.name)).toEqual(["back hair", "topwear"]); // bottom → top
    const [back, front] = fused.layers;
    // Rest composite = original, pixel for pixel.
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++)
        expect(px({ width: 16, data: fused.composite }, x, y)).toEqual(
          px(original, x, y),
        );
    // The square's owner carries the original red, not the model's.
    expect(layerPx(front, 7, 7)).toEqual([200, 20, 20, 255]);
    // Under the square the back layer holds the model's generated blue.
    expect(layerPx(back, 7, 7)).toEqual([20, 20, 200, 255]);
    // Visible body pixels: original grey.
    expect(layerPx(back, 3, 3)).toEqual([120, 120, 120, 255]);
    // Nothing outside the original foreground.
    expect(layerPx(back, 0, 8)[3]).toBe(0);
    expect(back.generatedPx).toBe(36);
    expect(front.generatedPx).toBe(0);
    expect(back.visiblePx + front.visiblePx).toBe(fused.stats.foregroundPx);
  });

  it("generates nothing under anti-aliased (translucent) pixels and snaps near-opaque owners", () => {
    const soft = scene(200);
    const a = fuseMingLayers(soft);
    expect(a.layers[0].generatedPx).toBe(0);
    expect(layerPx(a.layers[1], 7, 7)).toEqual([200, 20, 20, 200]);

    const near = scene(MING_OPAQUE_MIN + 2);
    const b = fuseMingLayers(near);
    expect(b.layers[0].generatedPx).toBe(36);
    // The owner over generated pixels is raised to opaque so they stay hidden at rest.
    expect(layerPx(b.layers[1], 7, 7)).toEqual([200, 20, 20, 255]);
    expect(b.stats.snappedPx).toBe(36);
    // Elsewhere the original alpha is untouched.
    expect(layerPx(b.layers[0], 3, 3)[3]).toBe(MING_OPAQUE_MIN + 2);
  });

  it("takes the foreground from the model on an opaque original and un-mixes the backdrop", () => {
    const { layers, tags } = scene();
    const original = img(16, 16, (x, y) => {
      if (x >= 5 && x <= 10 && y >= 5 && y <= 10) return [200, 20, 20, 255];
      if (x >= 2 && x <= 13) return [120, 120, 120, 255];
      return [255, 255, 255, 255];
    });
    const fused = fuseMingLayers({ original, layers, tags });
    expect(fused.stats.opaqueSource).toBe(true);
    expect(px({ width: 16, data: fused.composite }, 0, 8)[3]).toBe(0);
    expect(px({ width: 16, data: fused.composite }, 8, 8)).toEqual([
      200, 20, 20, 255,
    ]);
    // A half-covered silhouette pixel: the white backdrop is removed from its colour.
    let edge = -1;
    for (let x = 0; x < 16; x++) {
      const a = px({ width: 16, data: fused.composite }, x, 12)[3];
      if (a > 0 && a < 255) {
        edge = x;
        break;
      }
    }
    expect(edge).toBeGreaterThanOrEqual(0);
    const c = px({ width: 16, data: fused.composite }, edge, 12);
    const fa = c[3] / 255;
    const o = px(original, edge, 12);
    for (let k = 0; k < 3; k++)
      expect(Math.abs(fa * c[k] + (1 - fa) * 255 - o[k])).toBeLessThanOrEqual(
        2,
      );
  });

  it("gives foreground pixels the model left empty to the nearest owner", () => {
    const { layers, tags } = scene();
    // The original has an extra column (x = 15) no model layer covers.
    const original = img(16, 16, (x, y) => {
      if (x >= 5 && x <= 10 && y >= 5 && y <= 10) return [200, 20, 20, 255];
      if (x >= 2 && x <= 15) return [120, 120, 120, 255];
      return [0, 0, 0, 0];
    });
    const fused = fuseMingLayers({ original, layers, tags });
    expect(fused.stats.propagatedPx).toBeGreaterThan(0);
    expect(layerPx(fused.layers[0], 15, 3)).toEqual([120, 120, 120, 255]);
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++)
        expect(px({ width: 16, data: fused.composite }, x, y)).toEqual(
          px(original, x, y),
        );
  });
});

describe("mingPsdBytes", () => {
  it("writes a PSD the B1 screen reads as See-through tags and marks the generator in XMP", () => {
    const fused = fuseMingLayers(scene());
    const psd = parsePsd(mingPsdBytes(fused, { run: { seed: 42 } }), "x.psd");
    expect(psd.seeThrough).toBe(true);
    expect(psd.generator).toBe(MING_TOOL_ID);
    expect(psd.layers.map((l) => l.name)).toEqual(["back hair", "topwear"]);
    const s = suggestMapping(psd);
    expect(s.mappings.map((m) => m.target)).toEqual(["hair_back", "clothes"]);
  });

  it("reads no generator from foreign XMP", () => {
    expect(psdGenerator(undefined)).toBeNull();
    expect(psdGenerator('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>')).toBeNull();
  });
});

describe("head pass merge", () => {
  const L = (tag: string) => ({
    width: 1,
    height: 1,
    data: new Uint8ClampedArray([0, 0, 0, 0]),
    tag,
  });
  it("puts the head pass's face features where the full pass had them, at the crop box", () => {
    const fullTags = [
      "front hair",
      "eyelash",
      "irides",
      "eyewhite",
      "eyebrow",
      "mouth",
      "face",
      "neck",
      null,
    ];
    const headTags = [
      "front hair",
      "eyelash",
      "irides",
      "eyewhite",
      "eyebrow",
      "mouth",
      "face",
      "neck",
      null,
    ];
    const box = { x: 10, y: 20, width: 30, height: 40 };
    const merged = mergeHeadPass(
      { layers: fullTags.map((t) => L(`full ${t}`)), tags: fullTags },
      { layers: headTags.map((t) => L(`head ${t}`)), tags: headTags },
      box,
    );
    expect(merged.tags).toEqual(fullTags);
    expect(
      merged.layers.map((l) => (l as unknown as { tag: string }).tag),
    ).toEqual([
      "full front hair",
      "head eyelash",
      "head irides",
      "head eyewhite",
      "head eyebrow",
      "head mouth",
      "full face",
      "full neck",
      "full null",
    ]);
    expect(merged.boxes).toEqual([
      undefined,
      box,
      box,
      box,
      box,
      box,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("widens the face box into a head crop on the original", () => {
    expect(
      mingHeadBox(
        { x: 100, y: 100, width: 40, height: 40 },
        { width: 400, height: 400 },
        800,
        800,
      ),
    ).toEqual({
      x: 180,
      y: 172,
      width: 120,
      height: 116,
    });
    expect(
      alphaBox({
        width: 2,
        height: 1,
        data: new Uint8ClampedArray([0, 0, 0, 0, 9, 9, 9, 200]),
      }),
    ).toEqual({
      x: 1,
      y: 0,
      width: 1,
      height: 1,
    });
  });
});

describe("mingDuplicateLayers", () => {
  it("flags a repeated layer but not an eye white under its iris", () => {
    // Front → back: a white blob twice (role error), a pink iris over a white sclera, background.
    const W = 8;
    const blob = (c: [number, number, number], x0: number, x1: number) =>
      img(
        W,
        W,
        (x, y) =>
          (x >= x0 && x <= x1 && y >= 2 && y <= 5
            ? [...c, 255]
            : [0, 0, 0, 0]) as Px,
      );
    // Source columns: 2..5 the white blob, 8..11 the pink iris, 12..13 visible sclera.
    const original = img(16, 16, (x, y) => {
      if (y < 4 || y > 11 || x < 2 || x > 13) return [0, 0, 0, 0];
      if (x >= 8 && x <= 11) return [230, 80, 120, 255];
      return [250, 250, 250, 255];
    });
    const fused = fuseMingLayers({
      original,
      layers: [
        blob([250, 250, 250], 1, 2),
        blob([250, 250, 250], 1, 2),
        blob([230, 80, 120], 4, 5),
        blob([250, 250, 250], 4, 6),
        img(W, W, () => [255, 255, 255, 255]),
      ],
      tags: ["eyebrow", "eyewhite", "irides", "eyewhite", null],
    });
    const d = mingDuplicateLayers(fused);
    expect(d).toHaveLength(1);
    expect(
      [fused.layers[d[0].a].name, fused.layers[d[0].b].name].sort(),
    ).toEqual(["eyebrow", "eyewhite"]);
  });
});
