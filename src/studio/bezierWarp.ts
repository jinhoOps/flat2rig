/**
 * Clean-room mathematical primitives for 4×4 cubic Bézier surface FFD,
 * 1D cubic Bézier curves, structured grid meshes, and multi-link damped pendulums.
 */

export function clampNumber(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

/** Standard cubic Bernstein basis polynomial B_{i,3}(t) for i ∈ {0, 1, 2, 3}. */
export function bernstein3(i: 0 | 1 | 2 | 3, t: number): number {
  const u = clampNumber(t, 0, 1);
  const s = 1 - u;
  switch (i) {
    case 0:
      return s * s * s;
    case 1:
      return 3 * s * s * u;
    case 2:
      return 3 * s * u * u;
    case 3:
      return u * u * u;
  }
}

/** Evaluates a 1D scalar cubic Bézier curve at parameter t ∈ [0, 1]. */
export function evalCubicBezier1D(
  p0: number,
  p1: number,
  p2: number,
  p3: number,
  t: number,
): number {
  const u = clampNumber(t, 0, 1);
  const s = 1 - u;
  const s2 = s * s;
  const u2 = u * u;
  return s2 * s * p0 + 3 * s2 * u * p1 + 3 * s * u2 * p2 + u2 * u * p3;
}

/**
 * Allocates a zeroed 4×4 (16 control points × 2 floats = 32 floats) delta lattice.
 * Control point index is `(j * 4 + i) * 2` where `i` is X (0..3) and `j` is Y (0..3).
 */
export function createIdentitySurfaceOffsets(): Float32Array {
  return new Float32Array(32);
}

/**
 * Evaluates a 4×4 cubic Bézier displacement field at normalized `(u, v) ∈ [0, 1]^2`
 * and writes `(dx, dy)` into `out` without heap allocation.
 */
export function evalCubicBezierSurfaceDelta(
  offsets: Float32Array,
  u: number,
  v: number,
  out: [number, number],
): void {
  const cu = clampNumber(u, 0, 1);
  const cv = clampNumber(v, 0, 1);
  const su = 1 - cu;
  const sv = 1 - cv;

  const bu0 = su * su * su;
  const bu1 = 3 * su * su * cu;
  const bu2 = 3 * su * cu * cu;
  const bu3 = cu * cu * cu;

  const bv0 = sv * sv * sv;
  const bv1 = 3 * sv * sv * cv;
  const bv2 = 3 * sv * cv * cv;
  const bv3 = cv * cv * cv;

  const bu = [bu0, bu1, bu2, bu3];
  const bv = [bv0, bv1, bv2, bv3];

  let dx = 0;
  let dy = 0;
  for (let j = 0; j < 4; j++) {
    const wy = bv[j];
    const rowOff = j * 8;
    for (let i = 0; i < 4; i++) {
      const w = bu[i] * wy;
      const idx = rowOff + i * 2;
      dx += offsets[idx] * w;
      dy += offsets[idx + 1] * w;
    }
  }
  out[0] = dx;
  out[1] = dy;
}

/**
 * Populates a 4×4 surface offset lattice for cheek puff, jaw drop, and yaw contour shaping
 * on `face_base`. Forehead anchor row (`j=0`) remains fixed.
 */
export function fillCheekJawSurface(
  out: Float32Array,
  cheekPuff: number,
  mouthOpenY: number,
  angleX: number,
  scale: number,
): void {
  out.fill(0);
  const puff = clampNumber(cheekPuff, -0.5, 1.5) * scale;
  const open = clampNumber(mouthOpenY, 0, 1.4) * scale;
  const yaw = clampNumber(angleX / 30, -1, 1) * scale;

  // Row j = 1 (upper cheek)
  out[8 + 0] = -puff * 0.22;
  out[8 + 6] = puff * 0.22;

  // Row j = 2 (mid-lower cheek)
  out[16 + 0] = -puff * 0.52 + yaw * 0.12;
  out[16 + 1] = puff * 0.08;
  out[16 + 2] = -puff * 0.12;
  out[16 + 4] = puff * 0.12;
  out[16 + 6] = puff * 0.52 + yaw * 0.12;
  out[16 + 7] = puff * 0.08;

  // Row j = 3 (chin & lower jaw drop)
  out[24 + 0] = -puff * 0.18 + yaw * 0.16;
  out[24 + 1] = open * 0.14;
  out[24 + 2] = yaw * 0.22;
  out[24 + 3] = open * 0.34;
  out[24 + 4] = yaw * 0.22;
  out[24 + 5] = open * 0.34;
  out[24 + 6] = puff * 0.18 + yaw * 0.16;
  out[24 + 7] = open * 0.14;
}

/**
 * Populates a 4×4 surface offset lattice for root-locked S-wave hair sway.
 * Top row (`j = 0`) is strictly zero so crown/scalp roots never detach.
 */
export function fillHairWaveSurface(
  out: Float32Array,
  midSway: number,
  tipSway: number,
  gravityLift: number,
  scale: number,
): void {
  out.fill(0);
  const mid = midSway * scale;
  const tip = tipSway * scale;
  const lift = gravityLift * scale;

  for (let i = 0; i < 4; i++) {
    const edgeBoost = i === 0 || i === 3 ? 1.08 : 0.96;

    // Row j = 1: gentle root-adjacent bend
    out[8 + i * 2] = mid * 0.42 * edgeBoost;
    out[8 + i * 2 + 1] = lift * 0.25;

    // Row j = 2: primary mid-strand wave
    out[16 + i * 2] = (mid * 0.85 + tip * 0.15) * edgeBoost;
    out[16 + i * 2 + 1] = lift * 0.65 - Math.abs(mid) * 0.08;

    // Row j = 3: trailing tip whip
    out[24 + i * 2] = tip * edgeBoost;
    out[24 + i * 2 + 1] = lift - Math.abs(tip) * 0.14;
  }
}

export interface GridMeshBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GridMesh {
  readonly cols: number;
  readonly rows: number;
  readonly vertexCount: number;
  readonly bounds: GridMeshBounds;
  readonly restXY: Float32Array;
  readonly uv: Float32Array;
  readonly localUV: Float32Array;
  readonly indices: Uint16Array;
}

/**
 * Creates a triangulated structured grid mesh over `bounds` with `(cols + 1) * (rows + 1)` vertices.
 */
export function createGridMesh(
  bounds: GridMeshBounds,
  cols: number,
  rows: number,
  texSize?: { width: number; height: number },
): GridMesh {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const w = Math.max(1, bounds.w);
  const h = Math.max(1, bounds.h);
  const vertexCount = (c + 1) * (r + 1);
  if (vertexCount > 65535) {
    throw new Error(`Grid mesh vertex count (${vertexCount}) exceeds Uint16 index limit`);
  }

  const restXY = new Float32Array(vertexCount * 2);
  const uv = new Float32Array(vertexCount * 2);
  const localUV = new Float32Array(vertexCount * 2);
  const texW = texSize && texSize.width > 0 ? texSize.width : 0;
  const texH = texSize && texSize.height > 0 ? texSize.height : 0;

  let vIdx = 0;
  for (let row = 0; row <= r; row++) {
    const v = row / r;
    const py = bounds.y + v * h;
    for (let col = 0; col <= c; col++) {
      const u = col / c;
      const px = bounds.x + u * w;
      const off = vIdx * 2;
      restXY[off] = px;
      restXY[off + 1] = py;
      localUV[off] = u;
      localUV[off + 1] = v;
      uv[off] = texW > 0 ? px / texW : u;
      uv[off + 1] = texH > 0 ? py / texH : v;
      vIdx++;
    }
  }

  const indices = new Uint16Array(c * r * 6);
  const stride = c + 1;
  let iIdx = 0;
  for (let row = 0; row < r; row++) {
    for (let col = 0; col < c; col++) {
      const tl = row * stride + col;
      const tr = tl + 1;
      const bl = tl + stride;
      const br = bl + 1;
      indices[iIdx++] = tl;
      indices[iIdx++] = bl;
      indices[iIdx++] = tr;
      indices[iIdx++] = tr;
      indices[iIdx++] = bl;
      indices[iIdx++] = br;
    }
  }

  return {
    cols: c,
    rows: r,
    vertexCount,
    bounds: { x: bounds.x, y: bounds.y, w, h },
    restXY,
    uv,
    localUV,
    indices,
  };
}

export interface PendulumLinkSpec {
  readonly length: number;
  readonly reaction: number;
  readonly damping: number;
  readonly stiffness: number;
  readonly scale: number;
  readonly maxAngle?: number;
}

export interface PendulumChainState {
  angles: number[];
  velocities: number[];
}

/**
 * Coupled multi-link damped spring-pendulum ODE chain integrated with sub-stepped
 * semi-implicit Euler integration for frame-rate-independent secondary motion.
 */
export class MultiPendulumChain {
  private readonly specs: readonly PendulumLinkSpec[];
  private readonly angles: Float64Array;
  private readonly velocities: Float64Array;

  constructor(specs: readonly PendulumLinkSpec[]) {
    if (specs.length === 0) {
      throw new Error("MultiPendulumChain requires at least one link specification");
    }
    this.specs = specs;
    this.angles = new Float64Array(specs.length);
    this.velocities = new Float64Array(specs.length);
  }

  step(inputAccel: number, dt: number, gravityScale = 1, wind = 0): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const safeAccel = Number.isFinite(inputAccel) ? clampNumber(inputAccel, -500, 500) : 0;
    const safeWind = Number.isFinite(wind) ? clampNumber(wind, -20, 20) : 0;
    const safeGravity = Number.isFinite(gravityScale) ? clampNumber(gravityScale, 0, 3) : 1;

    const totalDt = Math.min(dt, 0.05);
    const maxSubStep = 1 / 120;
    const steps = Math.max(1, Math.ceil(totalDt / maxSubStep));
    const h = totalDt / steps;

    for (let s = 0; s < steps; s++) {
      let prevAccel = safeAccel;
      let prevVel = 0;
      let prevAngle = 0;

      for (let i = 0; i < this.specs.length; i++) {
        const spec = this.specs[i];
        const effLen = Math.max(0.25, spec.length);
        const angle = this.angles[i];
        const vel = this.velocities[i];
        const maxAngle = spec.maxAngle ?? 1.5;

        const springRestoring = -spec.stiffness * (1 + 0.12 * safeGravity) * angle;
        const dampingTorque = -spec.damping * vel;
        const parentCoupling =
          i === 0
            ? 0
            : (prevAngle - angle) * spec.stiffness * 0.32 - prevVel * 0.9;
        const drive =
          (prevAccel * spec.reaction + safeWind * spec.reaction * 0.55) / effLen;

        const angularAccel = springRestoring + dampingTorque + parentCoupling + drive;
        let nextVel = clampNumber(vel + angularAccel * h, -28, 28);
        let nextAngle = angle + nextVel * h;

        if (nextAngle > maxAngle) {
          nextAngle = maxAngle;
          if (nextVel > 0) nextVel = 0;
        } else if (nextAngle < -maxAngle) {
          nextAngle = -maxAngle;
          if (nextVel < 0) nextVel = 0;
        }

        this.angles[i] = nextAngle;
        this.velocities[i] = nextVel;

        prevAccel = angularAccel;
        prevVel = nextVel;
        prevAngle = nextAngle;
      }
    }
  }

  getOutput(index = 0): number {
    if (index < 0 || index >= this.specs.length) return 0;
    return clampNumber(this.angles[index] * this.specs[index].scale, -1.6, 1.6);
  }

  reset(): void {
    this.angles.fill(0);
    this.velocities.fill(0);
  }

  getState(): PendulumChainState {
    return {
      angles: Array.from(this.angles),
      velocities: Array.from(this.velocities),
    };
  }

  setState(state: PendulumChainState): void {
    for (let i = 0; i < this.specs.length; i++) {
      const a = state.angles[i];
      const v = state.velocities[i];
      const maxA = this.specs[i].maxAngle ?? 1.5;
      this.angles[i] = Number.isFinite(a) ? clampNumber(a, -maxA, maxA) : 0;
      this.velocities[i] = Number.isFinite(v) ? clampNumber(v, -28, 28) : 0;
    }
  }
}
