/**
 * Clean-room Physics3 12-channel multi-pendulum secondary motion engine.
 */
import {
  clampNumber,
  MultiPendulumChain,
  type PendulumChainState,
} from "./bezierWarp";
import {
  createZeroPhysicsOutputs,
  DEFAULT_STUDIO_PHYSICS_CONFIG,
  type StudioParameters,
  type StudioPhysicsConfig,
  type StudioPhysicsOutputs,
} from "./types";

export interface StudioPhysicsSnapshot {
  chains: Record<string, PendulumChainState>;
  prev: {
    angleX: number;
    angleY: number;
    angleZ: number;
    bodyAngleX: number;
    bodyAngleZ: number;
    eyeBallX: number;
    eyeBallY: number;
    eyeOpenAvg: number;
    breath: number;
  };
}

export class StudioPhysicsEngine {
  private readonly hairFrontChain = new MultiPendulumChain([
    { length: 0.78, reaction: 0.92, damping: 6.4, stiffness: 52, scale: 1.0 },
  ]);

  private readonly hairSideChain = new MultiPendulumChain([
    { length: 0.95, reaction: 1.0, damping: 5.5, stiffness: 46, scale: 0.85 },
    { length: 1.25, reaction: 1.15, damping: 4.4, stiffness: 36, scale: 1.15 },
  ]);

  private readonly hairBackChain = new MultiPendulumChain([
    { length: 1.15, reaction: 0.92, damping: 5.0, stiffness: 38, scale: 0.85 },
    { length: 1.45, reaction: 1.1, damping: 4.0, stiffness: 30, scale: 1.15 },
  ]);

  private readonly ahogeChain = new MultiPendulumChain([
    { length: 0.65, reaction: 1.4, damping: 3.6, stiffness: 68, scale: 1.15 },
  ]);

  private readonly earBounceChain = new MultiPendulumChain([
    { length: 0.6, reaction: 1.2, damping: 5.4, stiffness: 86, scale: 1.0 },
  ]);

  private readonly eyeJellyXChain = new MultiPendulumChain([
    { length: 0.55, reaction: 1.35, damping: 4.2, stiffness: 95, scale: 1.0 },
  ]);

  private readonly eyeJellyYChain = new MultiPendulumChain([
    { length: 0.55, reaction: 1.45, damping: 4.0, stiffness: 98, scale: 1.0 },
  ]);

  private readonly lashWiggleChain = new MultiPendulumChain([
    { length: 0.45, reaction: 1.45, damping: 5.8, stiffness: 120, scale: 1.0 },
  ]);

  private readonly skirtChain = new MultiPendulumChain([
    { length: 1.05, reaction: 0.85, damping: 5.2, stiffness: 40, scale: 0.8 },
    { length: 1.35, reaction: 1.05, damping: 4.1, stiffness: 32, scale: 1.1 },
  ]);

  private readonly ribbonChain = new MultiPendulumChain([
    { length: 0.72, reaction: 1.15, damping: 4.3, stiffness: 48, scale: 0.9 },
    { length: 0.95, reaction: 1.3, damping: 3.6, stiffness: 36, scale: 1.2 },
  ]);

  private readonly armChain = new MultiPendulumChain([
    { length: 1.1, reaction: 0.85, damping: 5.8, stiffness: 44, scale: 1.0 },
  ]);

  private readonly bustXChain = new MultiPendulumChain([
    { length: 0.58, reaction: 1.15, damping: 4.6, stiffness: 88, scale: 1.0 },
  ]);

  private readonly bustYChain = new MultiPendulumChain([
    { length: 0.58, reaction: 1.25, damping: 4.4, stiffness: 92, scale: 1.0 },
  ]);

  private prev = {
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    bodyAngleX: 0,
    bodyAngleZ: 0,
    eyeBallX: 0,
    eyeBallY: 0,
    eyeOpenAvg: 1,
    breath: 0,
  };

  step(
    params: StudioParameters,
    dt: number,
    configPatch?: Partial<StudioPhysicsConfig>,
  ): StudioPhysicsOutputs {
    const cfg: StudioPhysicsConfig = {
      ...DEFAULT_STUDIO_PHYSICS_CONFIG,
      ...configPatch,
    };
    if (!cfg.enabled || cfg.intensity <= 0 || !Number.isFinite(dt) || dt <= 0) {
      return createZeroPhysicsOutputs();
    }

    const stepDt = clampNumber(dt, 1e-4, 0.05);
    const invDt = 1 / Math.max(stepDt, 1 / 60);
    const intensity = clampNumber(cfg.intensity, 0, 2.5);
    const wind = clampNumber(cfg.windX, -2, 2) * 14 * intensity;
    const gravity = clampNumber(cfg.gravityY, 0, 2.5);

    const eyeOpenAvg = (params.eyeLOpen + params.eyeROpen) * 0.5;
    const dHeadX = (params.angleX - this.prev.angleX) / 30;
    const dHeadY = (params.angleY - this.prev.angleY) / 30;
    const dHeadZ = (params.angleZ - this.prev.angleZ) / 30;
    const dBodyX = (params.bodyAngleX - this.prev.bodyAngleX) / 10;
    const dBodyZ = (params.bodyAngleZ - this.prev.bodyAngleZ) / 10;
    const dGazeX = params.eyeBallX - this.prev.eyeBallX;
    const dGazeY = params.eyeBallY - this.prev.eyeBallY;
    const dEyeOpen = eyeOpenAvg - this.prev.eyeOpenAvg;
    const dBreath = params.breath - this.prev.breath;

    this.prev = {
      angleX: params.angleX,
      angleY: params.angleY,
      angleZ: params.angleZ,
      bodyAngleX: params.bodyAngleX,
      bodyAngleZ: params.bodyAngleZ,
      eyeBallX: params.eyeBallX,
      eyeBallY: params.eyeBallY,
      eyeOpenAvg,
      breath: params.breath,
    };

    const headLateralDrive =
      clampNumber((dHeadX * 0.75 + dHeadZ * 0.65) * invDt * 0.45, -40, 40) * intensity +
      (params.angleZ / 30) * 8 * intensity;
    const bodyLateralDrive =
      clampNumber((dBodyX * 0.7 + dBodyZ * 0.75) * invDt * 0.4, -40, 40) * intensity +
      (params.bodyAngleZ / 10) * 6 * intensity;

    this.hairFrontChain.step(headLateralDrive * 0.9, stepDt, gravity, wind);
    this.hairSideChain.step(headLateralDrive + bodyLateralDrive * 0.35, stepDt, gravity, wind);
    this.hairBackChain.step(headLateralDrive * 0.8 + bodyLateralDrive * 0.65, stepDt, gravity, wind);
    this.ahogeChain.step(
      headLateralDrive * 1.15 - clampNumber(dHeadY * invDt * 0.3, -25, 25) * intensity,
      stepDt,
      gravity,
      wind * 1.1,
    );
    this.earBounceChain.step(
      headLateralDrive * 0.85 - clampNumber(dHeadY * invDt * 0.45, -30, 30) * intensity,
      stepDt,
      gravity,
      wind * 0.4,
    );

    this.eyeJellyXChain.step(
      clampNumber((dGazeX * 1.2 + dHeadX * 0.35) * invDt * 0.45, -35, 35) * intensity,
      stepDt,
      gravity,
      0,
    );
    this.eyeJellyYChain.step(
      clampNumber((dGazeY * 1.2 + dHeadY * 0.35 + dEyeOpen * 0.85) * invDt * 0.45, -35, 35) * intensity,
      stepDt,
      gravity,
      0,
    );
    this.lashWiggleChain.step(
      clampNumber(dEyeOpen * invDt * 0.55, -40, 40) * intensity,
      stepDt,
      gravity,
      0,
    );

    this.skirtChain.step(bodyLateralDrive, stepDt, gravity, wind * 0.8);
    this.ribbonChain.step(bodyLateralDrive * 1.1 + headLateralDrive * 0.2, stepDt, gravity, wind);
    this.armChain.step(bodyLateralDrive * 0.85, stepDt, gravity, wind * 0.25);

    this.bustXChain.step(
      clampNumber((dBodyX + dBodyZ * 0.6) * invDt * 0.5, -35, 35) * intensity,
      stepDt,
      gravity,
      0,
    );
    this.bustYChain.step(
      clampNumber((dBreath * 1.1 + dHeadY * 0.2) * invDt * 0.55, -35, 35) * intensity,
      stepDt,
      gravity,
      0,
    );

    return {
      hairFront: this.hairFrontChain.getOutput(0),
      hairSideMid: this.hairSideChain.getOutput(0),
      hairSideTip: this.hairSideChain.getOutput(1),
      hairBackMid: this.hairBackChain.getOutput(0),
      hairBackTip: this.hairBackChain.getOutput(1),
      ahoge: this.ahogeChain.getOutput(0),
      earBounce: this.earBounceChain.getOutput(0),
      eyeJellyX: this.eyeJellyXChain.getOutput(0),
      eyeJellyY: this.eyeJellyYChain.getOutput(0),
      lashWiggle: this.lashWiggleChain.getOutput(0),
      skirtMid: this.skirtChain.getOutput(0),
      skirtTip: this.skirtChain.getOutput(1),
      ribbonMid: this.ribbonChain.getOutput(0),
      ribbonTip: this.ribbonChain.getOutput(1),
      armSway: this.armChain.getOutput(0),
      bustX: this.bustXChain.getOutput(0),
      bustY: this.bustYChain.getOutput(0),
    };
  }

  reset(): void {
    this.hairFrontChain.reset();
    this.hairSideChain.reset();
    this.hairBackChain.reset();
    this.ahogeChain.reset();
    this.earBounceChain.reset();
    this.eyeJellyXChain.reset();
    this.eyeJellyYChain.reset();
    this.lashWiggleChain.reset();
    this.skirtChain.reset();
    this.ribbonChain.reset();
    this.armChain.reset();
    this.bustXChain.reset();
    this.bustYChain.reset();
    this.prev = {
      angleX: 0,
      angleY: 0,
      angleZ: 0,
      bodyAngleX: 0,
      bodyAngleZ: 0,
      eyeBallX: 0,
      eyeBallY: 0,
      eyeOpenAvg: 1,
      breath: 0,
    };
  }

  getSnapshot(): StudioPhysicsSnapshot {
    return {
      chains: {
        hairFront: this.hairFrontChain.getState(),
        hairSide: this.hairSideChain.getState(),
        hairBack: this.hairBackChain.getState(),
        ahoge: this.ahogeChain.getState(),
        earBounce: this.earBounceChain.getState(),
        eyeJellyX: this.eyeJellyXChain.getState(),
        eyeJellyY: this.eyeJellyYChain.getState(),
        lashWiggle: this.lashWiggleChain.getState(),
        skirt: this.skirtChain.getState(),
        ribbon: this.ribbonChain.getState(),
        arm: this.armChain.getState(),
        bustX: this.bustXChain.getState(),
        bustY: this.bustYChain.getState(),
      },
      prev: { ...this.prev },
    };
  }

  loadSnapshot(snap: StudioPhysicsSnapshot): void {
    const map: Record<string, MultiPendulumChain> = {
      hairFront: this.hairFrontChain,
      hairSide: this.hairSideChain,
      hairBack: this.hairBackChain,
      ahoge: this.ahogeChain,
      earBounce: this.earBounceChain,
      eyeJellyX: this.eyeJellyXChain,
      eyeJellyY: this.eyeJellyYChain,
      lashWiggle: this.lashWiggleChain,
      skirt: this.skirtChain,
      ribbon: this.ribbonChain,
      arm: this.armChain,
      bustX: this.bustXChain,
      bustY: this.bustYChain,
    };
    for (const [k, chain] of Object.entries(map)) {
      const state = snap.chains[k];
      if (state) chain.setState(state);
      else chain.reset();
    }
    this.prev = { ...snap.prev };
  }
}
