import { describe, expect, it } from "vitest";
import { armMasks, dropIslands, faceRegion, frontParts, hairMasks, type AssembleInput } from "../src/autochar/assemble";
import { cutOut, keyOut, pickGround } from "../src/autochar/cutout";
import { cropsFor, drawingSize, faceFrom, type Face, type FaceDetection } from "../src/autochar/face";
import {
  alphaMask,
  area,
  components,
  createMask,
  createRaster,
  dilate,
  distanceTo,
  drawOver,
  ellipseMask,
  fillHoles,
  maskBounds,
  place,
  polygonMask,
  rectMask,
  subtract,
  type Raster,
  type Rect,
  type Rgb,
} from "../src/autochar/raster";
import { restDifference, restoreVisible } from "../src/autochar/restore";
import { register } from "../src/autochar/register";
import { chooseSeed, faults, LIMITS, type Signs } from "../src/autochar/select";
import { selfCheck, straightCut, turnGaps } from "../src/autochar/selfcheck";

function paint(r: Raster, box: Rect, color: Rgb, alpha = 255) {
  for (let y = box.y; y < box.y + box.h; y++)
    for (let x = box.x; x < box.x + box.w; x++) r.data.set([...color, alpha], (y * r.width + x) * 4);
  return r;
}
const disc = (r: Raster, cx: number, cy: number, radius: number, color: Rgb) => {
  const m = ellipseMask(r.width, r.height, { x: cx, y: cy }, radius, radius);
  for (let i = 0; i < m.data.length; i++) if (m.data[i]) r.data.set([...color, 255], i * 4);
  return r;
};

/** Eyes 40 px apart around (100, 80). */
const detection: FaceDetection = {
  bbox: [60, 40, 140, 130],
  score: 1,
  points: Array.from({ length: 28 }, (_, i) => {
    const at = (x: number, y: number) => ({ x, y, score: 1 });
    if (i < 5) return at([62, 72, 100, 128, 138][i], [95, 112, 122, 112, 95][i]);
    if (i >= 11 && i <= 16) return at(80 + 8 * Math.cos(i), 80 + 5 * Math.sin(i));
    if (i >= 17 && i <= 22) return at(120 + 8 * Math.cos(i), 80 + 5 * Math.sin(i));
    return at(100, 100);
  }),
  landmarks: {
    eyeL: { x: 120, y: 80 },
    eyeR: { x: 80, y: 80 },
    mouth: { x: 100, y: 105 },
    chin: { x: 100, y: 122 },
    crown: { x: 100, y: 30 },
  },
};
const face: Face = faceFrom(detection);

describe("raster", () => {
  it("measures distance, grows, finds components and fills holes", () => {
    const m = createMask(20, 20);
    m.data[10 * 20 + 10] = 255;
    expect(distanceTo(m)[10 * 20 + 13]).toBeCloseTo(3);
    expect(area(dilate(m, 1))).toBe(5);
    const ring = subtract(rectMask(20, 20, { x: 2, y: 2, w: 10, h: 10 }), rectMask(20, 20, { x: 5, y: 5, w: 4, h: 4 }));
    ring.data[19 * 20 + 19] = 255;
    expect(components(ring).list.map((c) => c.size)).toEqual([84, 1]);
    expect(area(fillHoles(ring))).toBe(101);
    expect(maskBounds(polygonMask(20, 20, [{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 6 }, { x: 2, y: 6 }]))).toEqual({
      x: 2,
      y: 2,
      w: 6,
      h: 4,
    });
  });
});

describe("cutout", () => {
  const onWhite = () => disc(paint(createRaster(60, 60), { x: 0, y: 0, w: 60, h: 60 }, [255, 255, 255]), 30, 30, 15, [40, 40, 120]);

  it("keys a plain ground and keeps the figure", () => {
    const { image, ground } = keyOut(onWhite());
    expect(ground).toEqual([255, 255, 255]);
    expect(image.data[3]).toBe(0);
    expect(image.data[(30 * 60 + 30) * 4 + 3]).toBe(255);
    expect(area(alphaMask(cutOut(onWhite())))).toBeGreaterThan(600);
  });

  it("picks a ground the figure does not use", () => {
    const pale = paint(createRaster(20, 20), { x: 0, y: 0, w: 20, h: 20 }, [250, 250, 250]);
    expect(pickGround(pale, "white")).not.toBe("white");
    const dark = paint(createRaster(20, 20), { x: 0, y: 0, w: 20, h: 20 }, [60, 20, 90]);
    expect(pickGround(dark, "white")).toBe("white");
  });
});

describe("face geometry", () => {
  it("measures in eye distances and crops around the figure", () => {
    expect(face.g).toBe(40);
    const crops = cropsFor({ x: 20, y: 20, w: 160, h: 600 }, face, 30);
    expect(crops.head.x + crops.head.w / 2).toBeCloseTo(face.mid.x, 0);
    expect(crops.body.y).toBeLessThan(face.chin.y);
    expect(crops.rear.y).toBeLessThan(30);
    expect(crops.rear.h / crops.rear.w).toBeLessThanOrEqual(2.11);
    const size = drawingSize(crops.rear);
    expect(size.width % 16).toBe(0);
    expect(size.height % 16).toBe(0);
  });

  it("takes the face above and inside the jaw", () => {
    const m = faceRegion(face, 200, 200);
    expect(m.data[40 * 200 + 100]).toBe(255);
    expect(m.data[140 * 200 + 100]).toBe(0);
    expect(m.data[118 * 200 + 40]).toBe(0);
  });
});

describe("registration", () => {
  it("recovers the shift and scale of a drawing with a score", () => {
    const art = createRaster(160, 160);
    paint(art, { x: 40, y: 40, w: 70, h: 6 }, [20, 20, 20]);
    paint(art, { x: 40, y: 46, w: 6, h: 60 }, [20, 20, 20]);
    disc(art, 95, 90, 18, [90, 30, 30]);
    paint(art, { x: 55, y: 120, w: 60, h: 4 }, [10, 60, 10]);
    const target = place(art, { scale: 1.03, dx: 5, dy: -4 }, 160, 160);
    const mask = rectMask(160, 160, { x: 20, y: 20, w: 120, h: 120 });
    const fit = register(art, target, mask, { scale: 1, dx: 0, dy: 0 }, { reach: 16, unit: 40 });
    expect(fit.score).toBeGreaterThan(0.85);
    // Where a point of the drawing lands matters, not the parameters themselves.
    expect(80 * fit.placement.scale + fit.placement.dx).toBeCloseTo(80 * 1.03 + 5, -0.3);
    expect(80 * fit.placement.scale + fit.placement.dy).toBeCloseTo(80 * 1.03 - 4, -0.3);
    const unrelated = disc(createRaster(160, 160), 30, 130, 10, [0, 0, 0]);
    expect(register(unrelated, target, mask, { scale: 1, dx: 0, dy: 0 }, { reach: 8, unit: 40 }).score).toBeLessThan(0.3);
  });
});

describe("seed choice", () => {
  const signs = (over: Partial<Signs>): Signs => ({ score: 0.8, colour: 10, leftover: 0, cut: 0, ...over });

  it("names what is wrong", () => {
    expect(faults(signs({}))).toEqual([]);
    expect(faults(signs({ score: 0.1, leftover: 0.5 }))).toHaveLength(2);
    expect(faults(signs({ change: 0.1 }), { ...LIMITS, change: 0.5 })).toHaveLength(1);
  });

  it("stops at the first good pair and keeps the best", async () => {
    const made: number[] = [];
    const run = (quality: Partial<Signs>[]) => {
      made.length = 0;
      return chooseSeed(async (seed) => {
        made.push(seed);
        return { seed, signs: signs(quality[seed - 1]), value: seed };
      });
    };
    expect((await run([{ score: 0.6 }, { score: 0.9 }, {}, {}])).chosen.seed).toBe(2);
    expect(made).toEqual([1, 2]);
    expect((await run([{ cut: 0.5 }, { leftover: 0.5 }, {}, {}])).chosen.seed).toBe(3);
    expect(made).toEqual([1, 2, 3]);
    const none = await run([{ score: 0.1 }, { score: 0.2 }, { score: 0.05 }, { score: 0.15 }]);
    expect(made).toEqual([1, 2, 3, 4]);
    expect(none.chosen.seed).toBe(2);
    expect(none.faults).not.toHaveLength(0);
  });
});

describe("assembly rules", () => {
  const blank = () => createRaster(200, 320);

  it("drops small islands and keeps the parts", () => {
    const r = paint(paint(blank(), { x: 20, y: 20, w: 50, h: 50 }, [1, 2, 3]), { x: 150, y: 150, w: 2, h: 2 }, [1, 2, 3]);
    expect(area(alphaMask(dropIslands(r, 40)))).toBe(2500);
  });

  it("takes one arm on each side", () => {
    const arms = paint(paint(blank(), { x: 30, y: 140, w: 25, h: 120 }, [200, 0, 0]), { x: 145, y: 140, w: 25, h: 120 }, [200, 0, 0]);
    paint(arms, { x: 95, y: 200, w: 10, h: 10 }, [200, 0, 0]);
    const sides = armMasks(arms, face);
    expect(maskBounds(sides.R!)).toEqual({ x: 30, y: 140, w: 25, h: 120 });
    expect(maskBounds(sides.L!)?.x).toBe(145);
  });

  it("takes the original's hair: locks over the body and back hair outside it, split with an overlap", () => {
    const hairColor: Rgb = [60, 20, 90];
    const cloth: Rgb = [220, 220, 230];
    // Body in the middle; a front lock lies over it and back hair hangs beside it.
    const body = paint(blank(), { x: 50, y: 110, w: 100, h: 190 }, cloth);
    const figure = paint(blank(), { x: 50, y: 110, w: 100, h: 190 }, cloth);
    paint(figure, { x: 40, y: 30, w: 120, h: 30 }, hairColor);
    paint(figure, { x: 60, y: 60, w: 12, h: 150 }, hairColor);
    paint(figure, { x: 25, y: 60, w: 20, h: 180 }, hairColor);
    const split = new Map([
      ["front hair", paint(paint(blank(), { x: 40, y: 30, w: 120, h: 30 }, hairColor), { x: 60, y: 60, w: 12, h: 70 }, hairColor)],
      ["back hair", paint(blank(), { x: 40, y: 40, w: 120, h: 90 }, hairColor)],
    ]);
    const input: AssembleInput = { figure, face, split, drawings: { body, bare: blank() } };
    const { front, rear } = hairMasks(input);
    const at = (m: { data: Uint8Array }, x: number, y: number) => m.data[y * 200 + x];
    // The lock continues below where the split stopped; the body's cloth is not hair.
    expect(at(front, 66, 200)).toBe(255);
    expect(at(front, 100, 200)).toBe(0);
    expect(at(rear, 35, 220)).toBe(255);
    expect(at(rear, 100, 200)).toBe(0);

    const layers = frontParts(input, front);
    expect(layers.map((l) => l.id).sort()).toContain("hair");
    const side = layers.find((l) => l.id.startsWith("hair_side"))!;
    const shared = alphaMask(layers.find((l) => l.id === "hair")!.image).data.filter((v, i) => v && side.image.data[i * 4 + 3] > 127);
    expect(shared.length).toBeGreaterThan(20);
  });
});

describe("master pixels at rest", () => {
  it("shows the original wherever it is visible and leaves hidden paint under it", () => {
    const skinColor: Rgb = [240, 210, 190];
    const image = (box: Rect, color: Rgb) => paint(createRaster(200, 320), box, color);
    const figure = paint(image({ x: 60, y: 40, w: 80, h: 100 }, skinColor), { x: 92, y: 104, w: 16, h: 3 }, [150, 60, 60]);
    // The drawings are off in colour, miss the mouth line and reach outside the figure.
    const layers = [
      { id: "hair_back", image: image({ x: 50, y: 30, w: 100, h: 130 }, [90, 40, 90]) },
      { id: "face", image: image({ x: 60, y: 40, w: 80, h: 100 }, [200, 180, 170]) },
      { id: "mouth_cavity", state: true, image: image({ x: 92, y: 104, w: 16, h: 8 }, [80, 20, 20]) },
    ];
    const bare = image({ x: 60, y: 40, w: 80, h: 100 }, skinColor);
    const out = restoreVisible(layers, { figure, face, bare, hair: createMask(200, 320), front: createMask(200, 320), colors: [] });
    expect(restDifference(out, figure, face).mean).toBe(0);
    const at = (id: string, x: number, y: number) => Array.from(out.find((l) => l.id === id)!.image.data.slice((y * 200 + x) * 4, (y * 200 + x) * 4 + 4));
    // The mouth line goes to its own layer; the face keeps its painted skin underneath.
    expect(at("mouth_closed", 100, 105)).toEqual([150, 60, 60, 255]);
    expect(at("face", 100, 105)).toEqual([200, 180, 170, 255]);
    expect(at("hair_back", 55, 150)[3]).toBe(0);
  });
});

describe("self check", () => {
  const image = (box: Rect, color: Rgb = [200, 180, 170]) => paint(createRaster(200, 320), box, color);

  it("reports missing states in plain Korean", () => {
    const found = selfCheck([{ id: "face", image: image({ x: 60, y: 40, w: 80, h: 80 }, [40, 40, 40]) }], face, ["팔 없음"]);
    const problems = found.filter((f) => f.level === "problem").map((f) => f.text);
    expect(problems.some((t) => t.includes("감은 눈"))).toBe(true);
    expect(problems.some((t) => t.includes("벌린 입"))).toBe(true);
    expect(found[0].text).toBe("팔 없음");
  });

  it("finds a ruler-straight cut end and a gap a turn would open", () => {
    const cut = [{ id: "hair", image: image({ x: 40, y: 40, w: 120, h: 100 }) }];
    expect(straightCut(cut, 0)).toBeGreaterThan(90);
    const lined = image({ x: 40, y: 40, w: 120, h: 100 }, [20, 20, 20]);
    expect(straightCut([{ id: "hair", image: lined }], 0)).toBe(0);

    // A face that only just covers a hole in the back hair uncovers it when it moves.
    const rear = image({ x: 30, y: 20, w: 140, h: 120 });
    for (let y = 50; y < 110; y++) for (let x = 60; x < 140; x++) rear.data[(y * 200 + x) * 4 + 3] = 0;
    const layers = [
      { id: "hair_back", image: rear },
      { id: "face", image: image({ x: 60, y: 50, w: 80, h: 60 }) },
    ];
    expect(turnGaps(layers, face, 0)).toBe(0);
    expect(turnGaps(layers, face, 1)).toBeGreaterThan(0.05);
    const whole = [{ id: "hair_back", image: drawOver(image({ x: 30, y: 20, w: 140, h: 120 }), createRaster(200, 320)) }, layers[1]];
    expect(turnGaps(whole, face, 1)).toBeLessThan(0.02);
  });
});
