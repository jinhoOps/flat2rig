import { describe, expect, it } from "vitest";
import { expandTarget, mappingTargetOptions } from "../src/psdLayers";
import { partLabel } from "../src/types";
import { statusLabel, unsureParts } from "../src/workspace/layers";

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

describe("확인 필요", () => {
  it("is kept for parts the import had to guess at", () => {
    const unsure = unsureParts({
      mappings: [
        { path: "/눈/속눈썹", target: "eye{S}_upper", include: true, source: "group" },
        { path: "/얼굴", target: "face", include: true, source: "name" },
        { path: "/홍조", target: "blush", include: true, blend: "normal", source: "name" },
      ],
      interleaved: [{ id: "neck", between: ["카라"] }],
    });
    expect([...unsure].sort()).toEqual(["blush", "eyeL_upper", "eyeR_upper", "neck"]);
    expect(statusLabel("draft", true)).toBe("초안");
    expect(statusLabel("draft")).toBe("확인 필요");
    expect(statusLabel("approved", true)).toBe("확인됨");
  });
});
