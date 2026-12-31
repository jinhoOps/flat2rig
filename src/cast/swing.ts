/**
 * Swinging something carried (a bamboo pole) while one of the streamer's arms is seen: when to, and how it turns.
 * The clothes say what is swung and how far (`WearSwing` in engine-live/wear.ts); the store sends it.
 */
import type { WearSkill } from "../engine-live/wear";
import { DEG_PER_VALUE, drawnPoints, type ArmPose, type Pose } from "./arms";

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
/** Of a skill, whose pictures are at least 33 ms apart. */
export const SKILL_TICK_MS = 16;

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

/** The place in `held` at `ms` of playing: each of the three stretches is played in the time it is given. */
export function skillPlace(ms: number, { cuts, lasts }: WearSkill): number {
  let [from, played] = [0, 0];
  for (const [i, to] of cuts.entries()) {
    const time = lasts?.[i] ?? to - from;
    if (ms < played + time) return from + ((ms - played) / time) * (to - from);
    played += time;
    from = to;
  }
  return from;
}

/** The engine eases what it is sent, by this much a second (measured on version 5147056). */
const EASE_PER_S = 8.5;
const SPAN_MS = 20;

/** Whether the skill may move it: the head and the face stay the streamer's own. */
const mayMove = (id: string, faceFollowed: boolean) => !faceFollowed || !/^Param(Angle|Eye|Brow|Mouth)/.test(id);

/**
 * What to send at `ms` of playing so that the eased body is where `move` says at that moment: ahead of it by as much
 * as the engine lags behind. The engine keeps every value inside its own range.
 */
export function skillMove(ms: number, skill: WearSkill, faceFollowed: boolean): Record<string, number> {
  const at = (track: Track<number>, t: number) => swingDegrees(skillPlace(Math.max(0, t), skill), track);
  const sent = Object.entries(skill.move ?? {}).filter(([id]) => mayMove(id, faceFollowed));
  return Object.fromEntries(
    sent.map(([id, track]) => {
      const perSecond = ((at(track, ms + SPAN_MS / 2) - at(track, ms - SPAN_MS / 2)) / SPAN_MS) * 1000;
      return [id, Math.round((at(track, ms) + perSecond / EASE_PER_S) * 1000) / 1000 || 0];
    }),
  );
}

/**
 * The same move as one performance, for eyes that must not blink in it: the engine blinks over held parameters, but not
 * over a performance that has the eyes in it. A performance is not eased, so the easing of held ones is worked out here:
 * the body moves as it does without it. It holds nothing else meanwhile, so `base` (what is held now) is in it too.
 * None when the move leaves the eyes alone.
 */
export function skillClip(skill: WearSkill, base: Record<string, number>): { t: number; ease: "linear"; params: Record<string, number> }[] | null {
  const move = skill.move ?? {};
  if (!Object.keys(move).some((id) => /^ParamEye[LR]Open$/.test(id))) return null;
  const step = SKILL_TICK_MS;
  const share = 1 - Math.exp((-EASE_PER_S * step) / 1000);
  const count = Math.floor(skillLength(skill) / step);
  const frames = new Map<number, Record<string, number>>([[0, { ...base }]]);
  for (const id in move) {
    const eyes = /^ParamEye[LR]Open$/.test(id);
    const [low, high] = eyes ? [0, 1] : [-Infinity, Infinity];
    let now = base[id] ?? move[id][0][1];
    const way = [now];
    const only = { ...skill, move: { [id]: move[id] } };
    for (let k = 0; k < count; k++) {
      now += (Math.min(high, Math.max(low, skillMove(k * step, only, false)[id])) - now) * share;
      way.push(now);
    }
    const range = Math.max(...way) - Math.min(...way);
    // The engine goes through every key for every picture, so only those a straight line between others would miss.
    for (const k of keysOf(way, range / 250)) frames.set(k, { ...frames.get(k), [id]: Math.round(way[k] * 1000) / 1000 || 0 });
  }
  return [...frames].sort(([a], [b]) => a - b).map(([k, params]) => ({ t: (k * step) / 1000, ease: "linear" as const, params }));
}

/** The places in `way` between which it is straight, but for `off`. */
function keysOf(way: number[], off: number): number[] {
  const kept = [0, way.length - 1];
  const split = (from: number, to: number) => {
    let [most, at] = [off, 0];
    for (let k = from + 1; k < to; k++) {
      const d = Math.abs(way[k] - way[from] - ((way[to] - way[from]) * (k - from)) / (to - from));
      if (d > most) [most, at] = [d, k];
    }
    if (!at) return;
    kept.push(at);
    split(from, at);
    split(at, to);
  };
  split(0, way.length - 1);
  return kept;
}

/** The parts held at a place in it, from and to the way the arm is held outside it. */
export function skillHeld(at: number, held: Track<string[]>, skill: WearSkill, from: ArmPose, to: ArmPose): string[] {
  const { fromOpen = [], toOpen = [] } = skill;
  if (from === "open" && fromOpen.length && at < fromOpen[fromOpen.length - 1][0]) return swingHeld(at, fromOpen);
  if (to === "open" && toOpen.length && at >= toOpen[0][0]) return swingHeld(at, toOpen);
  return swingHeld(at, held);
}

export const skillLength = (skill: WearSkill) => skill.lasts?.reduce((a, b) => a + b) ?? skill.cuts[2];

export const swingLength = (turn: Track<number>) => turn[turn.length - 1][0];

export const swingValue = (degrees: number) => Math.round((degrees / DEG_PER_VALUE) * 100) / 100 || 0;
