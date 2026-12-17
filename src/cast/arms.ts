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
 * Three drawings per arm, chosen per arm (to be tuned with a real camera). Lengths are in shoulder
 * widths, measured along the shoulder line so that leaning does not count; "below" is toward the
 * person's feet. Each boundary has two values: the one to get in and a looser one to stay in.
 *   open (상, 활짝): the wrist is at the shoulder or higher.
 *   rest (하, 차렷): the wrist is not there (not detected, or outside the picture).
 *   clasped (중, 손 모음): everything else, the default.
 */
export type ArmPose = "rest" | "clasped" | "open";
/** 활짝: the wrist is at most this far below the shoulder line, or higher. */
export const OPEN_ENTER_BELOW = 0.15;
export const OPEN_KEEP_BELOW = 0.35;
/**
 * What a wrist that is seen but hangs below its elbow is: 중 ("clasped", the default) or 하 ("rest").
 * Not decided: to be tried with a real camera. Flip it here to switch.
 */
export const LOWERED_WRIST_POSE: "clasped" | "rest" = "clasped";
/** With LOWERED_WRIST_POSE "rest": the wrist is at least this far below its elbow, and stays lowered above this. */
export const LOWERED_ENTER = 0.15;
export const LOWERED_KEEP = 0.05;
/** How long a new pose has to hold before the drawing changes. A lost arm goes to rest at once. */
export const POSE_HOLD_MS = 250;

/** Which drawings a character has besides the clasped one (`arm_L`, `arm_R`), which every arm has. */
export interface ArmParts {
  rest?: boolean;
  open?: boolean;
  /** The hoodie's side sleeves are parts of their own (they hide while that arm is open). */
  sleeves?: boolean;
}

/**
 * The drawing shown for a pose. A pack without rest arms shows the clasped ones at rest, and one
 * without open arms shows the clasped ones for an open pose too (the nearest it has).
 */
export const armDrawing = (pose: ArmPose, has: ArmParts = {}): ArmPose =>
  pose === "rest" ? (has.rest ? "rest" : "clasped") : pose === "open" ? (has.open ? "open" : "clasped") : "clasped";

/** The arm's elevation (degrees, see armElevation) at which each drawing is drawn: tilt is measured from it. */
export type ArmRefs = Record<ArmPose, number>;
export const ARM_REFS: ArmRefs = { rest: 10, clasped: 25, open: 120 };

/**
 * The open drawing is fixed at about 70-80 degrees from hanging down; the tilt stays in a small range
 * around it and never takes the arm past OPEN_CAP_DEG, so the hands do not meet over the head.
 * `angle`: where the drawing is drawn. `min`, `max`: how far the engine may turn it from there, in
 * degrees (positive raises the arm further). `ref`: the person's elevation at which it is not turned.
 */
export interface OpenTilt {
  angle: number;
  min: number;
  max: number;
  ref: number;
}
export const OPEN_TILT: OpenTilt = { angle: 75, min: -10, max: 5, ref: ARM_REFS.open };
export const OPEN_CAP_DEG = 80;
/** Degrees of drawn tilt per degree the person's arm is beyond the dead zone. */
export const OPEN_FOLLOW = 0.5;
/** The engine turns an arm by value x 0.25 rad. */
export const DEG_PER_VALUE = (0.25 * 180) / Math.PI;

/** A pack's own angles (`flat2rig.armPoses`) over the defaults. */
export interface ArmSetup {
  rest?: number;
  clasped?: number;
  open?: Partial<OpenTilt>;
}
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const armRefs = (own?: ArmSetup | null): ArmRefs => ({
  rest: finite(own?.rest) ? own.rest : ARM_REFS.rest,
  clasped: finite(own?.clasped) ? own.clasped : ARM_REFS.clasped,
  open: finite(own?.open?.ref) ? own.open.ref : ARM_REFS.open,
});
export const openTilt = (own?: ArmSetup | null): OpenTilt => {
  const o = own?.open;
  return {
    angle: finite(o?.angle) ? o.angle : OPEN_TILT.angle,
    min: finite(o?.min) ? o.min : OPEN_TILT.min,
    max: finite(o?.max) ? o.max : OPEN_TILT.max,
    ref: armRefs(own).open,
  };
};
/** The upward limit of the tilt: its own, and nothing that takes the arm past OPEN_CAP_DEG. */
export const openTiltMax = (tilt: OpenTilt) => Math.max(0, Math.min(tilt.max, OPEN_CAP_DEG - tilt.angle));

/** Upper arm away from straight down, in degrees, for someone sitting at rest: the clasped drawing's angle. */
export const REST_DEG = ARM_REFS.clasped;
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
 * The pose each arm asks for now, [the character's left, right] (mirrored: the person's right arm
 * drives the left one). `current` is what is drawn, which decides how strict each boundary is.
 */
export function armPoses(
  pose: Pose,
  aspect = 4 / 3,
  current: [ArmPose, ArmPose] = ["rest", "rest"],
  lowered: "clasped" | "rest" = LOWERED_WRIST_POSE,
): [ArmPose, ArmPose] {
  const rest: [ArmPose, ArmPose] = ["rest", "rest"];
  if (pose.length < 6) return rest;
  const seen = drawnPoints(pose);
  const [rightShoulder, leftShoulder] = [seen[1], seen[0]];
  if (!rightShoulder || !leftShoulder) return rest;
  const ux = (leftShoulder[0] - rightShoulder[0]) * aspect;
  const uy = leftShoulder[1] - rightShoulder[1];
  const width = Math.hypot(ux, uy);
  if (width < MIN_SHOULDERS) return rest;
  const down = (p: PosePoint) => (p[1] * ux - p[0] * aspect * uy) / width;
  const arms = [
    { shoulder: rightShoulder, elbow: seen[3], wrist: seen[5] },
    { shoulder: leftShoulder, elbow: seen[2], wrist: seen[4] },
  ];
  return arms.map(({ shoulder, elbow, wrist }, i): ArmPose => {
    if (!wrist) return "rest";
    if ((down(wrist) - down(shoulder)) / width <= (current[i] === "open" ? OPEN_KEEP_BELOW : OPEN_ENTER_BELOW)) return "open";
    if (lowered === "rest" && elbow) {
      const hangs = (down(wrist) - down(elbow)) / width >= (current[i] === "rest" ? LOWERED_KEEP : LOWERED_ENTER);
      if (hangs) return "rest";
    }
    return "clasped";
  }) as [ArmPose, ArmPose];
}

/** The value for an arm at `degrees`, measured from the angle its drawing is drawn at. */
export function elevationToValue(degrees: number, max = ARM_MAX, reference = REST_DEG): number {
  const delta = degrees - reference;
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

  step(degrees: number | null, now: number, map: (degrees: number) => number): number {
    const ms = this.at === null ? 80 : Math.max(1, Math.min(now - this.at, 500));
    this.at = now;
    if (degrees !== null) {
      // Back after a loss: start from where the arm is drawn, not from where it was.
      if (now - this.seenAt > LOST_MS) this.filter.reset(this.value);
      this.seenAt = now;
      this.value = this.filter.next(map(degrees), ms / 1000);
    } else if (now - this.seenAt > LOST_MS) {
      this.value *= Math.exp(-ms / EASE_MS);
      if (Math.abs(this.value) < 0.005) this.value = 0;
    }
    return this.value;
  }

  /** Another drawing is shown: the tilt starts from where the arm is against that one, with no jump. */
  redraw(degrees: number | null, map: (degrees: number) => number) {
    if (degrees === null) return;
    this.value = map(degrees);
    this.filter.reset(this.value);
  }

  seen(now: number) {
    return now - this.seenAt <= LOST_MS;
  }
}

export interface ArmsStep {
  values: ArmValues;
  seen: boolean;
  /** What each arm is doing, [the character's left, right]. */
  poses: [ArmPose, ArmPose];
}

/**
 * `has`: the drawings the character has besides the clasped ones, which decide how tilt is measured.
 * `own`: its own angles. `lowered`: see LOWERED_WRIST_POSE.
 */
export function createArms(
  max = ARM_MAX,
  has: ArmParts = {},
  own?: ArmSetup | null,
  lowered: "clasped" | "rest" = LOWERED_WRIST_POSE,
) {
  const limit = armLimit(max);
  const refs = armRefs(own);
  const tilt = openTilt(own);
  const high = openTiltMax(tilt);
  /** The value for the person's arm at `degrees`, against the drawing that is shown. */
  const mapFor = (shown: ArmPose) => (degrees: number) => {
    if (shown !== "open") return elevationToValue(degrees, limit, refs[shown]);
    const delta = degrees - tilt.ref;
    const beyond = Math.sign(delta) * Math.max(0, Math.abs(delta) - DEAD_DEG);
    const turn = Math.min(Math.max(beyond * OPEN_FOLLOW, tilt.min), high);
    return clamp(turn / DEG_PER_VALUE, limit) || 0;
  };
  const arms = [new Arm(), new Arm()] as const;
  let poses: [ArmPose, ArmPose] = ["rest", "rest"];
  let drawn: [ArmPose, ArmPose] = [armDrawing("rest", has), armDrawing("rest", has)];
  /** Since when each arm's wanted pose has differed from its pose. */
  const differs: [number | null, number | null] = [null, null];
  const round = (v: number) => Math.round(v * 100) / 100 || 0;
  return {
    step(pose: Pose, now: number, aspect?: number): ArmsStep {
      // Mirrored: the person's right arm drives the character's left one.
      const degrees = [armElevation(pose, "right", aspect), armElevation(pose, "left", aspect)] as const;
      const wanted = armPoses(pose, aspect, poses, lowered);
      for (const i of [0, 1] as const) {
        const lost = degrees[i] === null && !arms[i].seen(now);
        if (wanted[i] === poses[i]) differs[i] = null;
        else if (lost) {
          poses[i] = wanted[i];
          differs[i] = null;
        } else {
          differs[i] ??= now;
          if (now - differs[i]! >= POSE_HOLD_MS) {
            poses[i] = wanted[i];
            differs[i] = null;
          }
        }
        if (lost) poses[i] = "rest";
        const shown = armDrawing(poses[i], has);
        if (shown !== drawn[i]) {
          drawn[i] = shown;
          arms[i].redraw(degrees[i], mapFor(shown));
        }
      }
      const [l, r] = [arms[0].step(degrees[0], now, mapFor(drawn[0])), arms[1].step(degrees[1], now, mapFor(drawn[1]))];
      return {
        values: { ParamArmL: round(l), ParamArmR: round(r) },
        seen: arms[0].seen(now) || arms[1].seen(now),
        poses: [...poses],
      };
    },
  };
}
