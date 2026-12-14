import { describe, expect, it } from "vitest";
import { betweenLids, settleLower, underLid } from "../src/sheets/eye";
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
