/**
 * Choosing among seeds by what can be measured: how well the drawing registers, how its colours match
 * the original, how much of something else is left in it and whether it is cut off.
 */

export interface Signs {
  /** Registration correlation. */
  score: number;
  /** Median colour distance to the original where both should show the same thing (0..441). */
  colour: number;
  /** Share of pixels that belong to something else (face in the hair, hair on the clothes…). */
  leftover: number;
  /** Share of the drawing's own frame that it touches: cut off outlines. */
  cut: number;
  /** For an edit (closed eyes, open mouth): how much of the asked change is there, 0..1. */
  change?: number;
}

export interface Limits {
  score: number;
  colour: number;
  leftover: number;
  cut: number;
  change?: number;
}

export const LIMITS: Limits = { score: 0.3, colour: 60, leftover: 0.08, cut: 0.02 };

/** Why a drawing is not good enough, in the user's words; empty when it passes. */
export function faults(s: Signs, limits: Limits = LIMITS): string[] {
  const out: string[] = [];
  if (s.score < limits.score) out.push("원본과 위치가 잘 안 맞음");
  if (s.colour > limits.colour) out.push("색이 원본과 다름");
  if (s.leftover > limits.leftover) out.push("다른 부분이 섞여 있음");
  if (s.cut > limits.cut) out.push("그림이 잘려 있음");
  if (limits.change !== undefined && (s.change ?? 0) < limits.change) out.push("요청한 변화가 없음");
  return out;
}

export const rank = (s: Signs) => s.score + (s.change ?? 0) * 0.5 - s.colour / 300 - s.leftover * 2 - s.cut * 2;

export interface Candidate<T> {
  seed: number;
  signs: Signs;
  value: T;
}

export interface Choice<T> {
  chosen: Candidate<T>;
  /** Faults of the chosen one (empty when it passed). */
  faults: string[];
  tried: { seed: number; signs: Signs; faults: string[] }[];
}

/**
 * Draws `first` seeds, then one more at a time until one passes or `most` is reached, and takes the
 * best passing drawing (the best of all when none passes).
 */
export async function chooseSeed<T>(
  make: (seed: number) => Promise<Candidate<T>>,
  limits: Limits = LIMITS,
  first = 2,
  most = 4,
): Promise<Choice<T>> {
  const tried: Candidate<T>[] = [];
  for (let seed = 1; seed <= most; seed++) {
    tried.push(await make(seed));
    if (seed >= first && tried.some((c) => !faults(c.signs, limits).length)) break;
  }
  const passing = tried.filter((c) => !faults(c.signs, limits).length);
  const chosen = [...(passing.length ? passing : tried)].sort((a, b) => rank(b.signs) - rank(a.signs))[0];
  return {
    chosen,
    faults: faults(chosen.signs, limits),
    tried: tried.map((c) => ({ seed: c.seed, signs: c.signs, faults: faults(c.signs, limits) })),
  };
}
