/**
 * "자동" head turn: whether the art has what a real turn uncovers. A real turn slides the front of the
 * head across the back of it, so anything cut off or left unpainted behind becomes a visible hole.
 */
import type { Landmarks } from "../types";

export interface TurnSigns {
  /** Hair lying on the canvas's top or side edges, in eye distances: the crown or a lock is cut off. */
  edgeCut: number;
  /** Share of the forehead area (eye line up to the crown) that the rear hair or hood fills from behind. */
  rearBehind: number;
  /** Share of the same area that the face skin covers, under the bangs. */
  skinUnderBangs: number;
  /** The long front locks are part of the bangs: no side-hair layer, and the front hair hangs past the chin. */
  oneFrontSheet: boolean;
}

const LIMITS = { edgeCut: 0.3, rearBehind: 0.7, skinUnderBangs: 0.8 } as const;

/** Layers are engine ids with full-canvas straight RGBA; landmarks are in the same pixels. */
export function turnSigns(
  layers: readonly { id: string; data: Uint8ClampedArray }[],
  width: number,
  height: number,
  { eyeL, eyeR, chin, crown }: Pick<Landmarks, "eyeL" | "eyeR" | "chin" | "crown">,
): TurnSigns {
  const gap = Math.hypot(eyeL.x - eyeR.x, eyeL.y - eyeR.y) || 1;
  const level = eyeL.x === eyeR.x && eyeL.y === eyeR.y;
  const ax = level ? 1 : (eyeL.x - eyeR.x) / gap,
    ay = level ? 0 : (eyeL.y - eyeR.y) / gap;
  const midX = (eyeL.x + eyeR.x) / 2,
    midY = (eyeL.y + eyeR.y) / 2;
  /** Across and below the eye line along the face's axes, in eye distances. */
  const u = (x: number, y: number) => ((x - midX) * ax + (y - midY) * ay) / gap;
  const v = (x: number, y: number) => ((y - midY) * ax - (x - midX) * ay) / gap;
  const union = (pattern: RegExp) => {
    const mask = new Uint8Array(width * height);
    for (const layer of layers)
      if (pattern.test(layer.id)) for (let i = 0; i < mask.length; i++) if (layer.data[i * 4 + 3] > 128) mask[i] = 1;
    return mask;
  };
  const rear = union(/^(back_hair|headdress_back)/);
  const face = union(/^face_base/);
  const front = union(/^hair_bangs/);
  const hair = union(/^(back_hair|hair_|headdress)/);

  let cut = 0;
  for (let x = 0; x < width; x++) cut += hair[x];
  // The bottom edge is where a bust ends, so it does not count.
  for (let y = 1; y < height; y++) cut += hair[y * width] + hair[y * width + width - 1];

  const top = Math.min(-0.5, v(crown.x, crown.y)) * 0.8;
  const chinV = v(chin.x, chin.y);
  let area = 0,
    behind = 0,
    skin = 0,
    drop = -Infinity;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const down = v(x + 0.5, y + 0.5);
      if (front[i] && down > drop) drop = down;
      if (down >= -0.25 || down <= top || Math.abs(u(x + 0.5, y + 0.5)) >= 0.75) continue;
      area++;
      if (rear[i]) behind++;
      if (face[i]) skin++;
    }
  }
  return {
    edgeCut: cut / gap,
    rearBehind: area ? behind / area : 0,
    skinUnderBangs: area ? skin / area : 0,
    oneFrontSheet: !layers.some((l) => l.id.startsWith("hair_side")) && drop > chinV,
  };
}

/**
 * Head turns as shares of the engine's full one, which at the slider end (±30) reads as too wide.
 * 0.5 there looks like the full turn at ±15, and 0.73 like it at ±22.
 */
const TURN = { auto: 0.5, large: 0.73 } as const;

/**
 * The turn a pack is written with. 자동 is the usual turn, or less for art that cannot carry it;
 * 약하게 is half of 자동, and 크게 goes further whatever the art.
 */
export function turnStrength(choice: "auto" | "large" | "soft", signs: TurnSigns | undefined): number {
  if (choice === "large" || !signs) return TURN.large;
  const auto = softTurnReason(signs) ? softStrength(signs) : TURN.auto;
  return choice === "soft" ? auto / 2 : auto;
}

/**
 * How far art that cannot carry the usual turn goes: the most that opens no visible hole or step.
 * Hair cut off at the canvas edge takes none, since front and back slide apart along the cut; unpainted
 * art takes a little; a single front sheet alone uncovers least.
 */
export function softStrength(signs: TurnSigns): number {
  if (signs.edgeCut > LIMITS.edgeCut) return 0;
  return signs.rearBehind < LIMITS.rearBehind || signs.skinUnderBangs < LIMITS.skinUnderBangs ? 0.2 : 0.35;
}

/** Why the head should turn softly, in the user's words, or undefined when the art can carry a real turn. */
export function softTurnReason(signs: TurnSigns): string | undefined {
  // Each reason as [joined to the next one, giving the conclusion].
  const reasons = [
    signs.edgeCut > LIMITS.edgeCut && ["머리카락이 캔버스 끝에서 잘려 있고", "머리카락이 캔버스 끝에서 잘려 있어"],
    signs.rearBehind < LIMITS.rearBehind && ["뒷머리가 얼굴 뒤로 이어져 있지 않고", "뒷머리가 얼굴 뒤로 이어져 있지 않아"],
    signs.skinUnderBangs < LIMITS.skinUnderBangs && ["앞머리 밑 얼굴이 칠해져 있지 않고", "앞머리 밑 얼굴이 칠해져 있지 않아"],
    signs.oneFrontSheet && ["앞머리와 옆머리가 한 장이고", "앞머리와 옆머리가 한 장이라"],
  ].filter((r): r is string[] => !!r);
  if (!reasons.length) return undefined;
  const because = reasons.map((r, i) => r[i === reasons.length - 1 ? 1 : 0]);
  return `${because.join(", ")} 고개를 약하게 돌립니다.`;
}
