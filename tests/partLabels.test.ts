import { describe, expect, it } from "vitest";
import { expandTarget, mappingTargetOptions } from "../src/psdLayers";
import { partLabel } from "../src/types";

describe("part names on screen", () => {
  it("has a Korean name for every part the mapping offers", () => {
    const unnamed = mappingTargetOptions()
      .flatMap(expandTarget)
      .filter((id) => !/[가-힣]/.test(partLabel(id)));
    expect(unnamed).toEqual([]);
  });

  it("translates a part still named after its id, and keeps any other name", () => {
    expect(partLabel("eyeL_crease", "eyeL_crease")).toBe("쌍꺼풀 L");
    expect(partLabel("eyeL_crease", "eyeL_crease (뒤)")).toBe("쌍꺼풀 L (뒤)");
    expect(partLabel("eyeL_crease", "내 속눈썹")).toBe("내 속눈썹");
    expect(partLabel("hat_back", "hat_back")).toMatch(/[가-힣]/);
  });
});
