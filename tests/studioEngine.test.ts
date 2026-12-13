import { describe, expect, it } from "vitest";
import {
  bernstein3,
  CANONICAL_47_PARTS,
  createDefaultStudioParams,
  createGridMesh,
  createIdentitySurfaceOffsets,
  createZeroPhysicsOutputs,
  deformStudioPartMesh,
  deriveStudioPivotsFromLandmarks,
  evalCubicBezier1D,
  evalCubicBezierSurfaceDelta,
  evalNeckPoint,
  computeLiveHeadPivot,
  fillHairWaveSurface,
  MultiPendulumChain,
  resolveStudioCapabilities,
  resolveStudioRole,
  StudioPhysicsEngine,
  StudioWebGL2Renderer,
} from "../src/studio";
import { createPhysicsState, evaluateRigFrame } from "../src/rig/evaluate";
import { loadProject, saveProject } from "../src/io";
import { defaultLandmarks } from "../src/engine";
import { PART_DEFS, createDefaultProjectRigState, type Project } from "../src/types";

describe("studio bezierWarp & MultiPendulumChain", () => {
  it("satisfies Bernstein partition of unity, identity, corner interpolation, and hair root lock", () => {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const sum = bernstein3(0, t) + bernstein3(1, t) + bernstein3(2, t) + bernstein3(3, t);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-6);
    }

    expect(evalCubicBezier1D(2, 4, 6, 8, 0.5)).toBeCloseTo(5, 5);

    const out: [number, number] = [0, 0];
    const idOffsets = createIdentitySurfaceOffsets();
    evalCubicBezierSurfaceDelta(idOffsets, 0.37, 0.81, out);
    expect(out[0]).toBe(0);
    expect(out[1]).toBe(0);

    // Constant displacement across all 16 control points -> exact displacement everywhere
    const constOffsets = createIdentitySurfaceOffsets();
    for (let k = 0; k < 16; k++) {
      constOffsets[k * 2] = 7.5;
      constOffsets[k * 2 + 1] = -3.25;
    }
    evalCubicBezierSurfaceDelta(constOffsets, 0.42, 0.67, out);
    expect(out[0]).toBeCloseTo(7.5, 5);
    expect(out[1]).toBeCloseTo(-3.25, 5);

    // Corner interpolation check
    const cornerOffsets = createIdentitySurfaceOffsets();
    cornerOffsets[0] = 1; cornerOffsets[1] = 2; // (0,0)
    cornerOffsets[6] = 3; cornerOffsets[7] = 4; // (3,0)
    cornerOffsets[24] = 5; cornerOffsets[25] = 6; // (0,3)
    cornerOffsets[30] = 7; cornerOffsets[31] = 8; // (3,3)
    evalCubicBezierSurfaceDelta(cornerOffsets, 0, 0, out);
    expect(out).toEqual([1, 2]);
    evalCubicBezierSurfaceDelta(cornerOffsets, 1, 0, out);
    expect(out).toEqual([3, 4]);
    evalCubicBezierSurfaceDelta(cornerOffsets, 0, 1, out);
    expect(out).toEqual([5, 6]);
    evalCubicBezierSurfaceDelta(cornerOffsets, 1, 1, out);
    expect(out).toEqual([7, 8]);

    // Hair wave locks top row (v=0) and moves tip row (v=1)
    const hairOffsets = createIdentitySurfaceOffsets();
    fillHairWaveSurface(hairOffsets, 0.4, 0.9, 0.2, 20);
    evalCubicBezierSurfaceDelta(hairOffsets, 0.5, 0, out);
    expect(out[0]).toBe(0);
    expect(out[1]).toBe(0);
    evalCubicBezierSurfaceDelta(hairOffsets, 0.5, 1, out);
    expect(Math.abs(out[0])).toBeGreaterThan(10);
  });

  it("creates structured grid meshes and simulates damped MultiPendulumChain safely", () => {
    const grid = createGridMesh({ x: 10, y: 20, w: 100, h: 80 }, 4, 3);
    expect(grid.vertexCount).toBe(20);
    expect(grid.indices.length).toBe(4 * 3 * 6);
    expect(grid.restXY[0]).toBe(10);
    expect(grid.restXY[1]).toBe(20);
    expect(grid.restXY[(grid.vertexCount - 1) * 2]).toBe(110);
    expect(grid.restXY[(grid.vertexCount - 1) * 2 + 1]).toBe(100);

    const chain = new MultiPendulumChain([
      { length: 0.9, reaction: 1.0, damping: 5.0, stiffness: 45, scale: 0.8 },
      { length: 1.2, reaction: 1.2, damping: 4.0, stiffness: 35, scale: 1.1 },
    ]);

    // Impulse causes non-zero motion and distinct link outputs (phase lag)
    chain.step(30, 1 / 60);
    chain.step(30, 1 / 60);
    const mid1 = chain.getOutput(0);
    const tip1 = chain.getOutput(1);
    expect(Math.abs(mid1)).toBeGreaterThan(0.01);
    expect(tip1).not.toBe(mid1);

    // Zero acceleration + zero wind decays exponentially
    for (let i = 0; i < 180; i++) {
      chain.step(0, 1 / 60);
    }
    expect(Math.abs(chain.getOutput(0))).toBeLessThan(0.02);
    expect(Math.abs(chain.getOutput(1))).toBeLessThan(0.02);

    // Extreme dt and NaN safety
    chain.step(Number.NaN, 10);
    expect(Number.isFinite(chain.getOutput(0))).toBe(true);
    expect(Number.isFinite(chain.getOutput(1))).toBe(true);
  });
});

describe("studio 12-channel Physics3 engine", () => {
  it("stays zero at rest, reacts to impulses and wind, and round-trips snapshots", () => {
    const engine = new StudioPhysicsEngine();
    const rest = createDefaultStudioParams();
    const restOut = engine.step(rest, 1 / 60);
    expect(restOut).toEqual(createZeroPhysicsOutputs());

    // Head + body + gaze + blink + breath impulse drives all 12+ channels
    const moved = {
      ...rest,
      angleX: 25,
      angleY: 14,
      angleZ: 12,
      bodyAngleX: 6,
      bodyAngleZ: 8,
      eyeBallX: 0.8,
      eyeBallY: -0.6,
      eyeLOpen: 0.1,
      eyeROpen: 0.1,
      breath: 0.9,
    };
    const out1 = engine.step(moved, 1 / 60);
    expect(Math.abs(out1.hairFront)).toBeGreaterThan(0);
    expect(Math.abs(out1.hairSideTip)).toBeGreaterThan(0);
    expect(Math.abs(out1.hairBackTip)).toBeGreaterThan(0);
    expect(Math.abs(out1.ahoge)).toBeGreaterThan(0);
    expect(Math.abs(out1.earBounce)).toBeGreaterThan(0);
    expect(Math.abs(out1.eyeJellyX)).toBeGreaterThan(0);
    expect(Math.abs(out1.eyeJellyY)).toBeGreaterThan(0);
    expect(Math.abs(out1.lashWiggle)).toBeGreaterThan(0);
    expect(Math.abs(out1.skirtTip)).toBeGreaterThan(0);
    expect(Math.abs(out1.ribbonTip)).toBeGreaterThan(0);
    expect(Math.abs(out1.armSway)).toBeGreaterThan(0);
    expect(Math.abs(out1.bustX)).toBeGreaterThan(0);
    expect(Math.abs(out1.bustY)).toBeGreaterThan(0);

    // Snapshot fidelity
    const snap = engine.getSnapshot();
    const clone = new StudioPhysicsEngine();
    clone.loadSnapshot(snap);
    const nextA = engine.step(moved, 1 / 60);
    const nextB = clone.step(moved, 1 / 60);
    expect(nextA).toEqual(nextB);

    // Wind bias
    engine.reset();
    let windOut = createZeroPhysicsOutputs();
    for (let i = 0; i < 30; i++) {
      windOut = engine.step(rest, 1 / 60, { windX: 1.0, intensity: 1.2 });
    }
    expect(windOut.hairFront).toBeGreaterThan(0.05);
    expect(windOut.hairBackTip).toBeGreaterThan(0.05);

    engine.reset();
    expect(engine.step(rest, 1 / 60)).toEqual(createZeroPhysicsOutputs());
  });
});

describe("studio 47-part hierarchy & legacy mapping", () => {
  it("defines 47 monotonic parts with valid clip targets, character-relative L/R, and legacy mapping", () => {
    expect(CANONICAL_47_PARTS.length).toBe(47);
    const byId = new Map(CANONICAL_47_PARTS.map((p) => [p.id, p]));
    expect(byId.size).toBe(47);

    for (let i = 0; i < CANONICAL_47_PARTS.length; i++) {
      const part = CANONICAL_47_PARTS[i];
      expect(part.zIndex).toBe(i);
      if (part.clipBy) {
        const target = byId.get(part.clipBy);
        expect(target).toBeDefined();
        expect(target!.zIndex).toBeLessThan(part.zIndex);
      }
    }

    // Legacy 18-part and dynamic hair role bridge
    expect(resolveStudioRole("eyeL_white")).toBe("eye_sclera_L");
    expect(resolveStudioRole("eyeR_iris")).toBe("eye_iris_R");
    expect(resolveStudioRole("hair_front_2")).toBe("bangs");
    expect(resolveStudioRole("hair_side_L_3")).toBe("side_hair_L");
    expect(resolveStudioRole("mouth_inner")).toBe("mouth_cavity");
    expect(resolveStudioRole("face")).toBe("face_base");
    expect(resolveStudioRole("clothes")).toBe("jacket_torso");
    expect(resolveStudioRole("neck")).toBe("body_inner");
    expect(resolveStudioRole("acc_glasses")).toBe("glasses");

    // Character-relative landmarks (L = screen right, R = screen left)
    const lm = defaultLandmarks(864, 1152);
    const pivots = deriveStudioPivotsFromLandmarks(lm, 864, 1152);
    expect(pivots.eyeLCenter[0]).toBeGreaterThan(pivots.eyeRCenter[0]);

    // Capabilities tier detection
    const legacyCap = resolveStudioCapabilities(PART_DEFS.map(([id]) => id));
    expect(legacyCap.tier).toBe("legacy18");
    const fullCap = resolveStudioCapabilities(CANONICAL_47_PARTS.map((p) => p.id));
    expect(fullCap.tier).toBe("full47");
    expect(fullCap.hasDualHighlights).toBe(true);
    expect(fullCap.hasClosedEyes).toBe(true);
    expect(fullCap.hasMultiLayerMouth).toBe(true);
  });
});

describe("studio Body->Neck->Head deformer", () => {
  const W = 864;
  const H = 1152;
  const lm = defaultLandmarks(W, H);
  const pivots = deriveStudioPivotsFromLandmarks(lm, W, H);

  it("matches rest coordinates exactly when parameters and physics are neutral", () => {
    const grid = createGridMesh({ x: 260, y: 120, w: 344, h: 420 }, 6, 6);
    const outXY = new Float32Array(grid.vertexCount * 2);
    deformStudioPartMesh(
      { role: "face_base" },
      grid,
      pivots,
      createDefaultStudioParams(),
      createZeroPhysicsOutputs(),
      W,
      H,
      outXY,
    );
    for (let i = 0; i < outXY.length; i++) {
      expect(Math.abs(outXY[i] - grid.restXY[i])).toBeLessThan(1e-4);
    }
  });

  it("keeps Body->Neck->Head attached, avoids diagonal eye shear, locks hair roots, and preserves parallax", () => {
    const params = {
      ...createDefaultStudioParams(),
      angleX: 30,
      angleY: 25,
      angleZ: 18,
      bodyAngleX: -8,
      bodyAngleZ: 12,
    };
    const livePivot = computeLiveHeadPivot(pivots, params, W, H);
    const neckTop: [number, number] = [0, 0];
    evalNeckPoint(pivots.headPivot[0], pivots.headPivot[1], pivots, params, W, H, neckTop);
    expect(Math.hypot(neckTop[0] - livePivot[0], neckTop[1] - livePivot[1])).toBeLessThan(1e-4);

    // Body inner vertex located exactly at headPivot lands identically at liveHeadPivot
    const neckGrid = createGridMesh(
      { x: pivots.headPivot[0], y: pivots.headPivot[1], w: 20, h: 80 },
      1,
      2,
    );
    const neckOut = new Float32Array(neckGrid.vertexCount * 2);
    deformStudioPartMesh(
      { role: "body_inner" },
      neckGrid,
      pivots,
      params,
      createZeroPhysicsOutputs(),
      W,
      H,
      neckOut,
    );
    expect(Math.hypot(neckOut[0] - livePivot[0], neckOut[1] - livePivot[1])).toBeLessThan(1e-4);

    // Zero AngleX*AngleY diagonal eye shear: horizontal eye row stays level when AngleZ=0
    const noRollParams = { ...params, angleZ: 0 };
    const eyeGrid = createGridMesh(
      { x: pivots.eyeLCenter[0] - 40, y: pivots.eyeLCenter[1], w: 80, h: 30 },
      2,
      2,
    );
    const eyeOut = new Float32Array(eyeGrid.vertexCount * 2);
    deformStudioPartMesh(
      { role: "eye_sclera_L" },
      eyeGrid,
      pivots,
      noRollParams,
      createZeroPhysicsOutputs(),
      W,
      H,
      eyeOut,
    );
    // Vertex 0 (top-left of eye) and vertex 2 (top-right of eye) share identical deformed Y
    expect(Math.abs(eyeOut[1] - eyeOut[5])).toBeLessThan(1e-4);

    // Hair root lock vs tip sway at neutral head pose
    const swayParams = { ...createDefaultStudioParams(), hairBack: 0.8 };
    const hairGrid = createGridMesh({ x: 200, y: 100, w: 460, h: 700 }, 2, 2);
    const hairOut = new Float32Array(hairGrid.vertexCount * 2);
    deformStudioPartMesh(
      { role: "back_hair" },
      hairGrid,
      pivots,
      swayParams,
      { ...createZeroPhysicsOutputs(), hairBackMid: 0.4, hairBackTip: 0.9 },
      W,
      H,
      hairOut,
    );
    // Top row (v=0) untouched; bottom tip row (v=1) shifted horizontally
    expect(Math.abs(hairOut[0] - hairGrid.restXY[0])).toBeLessThan(1e-4);
    expect(Math.abs(hairOut[1] - hairGrid.restXY[1])).toBeLessThan(1e-4);
    const bottomLeftIdx = 2 * 3; // row 2, col 0
    expect(Math.abs(hairOut[bottomLeftIdx * 2] - hairGrid.restXY[bottomLeftIdx * 2])).toBeGreaterThan(8);

    // Parallax order on yaw: nose > face_base > ear
    const yawParams = { ...createDefaultStudioParams(), angleX: 30 };
    const centerPt = { x: pivots.headPivot[0] - 5, y: pivots.headPivot[1] - 5, w: 10, h: 10 };
    const pGrid = createGridMesh(centerPt, 1, 1);
    const noseOut = new Float32Array(pGrid.vertexCount * 2);
    const faceOut = new Float32Array(pGrid.vertexCount * 2);
    const earOut = new Float32Array(pGrid.vertexCount * 2);
    deformStudioPartMesh({ role: "nose" }, pGrid, pivots, yawParams, createZeroPhysicsOutputs(), W, H, noseOut);
    deformStudioPartMesh({ role: "face_base" }, pGrid, pivots, yawParams, createZeroPhysicsOutputs(), W, H, faceOut);
    deformStudioPartMesh({ role: "ear_L" }, pGrid, pivots, yawParams, createZeroPhysicsOutputs(), W, H, earOut);
    expect(noseOut[0] - pGrid.restXY[0]).toBeGreaterThan(faceOut[0] - pGrid.restXY[0]);
    expect(faceOut[0] - pGrid.restXY[0]).toBeGreaterThan(earOut[0] - pGrid.restXY[0]);
  });
});

describe("flat2rig Phase 1 live integration", () => {
  it("drives multi-channel Physics3 inside evaluateRigFrame and preserves PlaybackSettings in .flat2rig", async () => {
    const W = 128;
    const H = 128;
    const lm = defaultLandmarks(W, H);
    const parts = PART_DEFS.map(([id, name, group, color], i) => ({
      id,
      name,
      group,
      color,
      visible: true,
      status: "approved" as const,
      mask: new Uint8Array(W * H),
      compositeOrder: i,
    }));
    const rigState = createDefaultProjectRigState("ld");
    rigState.playback.physicsEnabled = true;
    rigState.playback.physicsIntensity = 1.4;
    rigState.playback.physicsWind = 0.5;
    rigState.playback.bangsShadow = true;
    rigState.playback.bangsThrough = true;

    const png1x1 =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const project: Project = {
      schemaVersion: 3,
      name: "studio-test",
      width: W,
      height: H,
      originalWidth: W,
      originalHeight: H,
      source: png1x1,
      original: png1x1,
      landmarks: lm,
      parts,
      revision: 1,
      provider: "test",
      ...rigState,
      createdAt: "2026-12-13T00:00:00Z",
    };

    // Save -> Load round-trip preserves new studio physics & effect flags
    const saved = await saveProject(project, { version: 3 });
    const reloaded = loadProject(saved);
    expect(reloaded.playback.physicsEnabled).toBe(true);
    expect(reloaded.playback.physicsIntensity).toBe(1.4);
    expect(reloaded.playback.physicsWind).toBe(0.5);
    expect(reloaded.playback.bangsShadow).toBe(true);
    expect(reloaded.playback.bangsThrough).toBe(true);

    // Out-of-range physicsIntensity is explicitly rejected on load
    const badProject: Project = {
      ...project,
      playback: { ...project.playback, physicsIntensity: 9.9 },
    };
    const badBytes = await saveProject(badProject, { version: 3 });
    expect(() => loadProject(badBytes)).toThrow(/물리/);

    // Live playback drives independent multi-chain physics outputs
    let state = createPhysicsState();
    let f = evaluateRigFrame({
      project: reloaded,
      timeSec: 0.05,
      playing: true,
      physicsState: state,
    });
    state = f.nextPhysicsState;
    for (let t = 0.1; t <= 0.6; t += 0.05) {
      f = evaluateRigFrame({
        project: reloaded,
        timeSec: t,
        playing: true,
        physicsState: state,
      });
      state = f.nextPhysicsState;
    }
    expect(f.physicsOutputs).toBeDefined();
    expect(Math.abs(f.parameters.hair)).toBeGreaterThan(0.01);
    expect(f.physicsOutputs!.hairSideTip).not.toBe(f.physicsOutputs!.hairBackTip);

    // Pause resets physics cleanly
    const paused = evaluateRigFrame({
      project: reloaded,
      timeSec: 0.6,
      playing: false,
      physicsState: state,
    });
    expect(paused.nextPhysicsState.position).toBe(0);
    expect(paused.nextPhysicsState.velocity).toBe(0);
    expect(paused.physicsOutputs).toEqual(createZeroPhysicsOutputs());

    // Safe Node null fallback for StudioWebGL2Renderer
    expect(StudioWebGL2Renderer.create(128, 128)).toBeNull();
  });
});
