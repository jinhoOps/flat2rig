import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error the skill scripts are plain JavaScript, run without a build
import { check } from "../skills/live2d-character/scripts/check.mjs";
// @ts-expect-error plain JavaScript
import { GRIDS } from "../skills/live2d-character/scripts/format.mjs";
// @ts-expect-error plain JavaScript
import { readPng, writePng } from "../skills/live2d-character/scripts/png.mjs";

const W = 1000,
  H = 1500,
  GREEN = [0, 255, 0];
const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Shape = (x: number, y: number) => boolean;
const oval = (cx: number, cy: number, rx: number, ry: number): Shape => (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
/** A stroke that arches upward by `rise` of its width. */
const bow = (cx: number, cy: number, width: number, rise: number): Shape => (x, y) => {
  const u = (x - cx) / (width / 2);
  return Math.abs(u) <= 1 && Math.abs(y - (cy - rise * width * (1 - u * u))) <= 5;
};

function picture(shapes: Shape[], ground: number[] = GREEN) {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) data.set(shapes.some((s) => s(x, y)) ? [60, 40, 90, 255] : [...ground, 255], (y * W + x) * 4);
  // 1.4 times the drawing size, the smallest the check accepts.
  return writePng({ width: W, height: H, data });
}

/** The face grid at its cell centres: eyes 220 px apart. */
function faceShapes(change: { smile?: number; talk?: number; extra?: Shape } = {}) {
  const at = (cell: string) => {
    const i = GRIDS.face.cells.indexOf(cell);
    return { x: ((i % 2) + 0.5) * 500, y: (Math.floor(i / 2) + 0.5) * 300 };
  };
  const shapes: Shape[] = [];
  for (const cell of ["eyes_open", "lashes_upper", "lashes_lower", "brows", "eyes_closed"]) {
    const c = at(cell);
    for (const side of [-1, 1]) shapes.push(oval(c.x + side * 110, c.y, 70, 30));
  }
  const smile = at("eyes_smile");
  for (const side of [-1, 1]) shapes.push(bow(smile.x + side * 110, smile.y, 140, change.smile ?? 0.18));
  shapes.push(oval(at("mouth_rest").x, at("mouth_rest").y, 30, 6), oval(at("mouth_smile").x, at("mouth_smile").y, 45, 8));
  shapes.push(oval(at("mouth_round").x, at("mouth_round").y, 20, 20), oval(at("mouth_talk").x, at("mouth_talk").y, change.talk ?? 36, 22));
  if (change.extra) shapes.push(change.extra);
  return shapes;
}

function folder(face: Shape[]) {
  const dir = mkdtempSync(join(tmpdir(), "sheets-"));
  made.push(dir);
  const figure = [oval(500, 450, 250, 300), oval(500, 1000, 200, 350)];
  const big = (bytes: Buffer) => {
    const small = readPng(bytes);
    const width = 1400,
      height = 2100,
      data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const from = (Math.floor(y / 1.4) * W + Math.floor(x / 1.4)) * 4;
        data.set(small.data.subarray(from, from + 4), (y * width + x) * 4);
      }
    return writePng({ width, height, data });
  };
  for (const [name, shapes] of Object.entries({ front: figure, body: figure, hair_front: [figure[0]], hair_back: figure, face }))
    writeFileSync(join(dir, `${name}.png`), big(picture(shapes, name.startsWith("hair") ? [255, 255, 255] : GREEN)));
  const sheet = (name: string) => ({ file: `${name}.png` });
  writeFileSync(
    join(dir, "sheets.json"),
    JSON.stringify({
      schema: 1,
      name: "시험",
      background: "#00FF00",
      sheets: { front: sheet("front"), body: sheet("body"), hair_front: { file: "hair_front.png", background: "#FFFFFF" }, hair_back: { file: "hair_back.png", background: "#FFFFFF" }, face: { file: "face.png", grid: GRIDS.face } },
    }),
  );
  return dir;
}

const texts = (dir: string) => check(dir).failures.map((f: { text: string }) => f.text).join("\n");

describe("part sheet check", () => {
  it("passes sheets in the layout", { timeout: 60000 }, () => {
    expect(check(folder(faceShapes())).failures).toEqual([]);
  });

  it("names a smile that is too round and a mouth that is too wide", { timeout: 60000 }, () => {
    const found = texts(folder(faceShapes({ smile: 0.4, talk: 70 })));
    expect(found).toContain("눈웃음이 너무 둥급니다");
    expect(found).toContain("말하는 입이 너무 큽니다");
    expect(found).not.toContain("좌우");
  });

  it("names a part that crosses into the next cell", { timeout: 60000 }, () => {
    expect(texts(folder(faceShapes({ extra: oval(500, 450, 60, 20) })))).toContain("칸 경계");
  });
});
