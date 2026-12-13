import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { strFromU8, unzipSync } from "fflate";
import {
  analyzeStudioRigQa,
  buildExp3Json,
  buildStudioRigManifest,
  computeCursorFollowOffsets,
  computeRearHairCoverage,
  computeRmsVolume,
  deriveStudioPivotsFromProject,
  estimateMouthFromAudio,
  exportStudioPackZip,
  mapBlendshapesToParameters,
  matrixToEulerDeg,
  OneEuroFilter,
} from "../src/studio";
import { defaultLandmarks } from "../src/engine";
import { loadProject, saveProject } from "../src/io";
import { mappingTargetOptions } from "../src/psdLayers";
import { targetGroup } from "../src/workspace/workflow";
import {
  createDefaultProjectRigState,
  PART_DEFS,
  type Landmark28Point,
  type Part,
  type Project,
} from "../src/types";
import LandingApp from "../src/landing/LandingApp";

function makePart(id: string, w: number, h: number, mask?: Uint8Array, fillMask?: Uint8Array): Part {
  return {
    id,
    name: id,
    group: "g",
    color: "#2456d6",
    visible: true,
    status: "approved",
    mask: mask ?? new Uint8Array(w * h),
    ...(fillMask ? { fillMask } : {}),
  };
}

function makeProject(w = 64, h = 64, extraParts: Part[] = []): Project {
  const png1x1 =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const parts =
    extraParts.length > 0
      ? extraParts
      : PART_DEFS.map(([id, name, group, color], idx) => ({
          id,
          name,
          group,
          color,
          visible: true,
          status: "approved" as const,
          mask: new Uint8Array(w * h),
          compositeOrder: idx,
        }));
  return {
    schemaVersion: 3,
    name: "phase2-5-test",
    width: w,
    height: h,
    originalWidth: w,
    originalHeight: h,
    source: png1x1,
    original: png1x1,
    landmarks: defaultLandmarks(w, h),
    parts,
    revision: 1,
    provider: "test",
    ...createDefaultProjectRigState("ld"),
    createdAt: "2026-12-13T00:00:00Z",
  };
}

describe("Phase 2: 47-part authoring, pivots, QA, and manifest export", () => {
  it("computes rear-hair behind-face coverage status accurately", () => {
    const w = 16;
    const h = 16;
    const faceMask = new Uint8Array(w * h);
    faceMask.fill(255, 0, 100);

    const noHair = computeRearHairCoverage([makePart("face", w, h, faceMask)], w, h);
    expect(noHair.status).toBe("missing");
    expect(noHair.facePixels).toBe(100);

    const lowHairFill = new Uint8Array(w * h);
    lowHairFill.fill(255, 0, 20);
    const warnCov = computeRearHairCoverage(
      [makePart("face", w, h, faceMask), makePart("hair_back", w, h, new Uint8Array(w * h), lowHairFill)],
      w,
      h,
    );
    expect(warnCov.status).toBe("warn");
    expect(warnCov.coverageRatio).toBeCloseTo(0.2, 4);

    const fullHairFill = new Uint8Array(w * h);
    fullHairFill.fill(255, 0, 90);
    const okCov = computeRearHairCoverage(
      [makePart("face", w, h, faceMask), makePart("hair_back", w, h, new Uint8Array(w * h), fullHairFill)],
      w,
      h,
    );
    expect(okCov.status).toBe("ok");
    expect(okCov.coverageRatio).toBeCloseTo(0.9, 4);
  });

  it("refines pivots from 28-pt HRNet landmarks and honors manual studioPivots override", () => {
    const proj = makeProject(200, 300);
    const pts: Landmark28Point[] = Array.from({ length: 28 }, (_, i) => ({
      index: i,
      x: 100,
      y: 120,
      score: 0.9,
    }));
    // viewer left eyeR (11..16) at x=75, viewer right eyeL (17..22) at x=125, mouth (24..27) at (100, 160), chin (2) at (100, 195)
    for (let i = 11; i <= 16; i++) { pts[i].x = 75; pts[i].y = 110; }
    for (let i = 17; i <= 22; i++) { pts[i].x = 125; pts[i].y = 110; }
    for (let i = 24; i <= 27; i++) { pts[i].x = 100; pts[i].y = 160; }
    pts[2].x = 100;
    pts[2].y = 195;
    proj.landmarks28 = pts;

    const refined = deriveStudioPivotsFromProject(proj);
    expect(refined.eyeRCenter).toEqual([75, 110]);
    expect(refined.eyeLCenter).toEqual([125, 110]);
    expect(refined.mouthCenter).toEqual([100, 160]);
    expect(refined.eyeLCenter[0]).toBeGreaterThan(refined.eyeRCenter[0]);

    // Manual override takes priority
    proj.rigProfile.studioPivots = {
      headPivot: [99, 188],
      neckPivot: [99, 233],
      eyeLCenter: [130, 112],
      eyeRCenter: [70, 112],
      mouthCenter: [99, 158],
    };
    const manual = deriveStudioPivotsFromProject(proj);
    expect(manual.headPivot).toEqual([99, 188]);
  });

  it("analyzes rig QA, exports studio pack ZIP (.exp3.json + rig.json), and round-trips studioPivots", async () => {
    const proj = makeProject(64, 64);
    proj.rigProfile.studioPivots = {
      headPivot: [32, 30],
      neckPivot: [32, 42],
      eyeLCenter: [40, 20],
      eyeRCenter: [24, 20],
      mouthCenter: [32, 27],
    };

    const qa = analyzeStudioRigQa(proj);
    expect(qa.capabilities.tier).toBe("legacy18");
    expect(qa.score).toBeGreaterThanOrEqual(0);
    expect(qa.score).toBeLessThanOrEqual(100);

    const manifest = buildStudioRigManifest(proj);
    expect(manifest.schema).toBe(2);
    expect(manifest.parts.length).toBe(proj.parts.length);

    const happyExp = proj.expressions.find((e) => e.id === "happy") ?? proj.expressions[0];
    const exp3 = buildExp3Json(happyExp, proj.rigProfile.neutralParameters);
    expect(exp3.Type).toBe("Live2D Expression");
    expect(exp3.Parameters.length).toBeGreaterThan(0);

    const zipBytes = await exportStudioPackZip(proj);
    const unzipped = unzipSync(zipBytes);
    expect(unzipped["rig.json"]).toBeDefined();
    expect(unzipped["qa-report.json"]).toBeDefined();
    expect(unzipped["README-studio.txt"]).toBeDefined();
    expect(strFromU8(unzipped["README-studio.txt"])).toContain("MIT");
    expect(unzipped[`expressions/${happyExp.id}.exp3.json`]).toBeDefined();

    // Round-trip RigProfile.studioPivots through .flat2rig
    const saved = await saveProject(proj, { version: 3 });
    const reloaded = loadProject(saved);
    expect(reloaded.rigProfile.studioPivots).toEqual(proj.rigProfile.studioPivots);

    // Reject corrupt studioPivots
    const corrupt = {
      ...proj,
      rigProfile: {
        ...proj.rigProfile,
        studioPivots: { ...proj.rigProfile.studioPivots, headPivot: [Number.NaN, 0] as [number, number] },
      },
    };
    const corruptBytes = await saveProject(corrupt, { version: 3 });
    expect(() => loadProject(corruptBytes)).toThrow(/피벗/);

    // Extended 47-part PSD target options & grouping
    const targets = mappingTargetOptions();
    expect(targets).toContain("eyeL_highlight_main");
    expect(targets).toContain("mouth_tongue");
    expect(targets).toContain("ahoge");
    expect(targetGroup("ear_L")).toBe("얼굴");
    expect(targetGroup("ahoge")).toBe("머리카락");
    expect(targetGroup("skirt")).toBe("몸 · 의상");
  });
});

describe("Phase 3: One-Euro filter, audio lip-sync, and local privacy tracking", () => {
  it("smooths jittery inputs with OneEuroFilter while tracking impulses and resetting cleanly", () => {
    const f = new OneEuroFilter({ minCutoff: 1.0, beta: 0.05, dCutoff: 1.0 });
    const jitter = [0.2, -0.2, 0.2, -0.2, 0.2, -0.2];
    const outs = jitter.map((v, i) => f.filter(v, (i + 1) * (1 / 60)));
    const maxFiltered = Math.max(...outs.slice(1).map((v) => Math.abs(v)));
    expect(maxFiltered).toBeLessThan(0.2);

    // Step impulse ramps smoothly toward 1.0
    let val = 0;
    for (let i = 1; i <= 20; i++) {
      val = f.filter(1.0, 0.2 + i * (1 / 60));
    }
    expect(val).toBeGreaterThan(0.75);

    f.reset();
    expect(f.filter(0.5, 0.1)).toBe(0.5);
  });

  it("estimates mouth openness and spectral shape from audio while gating silence", () => {
    const silence = new Float32Array(256);
    const zeroBins = new Uint8Array(128);
    expect(computeRmsVolume(silence)).toBe(0);
    const silentEst = estimateMouthFromAudio(silence, zeroBins, 48000, 256);
    expect(silentEst.mouthOpen).toBe(0);
    expect(silentEst.vowelHint).toBe("rest");

    const voice = new Float32Array(256);
    for (let i = 0; i < voice.length; i++) voice[i] = Math.sin(i * 0.25) * 0.3;
    const bins = new Uint8Array(128);
    // Boost high-band (~2400Hz) over low-band to simulate brighter I/E mouth shape
    bins[13] = 240;
    bins[14] = 220;
    const brightEst = estimateMouthFromAudio(voice, bins, 48000, 256);
    expect(brightEst.mouthOpen).toBeGreaterThan(0.3);
    expect(brightEst.mouthForm).toBeGreaterThan(0.2);
  });

  it("maps cursor follow, Euler matrices, and ARKit blendshapes with character-relative L/R", () => {
    const rightCursor = computeCursorFollowOffsets(1, -1, 1);
    expect(rightCursor.angleX!).toBeGreaterThan(15);
    expect(rightCursor.eyeBallX!).toBeGreaterThan(0.5);
    expect(rightCursor.angleY!).toBeGreaterThan(10);

    const idEuler = matrixToEulerDeg([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(idEuler).toEqual({ pitch: 0, yaw: 0, roll: 0 });

    // Selfie mirror=true: eyeBlinkRight closes eyeL (screen right) while leaving eyeR open
    const mirrored = mapBlendshapesToParameters(
      { eyeBlinkRight: 0.9, eyeBlinkLeft: 0.0, jawOpen: 0.5, mouthSmileLeft: 0.8 },
      { pitch: 10, yaw: 15, roll: 5 },
      true,
      1,
    );
    expect(mirrored.eyeL!).toBeLessThan(-0.7);
    expect(mirrored.eyeR!).toBe(0);
    expect(mirrored.angleX!).toBeLessThan(0);
    expect(mirrored.mouth!).toBeGreaterThan(0.4);

    // Non-mirrored maps eyeBlinkLeft directly to eyeL
    const direct = mapBlendshapesToParameters(
      { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.0 },
      { pitch: 0, yaw: 15, roll: 0 },
      false,
      1,
    );
    expect(direct.eyeL!).toBeLessThan(-0.7);
    expect(direct.eyeR!).toBe(0);
    expect(direct.angleX!).toBeGreaterThan(0);
  });
});

describe("Phase 5: Daylight Acrylic landing page smoke check", () => {
  it("renders LandingApp cleanly without runtime errors or external copyrighted character links", () => {
    const html = renderToStaticMarkup(<LandingApp />);
    expect(html).toContain("flat");
    expect(html).toContain("StudioPhysicsEngine");
    expect(html).toContain("MIT License");
    expect(html).toContain("./studio.html");
    expect(html).not.toContain("langcore-live2d-studio.togetherconsider");
  });
});
