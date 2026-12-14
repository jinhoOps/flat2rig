import { describe, expect, it } from "vitest";
// @ts-expect-error the skill scripts are plain JavaScript, run without a build
import { GRIDS as SKILL_GRIDS } from "../skills/live2d-character/scripts/format.mjs";
import type { Face } from "../src/sheets/face";
import { importSheets, type Pictures } from "../src/sheets/folder";
import { splitLocks } from "../src/sheets/head";
import { keyFlat } from "../src/sheets/matte";
import { alphaMask, createRaster, maskBounds, type Raster, type Rgb } from "../src/sheets/raster";
import { GRIDS, parseSpec } from "../src/sheets/spec";

const GREEN: Rgb = [0, 255, 0],
  SKIN: Rgb = [250, 220, 205],
  LINE: Rgb = [90, 50, 50],
  LASH: Rgb = [40, 30, 60],
  IRIS: Rgb = [80, 90, 180],
  WHITE: Rgb = [250, 250, 252],
  HAIR: Rgb = [110, 80, 140],
  CLOTH: Rgb = [60, 110, 200],
  MOUTH: Rgb = [170, 60, 70];

type Shape = (x: number, y: number) => boolean;
const oval = (cx: number, cy: number, rx: number, ry: number): Shape => (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const box = (x0: number, y0: number, x1: number, y1: number): Shape => (x, y) => x >= x0 && x < x1 && y >= y0 && y < y1;

function picture(w: number, h: number, shapes: [Shape, Rgb][], ground: Rgb = GREEN): Raster {
  const out = createRaster(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let colour = ground;
      for (const [shape, c] of shapes) if (shape(x, y)) colour = c;
      out.data.set([...colour, 255], (y * w + x) * 4);
    }
  return out;
}

// A figure with the eyes 100 px apart.
const W = 400,
  H = 600,
  EYES = [150, 250],
  MOUTH_Y = 290;
const head = oval(200, 220, 110, 125);
const body: [Shape, Rgb][] = [
  [box(175, 320, 225, 400), SKIN],
  [oval(200, 500, 150, 130), CLOTH],
  [oval(200, 220, 114, 129), LINE],
  [head, SKIN],
];
const eyeShapes = (x: number, y: number): [Shape, Rgb][] => [
  [oval(x, y, 24, 17), WHITE],
  [oval(x, y + 2, 12, 14), IRIS],
  [box(x - 26, y - 21, x + 26, y - 14), LASH],
];
const fringe: [Shape, Rgb] = [(x, y) => oval(200, 160, 125, 90)(x, y) && y < 185, HAIR];
const front: [Shape, Rgb][] = [...body, ...EYES.flatMap((x) => eyeShapes(x, 220)), [oval(200, MOUTH_Y, 16, 4), MOUTH], fringe];

const pts = (list: [number, number][]) => list.map(([x, y]) => ({ x, y }));
const rim = (cx: number) => pts([[cx - 24, 220], [cx - 12, 204], [cx + 12, 204], [cx + 24, 220], [cx + 12, 236], [cx - 12, 236]]);
const brow = (cx: number) => pts([[cx - 20, 188], [cx, 184], [cx + 20, 188]]);
const face: Face = {
  eyeR: { x: 150, y: 220 },
  eyeL: { x: 250, y: 220 },
  mouth: { x: 200, y: MOUTH_Y },
  chin: { x: 200, y: 343 },
  crown: { x: 200, y: 95 },
  mid: { x: 200, y: 220 },
  g: 100,
  rimR: rim(150),
  rimL: rim(250),
  jaw: pts([[94, 240], [125, 310], [200, 343], [275, 310], [306, 240]]),
  browR: brow(150),
  browL: brow(250),
};

/** The face sheet at the front picture's scale: a pair per cell, 100 px apart. */
function faceSheet(skip: string[] = []): Raster {
  const shapes: [Shape, Rgb][] = [];
  GRIDS.face.cells.forEach((cell, i) => {
    if (skip.includes(cell)) return;
    const x = (i % 2) * 300 + 150,
      y = Math.floor(i / 2) * 100 + 50;
    const pair = (make: (cx: number) => [Shape, Rgb][]) => [x - 50, x + 50].forEach((cx) => shapes.push(...make(cx)));
    if (cell === "eyes_open") pair((cx) => eyeShapes(cx, y)); // drawn with lashes on
    if (cell === "lashes_upper") pair((cx) => [[box(cx - 26, y - 4, cx + 26, y + 3), LASH]]);
    if (cell === "lashes_lower") pair((cx) => [[box(cx - 14, y - 2, cx + 14, y + 1), LASH]]);
    if (cell === "brows") pair((cx) => [[box(cx - 20, y - 2, cx + 20, y + 2), HAIR]]);
    if (cell === "eyes_smile" || cell === "eyes_closed") pair((cx) => [[box(cx - 26, y - 3, cx + 26, y + 4), LASH]]);
    if (cell === "mouth_rest") shapes.push([oval(x, y, 16, 4), MOUTH]);
    if (cell === "mouth_round") shapes.push([oval(x, y, 9, 9), MOUTH]);
    if (cell === "mouth_talk") shapes.push([oval(x, y, 20, 14), LINE], [oval(x, y, 17, 11), MOUTH]);
  });
  return picture(600, 500, shapes);
}

const spec = parseSpec(
  JSON.stringify({
    schema: 1,
    name: "시험",
    background: "#00FF00",
    sheets: Object.fromEntries(["front", "body", "hair_front", "hair_back", "face"].map((name) => [name, { file: `${name}.png` }])),
  }),
);
const pictures = (sheet = faceSheet()): Pictures => ({
  front: picture(W, H, front),
  body: picture(W, H, body),
  hair_front: picture(W, H, [fringe]),
  hair_back: picture(W, H, [[oval(200, 240, 140, 170), HAIR]]),
  face: sheet,
});

const layer = (layers: { id: string; image: Raster }[], id: string) => layers.find((l) => l.id === id)!.image;
const centreY = (image: Raster) => {
  const b = maskBounds(alphaMask(image, 100))!;
  return b.y + b.h / 2;
};

describe("sheets.json", () => {
  it("uses the skill's own grids", () => {
    expect(GRIDS).toEqual(SKILL_GRIDS);
  });

  it("refuses a path for a file name and a folder without its needed sheets", () => {
    const one = (sheets: object) => () => parseSpec(JSON.stringify({ schema: 1, background: "#00FF00", sheets }));
    expect(one({ front: { file: "../front.png" } })).toThrow("파일 이름");
    expect(one({ front: { file: "front.png" }, body: { file: "body.png" } })).toThrow("face 시트");
  });
});

describe("sheet folder import", () => {
  it("builds the layers, and takes the lashes off an eye drawn with them", { timeout: 60000 }, () => {
    const { layers, notes } = importSheets(spec, pictures(), face);
    const ids = layers.map((l) => l.id);
    for (const id of ["hair_back", "neck", "clothes", "face", "mouth_closed", "mouth_inner", "mouth_pout", "eyeR_white", "eyeR_iris", "eyeR_upper", "eyeR_closed", "eyeL_closed", "browR", "hair"])
      expect(ids).toContain(id);
    expect(notes.join("\n")).not.toContain("그림이 없");
    expect(layers.filter((l) => l.smile).map((l) => l.id)).toEqual(["eyeR_closed", "eyeL_closed"]);

    // No lash colour is left in the white where the lash layer lies.
    const white = layer(layers, "eyeR_white"),
      lash = layer(layers, "eyeR_upper");
    let left = 0;
    for (let i = 0; i < W * H; i++)
      if (lash.data[i * 4 + 3] > 200 && white.data[i * 4 + 3] > 200 && white.data[i * 4] < 100 && white.data[i * 4 + 2] < 100) left++;
    expect(left).toBeLessThan(30);
  });

  it("uses the closed eye for a missing smile, 30 % down the open eye, and says so", { timeout: 60000 }, () => {
    const { layers, notes } = importSheets(spec, pictures(faceSheet(["eyes_smile"])), face);
    expect(notes).toContain("눈웃음 그림이 없어 감은 눈 그림을 눈웃음에 썼습니다.");
    expect(layers.some((l) => l.smile)).toBe(false);
    const open = maskBounds(alphaMask(layer(layers, "eyeR_white"), 127))!;
    expect(Math.abs(centreY(layer(layers, "eyeR_closed")) - (open.y + open.h * 0.3))).toBeLessThanOrEqual(3);
  });

  it("finds the mouth on the picture when the detector is well off", { timeout: 60000 }, () => {
    const { layers } = importSheets(spec, pictures(), { ...face, mouth: { x: 200, y: 262 } });
    expect(Math.abs(centreY(layer(layers, "mouth_closed")) - MOUTH_Y)).toBeLessThanOrEqual(3);
  });
});

describe("hair", () => {
  it("makes a lock of a strand drawn apart, and never cuts one that is joined", () => {
    const layers = (shapes: Shape[]) => {
      const hair = createRaster(W, H);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) if (shapes.some((s) => s(x, y))) hair.data.set([...HAIR, 255], (y * W + x) * 4);
      return splitLocks(hair, face).map((l) => l.id);
    };
    expect(layers([fringe[0], box(75, 150, 110, 450), box(290, 150, 325, 450)])).toEqual(["hair"]);
    expect(layers([fringe[0], box(40, 200, 65, 450), box(335, 200, 360, 450)])).toEqual(["hair_side_R", "hair_side_L", "hair"]);
  });

  it("clears the white shut in between strands only when asked", () => {
    const strands = picture(100, 100, [[box(20, 20, 80, 80), HAIR], [box(40, 40, 60, 60), [255, 255, 255]]], [255, 255, 255]);
    const alpha = (gaps: boolean) => keyFlat(strands, [255, 255, 255], { gaps }).data[(50 * 100 + 50) * 4 + 3];
    expect(alpha(false)).toBe(255);
    expect(alpha(true)).toBe(0);
  });

  it("takes the key colour out of a soft edge", () => {
    const half: Rgb = [55, 168, 70];
    const soft = picture(60, 60, [[box(19, 19, 41, 41), half], [box(20, 20, 40, 40), HAIR]]);
    const out = keyFlat(soft, GREEN);
    const at = (30 * 60 + 19) * 4;
    expect(out.data[at + 3]).toBeGreaterThan(0);
    expect(out.data[at + 3]).toBeLessThan(255);
    expect(out.data[at + 1]).toBeLessThan(out.data[at + 2]);
  });
});
