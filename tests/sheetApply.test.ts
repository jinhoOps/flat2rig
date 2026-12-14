import { describe, expect, it } from "vitest";
import { characterOf, editedProject, editFrom, PROJECT_NAMES, stacked, viewOf, type Drawn } from "../src/sheets/apply";
import { replaceFromBoxes } from "../src/sheets/boxes";
import { lensFloor, smileDrop } from "../src/sheets/layers";
import { buildProject } from "../src/sheets/project";
import { createRaster, maskBounds, alphaMask, type Raster, type Rgb } from "../src/sheets/raster";
import type { Project } from "../src/types";

const W = 200,
  H = 200;
const SKIN: Rgb = [250, 220, 205],
  DARK: Rgb = [40, 30, 60];

function block(x: number, y: number, w: number, h: number, colour: Rgb = DARK, width = W, height = H): Raster {
  const out = createRaster(width, height);
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) out.data.set([...colour, 255], (yy * width + xx) * 4);
  return out;
}

const images = new Map<string, Raster>([
  ["face", block(40, 40, 120, 130, SKIN)],
  ["mouth_closed", block(90, 140, 20, 4)],
  ["eyeR_white", block(60, 90, 30, 20, [255, 255, 255])],
  ["eyeR_upper", block(58, 86, 34, 6)],
  ["eyeL_white", block(110, 90, 30, 20, [255, 255, 255])],
  ["eyeL_upper", block(108, 86, 34, 6)],
  ["eyeR_closed", block(60, 100, 30, 4)],
]);
const part = (id: string, i: number) => ({ id, compositeOrder: i, visible: true });
const project = {
  width: W,
  height: H,
  landmarks: { eyeL: { x: 125, y: 100 }, eyeR: { x: 75, y: 100 }, mouth: { x: 100, y: 142 }, chin: { x: 100, y: 170 }, crown: { x: 100, y: 40 } },
  parts: ["face", "mouth_closed", "eyeR_white", "eyeR_upper", "eyeL_white", "eyeL_upper"].map(part),
  stateLayers: [{ id: "eyeR_closed", after: "eyeR_upper", texture: "old" }],
} as unknown as Project;

/** Two smiling eyes, set wider apart than the open ones, on skin. */
function sheet(): Raster {
  const out = block(0, 0, 400, 100, SKIN, 400, 100);
  for (const x of [40, 280]) for (let y = 40; y < 48; y++) for (let xx = x; xx < x + 68; xx++) out.data.set([...DARK, 255], (y * 400 + xx) * 4);
  return out;
}

describe("replacing parts of a project", () => {
  const drawn = stacked(project, (id) => images.get(id));
  const replacement = replaceFromBoxes(sheet(), [{ kind: "eyes_smile", rect: { x: 20, y: 25, w: 350, h: 40 } }], characterOf(project, drawn), PROJECT_NAMES);
  const edit = editFrom(replacement, ["eyes_smile"], W, H);

  it("fits a boxed smile to the open lash's width, not to the spacing on the picture", () => {
    for (const id of ["eyeR_closed", "eyeL_closed"]) {
      const b = maskBounds(alphaMask(edit.images.get(id)!, 127))!;
      expect(b.w).toBeGreaterThanOrEqual(30);
      expect(b.w).toBeLessThanOrEqual(34);
    }
  });

  it("replaces or adds the closed eyes as smile drawings, in their place in the stack", () => {
    const next = editedProject(project, edit, () => "new");
    expect(next.stateLayers).toEqual([
      { id: "eyeR_closed", after: "eyeR_upper", texture: "new", smile: true },
      { id: "eyeL_closed", after: "eyeL_upper", texture: "new", smile: true },
    ]);
    expect(next.parts).toHaveLength(project.parts.length);
    expect(project.stateLayers![0].texture).toBe("old");

    const after: Drawn[] = stacked(next, (id) => edit.images.get(id) ?? images.get(id));
    const at = (80 + 20 * W) * 0 + (100 * W + 75) * 4;
    // At rest the open eye shows; smiling, the open eye is gone and the drawing lies on the skin.
    expect([...viewOf(after, "rest", W, H).data.subarray(at, at + 3)]).toEqual([255, 255, 255]);
    expect(viewOf(after, "eyes", W, H).data[(108 * W + 75) * 4]).toBe(SKIN[0]);
  });
});

it("drops the old eye's own layers with it and lays a new lower lash right over the iris", () => {
  const old = { ...project, parts: [...project.parts, part("eyeR_starry", 9)] } as Project;
  const lash = block(60, 108, 30, 2);
  const next = editedProject(old, { images: new Map([["eyeR_lower", lash]]), smile: new Set(), removed: ["eyeR_starry"] }, () => "new");
  expect(next.parts.map((p) => p.id)).not.toContain("eyeR_starry");
  const order = (id: string) => next.parts.find((p) => p.id === id)!.compositeOrder;
  expect(order("eyeR_lower")).toBe(order("eyeR_white")! + 0.5);
});

describe("a smile inside glasses", () => {
  const shut = block(10, 10, 40, 6, DARK, 60, 30);
  const rims = block(0, 50, 100, 3, DARK, 100, 60);

  it("goes down until its tail meets the lower rim", () => {
    const at = (x: number, y: number) => ({ x: x + 20, y: y + 20 });
    // The stroke ends at row 16, which is row 36 among glasses whose rim ends at row 52.
    expect(smileDrop(shut, "R", at, lensFloor(rims), 30)).toBe(16);
    expect(smileDrop(shut, "R", at, lensFloor(rims), 5)).toBe(5);
    expect(smileDrop(shut, "R", (x, y) => ({ x: x + 20, y: y + 60 }), lensFloor(rims), 30)).toBe(0);
  });
});

it("puts the mouth anchor on the drawn closed mouth, not where the detector guessed", () => {
  const drawn = createRaster(100, 100);
  for (let y = 60; y < 66; y++) for (let x = 40; x < 60; x++) drawn.data.set([80, 30, 40, 255], (y * 100 + x) * 4);
  const point = { x: 50, y: 80 };
  const face = { eyeL: point, eyeR: point, mouth: point, chin: point, crown: point } as Parameters<typeof buildProject>[1];
  expect(buildProject("t", face, [{ id: "mouth_closed", image: drawn }], 100, 100).landmarks?.mouth).toEqual({ x: 50, y: 63 });
});
