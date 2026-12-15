import { describe, expect, it } from "vitest";
import { replaceFromBoxes } from "../src/sheets/boxes";
import { faceFrom, type Face, type FaceDetection } from "../src/sheets/face";
import { dropIslands } from "../src/sheets/layers";
import { keyFlat, keyLocal } from "../src/sheets/matte";
import { capTurn, TURN } from "../src/sheets/pack";
import { splitMouth, splitPair } from "../src/sheets/parts";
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
  maskFrom,
  place,
  polygonMask,
  rectMask,
  subtract,
  type Raster,
  type Rect,
  type Rgb,
} from "../src/sheets/raster";
import { register } from "../src/sheets/register";
import { selfCheck, straightCut, tears, turnGaps, turnSigns } from "../src/sheets/selfcheck";
import { warpOnto } from "../src/sheets/warp";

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

describe("face geometry", () => {
  it("measures in eye distances", () => {
    expect(face.g).toBe(40);
  });
});

describe("islands", () => {
  it("drops small islands and keeps the parts", () => {
    const r = paint(paint(createRaster(200, 320), { x: 20, y: 20, w: 50, h: 50 }, [1, 2, 3]), { x: 150, y: 150, w: 2, h: 2 }, [1, 2, 3]);
    expect(area(alphaMask(dropIslands(r, 40)))).toBe(2500);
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

describe("cutting", () => {
  const SKIN: Rgb = [250, 225, 210];
  const ground = (w: number, h: number, color: Rgb = SKIN) => paint(createRaster(w, h), { x: 0, y: 0, w, h }, color);
  const alphaAt = (r: Raster, x: number, y: number) => r.data[(y * r.width + x) * 4 + 3];

  it("clears a key colour everywhere and white only from the edge", () => {
    const green = disc(ground(40, 40, [0, 255, 0]), 20, 20, 12, [120, 60, 60]);
    disc(green, 20, 20, 4, [0, 255, 0]);
    const keyed = keyFlat(green, [0, 255, 0]);
    expect([alphaAt(keyed, 1, 1), alphaAt(keyed, 20, 20), alphaAt(keyed, 20, 12)]).toEqual([0, 0, 255]);
    const eye = disc(disc(ground(40, 40, [255, 255, 255]), 20, 20, 12, [40, 40, 90]), 20, 20, 5, [255, 255, 255]);
    const white = keyFlat(eye, [255, 255, 255]);
    expect([alphaAt(white, 1, 1), alphaAt(white, 20, 20)]).toEqual([0, 255]);
  });

  it("lifts a line off skin without its halo, and leaves what belongs to a neighbour", () => {
    const box = ground(60, 40);
    paint(box, { x: 15, y: 18, w: 30, h: 3 }, [60, 30, 40]);
    paint(box, { x: 15, y: 17, w: 30, h: 1 }, [255, 232, 218]);
    paint(box, { x: 0, y: 4, w: 12, h: 3 }, [60, 30, 40]);
    const lifted = keyLocal(box);
    expect(alphaAt(lifted, 30, 19)).toBe(255);
    expect(alphaAt(lifted, 30, 17)).toBeLessThan(60);
    expect(alphaAt(lifted, 30, 30)).toBe(0);
    expect(alphaAt(lifted, 4, 5)).toBe(0);
  });

  it("splits a pair at the widest gap", () => {
    const pair = paint(paint(createRaster(100, 20), { x: 5, y: 5, w: 30, h: 6 }, [1, 2, 3]), { x: 60, y: 5, w: 30, h: 6 }, [1, 2, 3]);
    const halves = splitPair(pair)!;
    expect(halves.map((h) => h.bounds.x)).toEqual([5, 60]);
    expect(splitPair(paint(createRaster(20, 20), { x: 5, y: 5, w: 6, h: 6 }, [1, 2, 3]))).toBeUndefined();
  });

  /** A half-round open mouth: dark line, white teeth on top, a pale tongue below. */
  function mouth(r: Raster, cx: number, top: number) {
    const bowl = (rx: number, ry: number, color: Rgb) => {
      for (let y = top; y <= top + ry; y++)
        for (let x = cx - rx; x <= cx + rx; x++)
          if (((x - cx) / rx) ** 2 + ((y - top) / ry) ** 2 <= 1) r.data.set([...color, 255], (y * r.width + x) * 4);
    };
    bowl(34, 30, [60, 25, 35]);
    bowl(31, 27, [150, 70, 80]);
    paint(r, { x: cx - 20, y: top + 2, w: 40, h: 6 }, [252, 250, 250]);
    paint(r, { x: cx - 12, y: top + 17, w: 24, h: 8 }, [235, 150, 150]);
    return r;
  }

  it("tells a mouth's teeth, tongue, lip line and inside apart", () => {
    const drawn = mouth(ground(90, 50), 45, 8);
    const split = splitMouth(keyLocal(drawn), drawn)!;
    const bounds = (r: Raster) => maskBounds(alphaMask(r, 127))!;
    expect(bounds(split.teeth!).y).toBeLessThan(bounds(split.tongue!).y);
    expect(area(alphaMask(split.teeth!, 127))).toBeGreaterThan(150);
    expect(alphaMask(split.teeth!, 127).data[(12 * 90 + 45)]).toBe(255);
    expect(alphaMask(split.lip, 127).data[(25 * 90 + 45)]).toBe(0);
    expect(bounds(split.lip).w).toBeGreaterThan(60);
  });

  it("replaces boxed parts where the old ones were, to the eye distance", () => {
    const sheet = ground(400, 300);
    for (const x of [60, 260]) paint(sheet, { x, y: 60, w: 80, h: 8 }, [60, 30, 40]);
    mouth(sheet, 200, 180);
    const old = (x: number, y: number) => ({ bounds: { x, y, w: 20, h: 6 } });
    const character = {
      eyeL: { x: 130, y: 50 },
      eyeR: { x: 70, y: 50 },
      parts: new Map([
        ["eye_R_closed", old(60, 50)],
        ["eye_L_closed", old(120, 50)],
        ["eye_R_sclera", { bounds: { x: 60, y: 40, w: 20, h: 20 } }],
        ["mouth_closed", old(90, 80)],
      ]),
    };
    // Boxes as a hand draws them: close around the drawing.
    const { parts, perUnit } = replaceFromBoxes(
      sheet,
      [
        { kind: "eyes_smile", rect: { x: 56, y: 56, w: 288, h: 16 } },
        { kind: "mouth_talk", rect: { x: 164, y: 178, w: 72, h: 34 } },
      ],
      character,
    );
    const centre = (id: string) => {
      const b = parts.get(id)!.bounds;
      return [b.x + b.w / 2, b.y + b.h / 2];
    };
    // 200 px between the drawn eyes against 60 units.
    expect(perUnit).toBeCloseTo(200 / 60, 1);
    expect(centre("eye_R_closed")[0]).toBeCloseTo(70, 0);
    // With an open eye to measure, the smile sits 30 % of its height under the lid line; without, where the old one was.
    expect(centre("eye_R_closed")[1]).toBeCloseTo(46, 0);
    expect(centre("eye_L_closed")[1]).toBeCloseTo(53, 0);
    expect(centre("eye_L_closed")[0]).toBeCloseTo(130, 0);
    const lip = parts.get("mouth_lip_open")!.bounds,
      teeth = parts.get("mouth_teeth")!.bounds;
    expect(lip.x + lip.w / 2).toBeCloseTo(100, 0);
    expect(lip.w).toBeCloseTo(69 / perUnit, 0);
    // Teeth keep their own place inside the mouth.
    expect(teeth.y - lip.y).toBeLessThan(1.5);
    expect(teeth.h).toBeLessThan(lip.h / 2);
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

describe("head turn", () => {
  const rigFile = (rig: object) => [{ path: "f/model/rig.json", bytes: new TextEncoder().encode(JSON.stringify(rig)) }];
  const strength = (files: { bytes: Uint8Array }[]) => JSON.parse(new TextDecoder().decode(files[0].bytes)).head9Axis.parallaxScale;

  it("caps the pack's turn without raising a softer one", () => {
    expect(strength(capTurn(rigFile({}), TURN.full))).toBe(TURN.full);
    expect(strength(capTurn(rigFile({ head9Axis: { version: 1, parallaxScale: 0.2 } }), TURN.full))).toBe(0.2);
  });

  it("finds the tear a turn opens and passes a whole drawing", () => {
    const image = (box: Rect) => paint(createRaster(200, 320), box, [200, 180, 170]);
    const rear = image({ x: 30, y: 20, w: 140, h: 120 });
    for (let y = 50; y < 110; y++) for (let x = 60; x < 140; x++) rear.data[(y * 200 + x) * 4 + 3] = 0;
    const front = { id: "face", image: image({ x: 60, y: 50, w: 80, h: 60 }) };
    expect(tears(turnSigns([{ id: "hair_back", image: rear }, front], face, 0.5))).toBe(true);
    expect(tears(turnSigns([{ id: "hair_back", image: image({ x: 30, y: 20, w: 140, h: 120 }) }, front], face, 0.5))).toBe(false);
  });
});

describe("master lines", () => {
  it("warps a drawing that sits beside the original onto its lines", { timeout: 30000 }, () => {
    const g = 90;
    const picture = (shift: number) => {
      const r = paint(createRaster(360, 360), { x: 20, y: 20, w: 320, h: 320 }, [220, 220, 225]);
      for (let k = 0; k < 8; k++) paint(r, { x: 50 + k * 34 + shift, y: 40 + (k % 3) * 20, w: 4, h: 240 }, [40, 30, 50]);
      for (let k = 0; k < 7; k++) paint(r, { x: 40 + shift, y: 70 + k * 36, w: 280, h: 3 }, [40, 30, 50]);
      return r;
    };
    const warped = warpOnto(picture(4), picture(0), maskFrom(360, 360, () => true), g);
    const dark = (r: Raster, x: number, y: number) => r.data[(y * 360 + x) * 4] < 130;
    let off = 0;
    for (let x = 80; x < 280; x++) if (dark(warped, x, 200) !== dark(picture(0), x, 200)) off++;
    expect(off).toBeLessThan(12);
  });

});
