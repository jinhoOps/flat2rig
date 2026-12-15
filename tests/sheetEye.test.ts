import { describe, expect, it } from "vitest";
import { betweenLids, hiddenIris, partLashes, settleLower, splitEye, underLid } from "../src/sheets/eye";
import { createRaster, type Raster } from "../src/sheets/raster";

const SIZE = 40;
function bars(...rows: [from: number, to: number, colour: number][]): Raster {
  const out = createRaster(SIZE, SIZE);
  for (const [from, to, colour] of rows)
    for (let y = from; y < to; y++) for (let x = 5; x < 35; x++) out.data.set([colour, colour, colour, 255], (y * SIZE + x) * 4);
  return out;
}
const pixel = (r: Raster, y: number) => [...r.data.subarray((y * SIZE + 20) * 4, (y * SIZE + 20) * 4 + 4)];

describe("the parts of one drawn eye", () => {
  it("fills an eye only strictly under its upper lash", () => {
    const lash = bars([8, 14, 10]);
    const filled = underLid(bars([14, 24, 90]), lash, 12, "darkest");
    expect(pixel(filled, 13)).toEqual([90, 90, 90, 255]);
    expect(pixel(filled, 9)[3]).toBe(255);
    expect(pixel(filled, 8)[3]).toBe(0);
    expect(pixel(filled, 7)[3]).toBe(0);
  });

  it("leaves what the drawing shows between an iris and the lash", () => {
    const iris = bars([17, 24, 90]);
    expect(underLid(iris, bars([8, 14, 10]), 12, "darkest")).toEqual(iris);
  });

  it("moves a lower lash to the lower edge of its eye and clears the eye below it", () => {
    const eye = bars([10, 30, 200]);
    const lower = settleLower(bars([20, 23, 60]), eye);
    expect(pixel(lower, 29)[3]).toBe(255);
    expect(pixel(lower, 21)[3]).toBe(0);
    const kept = betweenLids(bars([4, 36, 200]), bars([8, 10, 10]), bars([28, 30, 60]));
    expect([pixel(kept, 6)[3], pixel(kept, 20)[3], pixel(kept, 33)[3]]).toEqual([0, 255, 0]);
  });
});

/** An open eye as sheets draw it: lid crease, upper lash, white, iris and a lower lash below. */
function openEye(): Raster {
  const w = 120,
    out = createRaster(w, 80);
  const paint = (inside: (x: number, y: number) => boolean, colour: [number, number, number]) => {
    for (let y = 0; y < 80; y++) for (let x = 0; x < w; x++) if (inside(x, y)) out.data.set([...colour, 255], (y * w + x) * 4);
  };
  const oval = (rx: number, ry: number) => (x: number, y: number) => ((x - 60) / rx) ** 2 + ((y - 38) / ry) ** 2 <= 1;
  paint((x, y) => oval(48, 24)(x, y), [250, 250, 252]);
  paint((x, y) => oval(17, 20)(x, y), [70, 70, 170]);
  paint((x, y) => x >= 10 && x < 110 && y >= 12 && y < 24, [30, 20, 45]);
  paint((x, y) => x >= 30 && x < 90 && y >= 5 && y < 7, [200, 150, 150]);
  paint((x, y) => x >= 24 && x < 96 && y >= 62 && y < 65, [190, 130, 130]);
  return out;
}

describe("an open eye drawn with its lashes on", () => {
  const eye = openEye();
  const at = (r: Raster, x: number, y: number) => r.data[(y * r.width + x) * 4 + 3];
  const parted = partLashes(eye, eye)!;

  it("gives the upper lash all that lies above its lower edge, the lid fold too", () => {
    expect(at(parted.upper, 50, 5)).toBe(255);
    expect(at(parted.upper, 20, 18)).toBe(255);
    expect(at(parted.upper, 60, 38)).toBe(0);
    expect(at(parted.eye, 50, 5)).toBe(0);
  });

  it("fills the iris behind the lash in one tone, round as the iris is", () => {
    const iris = createRaster(120, 80);
    for (let y = 24; y < 58; y++) for (let x = 45; x < 76; x++) iris.data.set(x < 60 ? [40, 40, 90, 255] : [70, 70, 170, 255], (y * 120 + x) * 4);
    const whole = hiddenIris(iris, parted.disc!, parted.upper);
    expect([...whole.data.subarray((20 * 120 + 52) * 4, (20 * 120 + 52) * 4 + 4)]).toEqual([...whole.data.subarray((20 * 120 + 68) * 4, (20 * 120 + 68) * 4 + 4)]);
    expect(at(whole, 60, 20)).toBe(255);
    expect(at(whole, 90, 20)).toBe(0);
    expect(at(whole, 60, 10)).toBe(0);
  });

  it("finds the iris and the lower lash, with nothing of the eye under that lash", () => {
    expect(parted.disc!.data[38 * 120 + 60]).toBeGreaterThan(0);
    expect(parted.disc!.data[38 * 120 + 90]).toBe(0);
    expect(at(parted.lower!, 40, 63)).toBe(255);
    expect(at(parted.lower!, 60, 50)).toBe(0);
    expect(at(parted.eye, 40, 70)).toBe(0);
  });
});

describe("the white an iris is clipped to", () => {
  it("loses the narrow corner towards the nose and keeps the rest", () => {
    // A wide eye whose last four columns narrow to a thin spike on the inner side.
    const eye = createRaster(60, 30);
    for (let x = 6; x < 56; x++) for (let y = 4; y < 26; y++) eye.data.set([250, 250, 252, 255], (y * 60 + x) * 4);
    for (let x = 2; x < 6; x++) for (let y = 14; y < 16; y++) eye.data.set([250, 250, 252, 255], (y * 60 + x) * 4);
    const alphaAt = (r: Raster, x: number, y: number) => r.data[(y * 60 + x) * 4 + 3];
    const [whiteRight] = splitEye(eye, { white: "w", iris: "i" }, undefined, "left");
    expect(alphaAt(whiteRight.image, 3, 15)).toBe(0);
    expect(alphaAt(whiteRight.image, 30, 15)).toBe(255);
    expect(alphaAt(whiteRight.image, 55, 15)).toBe(255);
  });
});
