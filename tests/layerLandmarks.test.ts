import { describe, expect, it } from "vitest";
import { applyAnalysisResponse } from "../src/app/landmarks";
import { landmarkIssues } from "../src/engine-pack/issues";
import { faceFromLayers, landmarksFromLayers, type LandmarkLayer } from "../src/layerLandmarks";
import type { Project } from "../src/types";
import type { FaceAnalysisResponse } from "../src/native";

/** A solid rectangle [x0, x1) × [y0, y1) as a part. */
function rect(id: string, x0: number, y0: number, x1: number, y1: number, alpha = 255): LandmarkLayer {
  const width = x1 - x0,
    height = y1 - y0;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = alpha;
  return { id, rgba, left: x0, top: y0, width, height };
}

// Eyes 40 apart at y 100, chin at 140, a hood far above the skull.
const EYES = [rect("eyeR_iris", 75, 95, 85, 105), rect("eyeL_iris", 115, 95, 125, 105)];
const FACE = rect("face", 60, 40, 140, 140);

describe("landmarks from PSD layers", () => {
  it("reads the eyes, mouth and chin, and keeps the crown at the skull under a tall hood", () => {
    const read = landmarksFromLayers([...EYES, FACE, rect("mouth_all", 92, 120, 108, 126), rect("hair_back", 40, 0, 160, 120)])!;
    expect(read.landmarks.eyeL).toEqual({ x: 120, y: 100 });
    expect(read.landmarks.eyeR).toEqual({ x: 80, y: 100 });
    expect(read.landmarks.mouth).toEqual({ x: 100, y: 123 });
    expect(read.landmarks.chin).toEqual({ x: 100, y: 140 });
    expect(read.landmarks.crown).toEqual({ x: 100, y: 40 });
    expect(Object.values(read.provenance)).toEqual(["layer", "layer", "layer", "layer", "layer"]);
  });

  it("works from a face and eyes alone, and says the mouth was worked out", () => {
    const read = landmarksFromLayers([...EYES, FACE])!;
    expect(read.landmarks.chin).toEqual({ x: 100, y: 140 });
    expect(read.landmarks.mouth.y).toBeGreaterThan(100);
    expect(read.landmarks.mouth.y).toBeLessThan(140);
    expect(read.provenance.mouth).toBe("estimated");
    expect(read.provenance.chin).toBe("layer");
  });

  it("does not take a face painted down to the chest for the chin", () => {
    const read = landmarksFromLayers([...EYES, rect("face", 60, 40, 140, 260), rect("mouth_all", 92, 120, 108, 126)])!;
    expect(read.landmarks.chin.y).toBeLessThan(160);
    expect(read.provenance.chin).toBe("estimated");
  });

  it("ignores faint specks and gives up without two eyes", () => {
    const speck = rect("eyeL_iris", 190, 10, 192, 12, 20);
    expect(landmarksFromLayers([...EYES, speck, FACE])!.landmarks.eyeL).toEqual({ x: 120, y: 100 });
    expect(landmarksFromLayers([EYES[0], FACE])).toBeNull();
  });

  it("lets a detector replace only what the layers and the user did not place", () => {
    const read = landmarksFromLayers([...EYES, FACE])!;
    const project = { landmarks: read.landmarks, landmarkProvenance: { ...read.provenance, chin: "manual" } } as unknown as Project;
    const far = { x: 1, y: 2 };
    const found = {
      rigLandmarks: { eyeL: far, eyeR: far, mouth: far, chin: far, crown: far },
      candidates: [],
      points28: [],
    } as unknown as FaceAnalysisResponse;
    const next = applyAnalysisResponse(project, found, true);
    expect(next.landmarks.eyeL).toEqual(read.landmarks.eyeL);
    expect(next.landmarks.chin).toEqual(read.landmarks.chin);
    expect(next.landmarks.mouth).toEqual(far);
    expect(next.landmarkProvenance!.mouth).toBe("model");
  });

  it("raises no temporary-position note", () => {
    const read = landmarksFromLayers([...EYES, FACE])!;
    expect(landmarkIssues({ landmarks: read.landmarks, landmarkProvenance: read.provenance })).toEqual([]);
    expect(faceFromLayers(read.provenance)).toBe(false);
  });
});
