/**
 * Swinging something carried (a bamboo pole) while one of the streamer's arms is seen: when to, and how it turns.
 * The clothes say what is swung and how far (`WearSwing` in engine-live/wear.ts); the store sends it.
 */
import { DEG_PER_VALUE, drawnPoints, type Pose } from "./arms";

/** Elbow and wrist of the same arm have to be seen this long before it starts, and be gone this long before it ends. */
export const SWING_START_MS = 300;
export const SWING_STOP_MS = 600;

/** Whether the elbow and the wrist of one arm are both seen, however the arm is held. */
export function armHeld(pose: Pose): boolean {
  const p = drawnPoints(pose);
  return !!((p[2] && p[4]) || (p[3] && p[5]));
}

/** Turns a flickering `held` into a steady one. */
export function createHeld() {
  let on = false;
  let since: number | null = null;
  return (held: boolean, now: number): boolean => {
    if (held === on) since = null;
    else {
      since ??= now;
      if (now - since >= (on ? SWING_STOP_MS : SWING_START_MS)) {
        on = held;
        since = null;
      }
    }
    return on;
  };
}

/** How long it is carried again after a swing before the next one may start. */
export const SWING_REST_MS = 4000;
/** How often a swing is sent. */
export const SWING_TICK_MS = 25;

/** When (ms since the start) what. */
type Track<T> = [number, T][];

const ease = (t: number) => t * t * (3 - 2 * t);

/** Degrees of the arm (clockwise on screen) at `ms`; the pack's own places, with a smooth way between them. */
export function swingDegrees(ms: number, turn: Track<number>): number {
  const i = turn.findIndex(([t]) => t > ms);
  if (i < 1) return (i ? turn[turn.length - 1] : turn[0])[1];
  const [[t0, a], [t1, b]] = [turn[i - 1], turn[i]];
  return a + (b - a) * ease((ms - t0) / (t1 - t0));
}

/** The parts held at `ms`; none while it is still, or again, where it is carried. */
export const swingHeld = (ms: number, held: Track<string[]>): string[] => held.filter(([t]) => t <= ms).at(-1)?.[1] ?? [];

export const swingLength = (turn: Track<number>) => turn[turn.length - 1][0];

export const swingValue = (degrees: number) => Math.round((degrees / DEG_PER_VALUE) * 100) / 100 || 0;
