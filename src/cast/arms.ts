/**
 * 팔 따라하기: body points from the camera window to the engine's two arm parameters.
 *
 * Mirrored like the face: the streamer's right arm is the character's left one (`ParamArmL`, on the
 * right of the screen). A positive value turns either arm outwards and up around its shoulder.
 */

/** [x, y, visibility], x and y as fractions of the camera frame. */
export type PosePoint = [number, number, number];

/** Left shoulder, right shoulder, left elbow, right elbow, left wrist, right wrist (the person's). */
export type Pose = PosePoint[];

export interface ArmValues {
  ParamArmL: number;
  ParamArmR: number;
}

/** Full swing of each parameter. The engine turns an arm by value × 0.25 rad: about 8.6 degrees. */
export const ARM_MAX = 0.6;
/** A character's own limit, or the default, in the steps the values are sent in. */
export const armLimit = (max = ARM_MAX) => Math.round(max * 100) / 100;

/*
 * Open arms (a drawing with the hands apart, in place of the clasped one). To be tuned with a real
 * camera.
 */
/** Wrists farther apart than this many shoulder widths. */
export const OPEN_APART = 0.8;
/** How long the pose has to hold before the arms open, and fail before they close. */
export const OPEN_ON_MS = 300;
export const OPEN_OFF_MS = 300;

/** Upper arm away from straight down, in degrees, for someone sitting at rest. */
export const REST_DEG = 25;
/** Movement around the rest that is ignored. */
export const DEAD_DEG = 12;
/** Degrees beyond the dead zone for a full swing. */
export const SPAN_DEG = 55;
export const LOST_MS = 500;
/** Time constant of the way back to 0 once an arm is lost. */
const EASE_MS = 200;
const VISIBLE = 0.5;
const MIN_SHOULDERS = 0.05;
/** How far past the edge of the picture a point may be and still be something the model saw. */
const EDGE = 0.02;

const clamp = (v: number, limit: number) => Math.max(-limit, Math.min(limit, v));
/** The model guesses points outside the picture and still calls them visible. */
const inPicture = ([x, y]: PosePoint) => x >= -EDGE && x <= 1 + EDGE && y >= -EDGE && y <= 1 + EDGE;

/**
 * The points worth drawing, in the pose's order; null for one the model did not see. A wrist whose
 * elbow is outside the picture is a guess, as for the angle.
 */
export function drawnPoints(pose: Pose): (PosePoint | null)[] {
  if (pose.length < 6) return [];
  return pose.map((p, i) => (p[2] >= VISIBLE && inPicture(p) && (i < 4 || inPicture(pose[i - 2])) ? p : null));
}

/**
 * How far one arm is raised: 0 hangs straight down, 90 is level, 180 straight up, measured against
 * the shoulder line so that leaning does not count. Null when the arm cannot be seen.
 */
export function armElevation(pose: Pose, side: "left" | "right", aspect = 4 / 3): number | null {
  if (pose.length < 6) return null;
  const at = (i: number) => ({ x: pose[i][0] * aspect, y: pose[i][1], seen: pose[i][2] >= VISIBLE });
  const i = side === "left" ? 0 : 1;
  const left = at(0);
  const right = at(1);
  if (!left.seen || !right.seen) return null;
  // In the unmirrored picture the person's left is on the right: this points to +x.
  const ux = left.x - right.x;
  const uy = left.y - right.y;
  const width = Math.hypot(ux, uy);
  if (width < MIN_SHOULDERS) return null;
  const shoulder = side === "left" ? left : right;
  const out = side === "left" ? 1 : -1;
  // With the elbow outside the picture the wrist is a guess too.
  if (!inPicture(pose[2 + i])) return null;
  const angles = [at(2 + i), ...(inPicture(pose[4 + i]) ? [at(4 + i)] : [])]
    .filter((p) => p.seen)
    .map((p) => {
      const vx = p.x - shoulder.x;
      const vy = p.y - shoulder.y;
      const outward = (out * (vx * ux + vy * uy)) / width;
      const down = (vy * ux - vx * uy) / width;
      const deg = (Math.atan2(outward, down) * 180) / Math.PI;
      // Straight up and a little inwards is still "up", not "far down".
      return deg < -90 ? deg + 360 : deg;
    });
  // The elbow says where the arm is, the wrist catches a raised hand; both when both are seen.
  return angles.length ? angles.reduce((a, b) => a + b) / angles.length : null;
}

/**
 * Whether the hands are apart and raised: both wrists seen, farther apart than the shoulders
 * nearly are, and at least one above its elbow (both measured along the shoulder line).
 */
export function handsOpen(pose: Pose, aspect = 4 / 3): boolean {
  if (pose.length < 6) return false;
  const seen = drawnPoints(pose);
  const [left, right, leftElbow, rightElbow, leftWrist, rightWrist] = seen;
  if (!left || !right || !leftWrist || !rightWrist) return false;
  const ux = (left[0] - right[0]) * aspect;
  const uy = left[1] - right[1];
  const width = Math.hypot(ux, uy);
  if (width < MIN_SHOULDERS) return false;
  const apart = Math.hypot((leftWrist[0] - rightWrist[0]) * aspect, leftWrist[1] - rightWrist[1]);
  if (apart <= OPEN_APART * width) return false;
  const down = (p: PosePoint) => (p[1] * ux - p[0] * aspect * uy) / width;
  const raised = (wrist: PosePoint, elbow: PosePoint | null) => !!elbow && down(wrist) < down(elbow);
  return raised(leftWrist, leftElbow) || raised(rightWrist, rightElbow);
}

export function elevationToValue(degrees: number, max = ARM_MAX): number {
  const delta = degrees - REST_DEG;
  const beyond = Math.sign(delta) * Math.max(0, Math.abs(delta) - DEAD_DEG);
  return clamp((beyond / SPAN_DEG) * max, max) || 0;
}

/** One-Euro filter: steady when still, quick when the arm moves. */
class OneEuro {
  private value: number | null = null;
  private slope = 0;

  next(x: number, seconds: number, minCutoff = 1.2, beta = 3): number {
    if (this.value === null) return (this.value = x);
    const alpha = (cutoff: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * seconds));
    this.slope += alpha(1) * ((x - this.value) / seconds - this.slope);
    this.value += alpha(minCutoff + beta * Math.abs(this.slope)) * (x - this.value);
    return this.value;
  }

  reset(x: number) {
    this.value = x;
    this.slope = 0;
  }
}

/** One arm over time: smoothed while seen, held for a moment when lost, then eased back to 0. */
class Arm {
  private filter = new OneEuro();
  private seenAt = -Infinity;
  private at: number | null = null;
  value = 0;

  constructor(private max: number) {}

  step(degrees: number | null, now: number): number {
    const ms = this.at === null ? 80 : Math.max(1, Math.min(now - this.at, 500));
    this.at = now;
    if (degrees !== null) {
      // Back after a loss: start from where the arm is drawn, not from where it was.
      if (now - this.seenAt > LOST_MS) this.filter.reset(this.value);
      this.seenAt = now;
      this.value = this.filter.next(elevationToValue(degrees, this.max), ms / 1000);
    } else if (now - this.seenAt > LOST_MS) {
      this.value *= Math.exp(-ms / EASE_MS);
      if (Math.abs(this.value) < 0.005) this.value = 0;
    }
    return this.value;
  }

  seen(now: number) {
    return now - this.seenAt <= LOST_MS;
  }
}

export function createArms(max = ARM_MAX) {
  const limit = armLimit(max);
  const left = new Arm(limit);
  const right = new Arm(limit);
  let open = false;
  /** Since when the pose has disagreed with `open`. */
  let differs: number | null = null;
  const round = (v: number) => Math.round(v * 100) / 100 || 0;
  return {
    step(pose: Pose, now: number, aspect?: number): { values: ArmValues; seen: boolean; open: boolean } {
      // Mirrored: the person's right arm drives the character's left one.
      const l = left.step(armElevation(pose, "right", aspect), now);
      const r = right.step(armElevation(pose, "left", aspect), now);
      const seen = left.seen(now) || right.seen(now);
      if (handsOpen(pose, aspect) === open) differs = null;
      else {
        differs ??= now;
        if (now - differs >= (open ? OPEN_OFF_MS : OPEN_ON_MS)) {
          open = !open;
          differs = null;
        }
      }
      if (!seen) open = false;
      return { values: { ParamArmL: round(l), ParamArmR: round(r) }, seen, open };
    },
  };
}
