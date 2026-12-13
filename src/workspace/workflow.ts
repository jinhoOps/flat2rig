import type { Part } from "../types";
import type { WorkTab } from "./OptionsBar";

/** The four numbered steps; the advanced tab sits outside the sequence. */
export type StepKey = Exclude<WorkTab, "advanced">;

export const STEPS: readonly { key: StepKey; label: string; hint: string }[] = [
  { key: "prepare", label: "준비", hint: "파츠 확인" },
  { key: "expressions", label: "표정", hint: "표정 고르기 · 저장" },
  { key: "adjust", label: "조정", hint: "눈 · 입 · 고개 세부 조정 (선택)" },
  { key: "play", label: "재생", hint: "움직임 확인 · 저장" },
];

export interface StepContext {
  hasParts: boolean;
  /** Steps opened since this project was loaded. */
  visited: ReadonlySet<WorkTab>;
  /** Something was saved or exported since this project was loaded. */
  delivered: boolean;
}

/** Prepare is done with parts, play with a saved result; the middle steps once they were opened. */
export function stepDone(step: StepKey, ctx: StepContext): boolean {
  if (!ctx.hasParts) return false;
  if (step === "prepare") return true;
  if (step === "play") return ctx.delivered;
  return ctx.visited.has(step);
}

export function nextStep(tab: WorkTab): StepKey | null {
  const i = STEPS.findIndex((s) => s.key === tab);
  return i < 0 ? null : (STEPS[i + 1]?.key ?? null);
}

const isOpen = (p: Pick<Part, "status">) => p.status !== "approved" && p.status !== "missing";

/** Parts still waiting for a decision ("확인" or "원본에 없음"). */
export function unreviewedCount(parts: readonly Pick<Part, "status">[]): number {
  return parts.filter(isOpen).length;
}

/** Next part to review after `selected` in display order, wrapping; `null` when none is left. */
export function nextUnreviewed(
  parts: readonly Pick<Part, "id" | "status">[],
  selected: string,
): string | null {
  const at = parts.findIndex((p) => p.id === selected);
  for (let k = 1; k <= parts.length; k++) {
    const p = parts[(at + k) % parts.length];
    if (p.id !== selected && isOpen(p)) return p.id;
  }
  return null;
}

/** Parts an expression needs. A merged layer (`eyeL_all`, `mouth_all`) covers its region. */
const EXPRESSION_NEEDS: readonly { ids: readonly string[]; label: string }[] = [
  { ids: ["eyeL_white", "eyeL_all"], label: "왼눈 흰자" },
  { ids: ["eyeR_white", "eyeR_all"], label: "오른눈 흰자" },
  { ids: ["mouth_upper", "mouth_all"], label: "입" },
];

export function missingExpressionParts(
  parts: readonly Pick<Part, "id" | "status" | "visible">[],
): { id: string; label: string }[] {
  return EXPRESSION_NEEDS.filter(
    (need) => !parts.some((p) => need.ids.includes(p.id) && p.status !== "missing" && p.visible),
  ).map((need) => ({ id: need.ids[0], label: need.label }));
}

/** Short group name for a part id in the PSD mapping list. */
export function targetGroup(id: string): string {
  if (/^(hair|ahoge)/.test(id)) return "머리카락";
  if (/^(eye|brow)/.test(id)) return "눈 · 눈썹";
  if (/^mouth/.test(id)) return "입";
  if (/^(face|ear_|nose|blush)/.test(id)) return "얼굴";
  if (/^(body|neck|collar_back|clothes|skirt|hands)/.test(id)) return "몸 · 의상";
  return "모자 · 소품 · 기타";
}

const GROUP_ORDER = ["얼굴", "눈 · 눈썹", "입", "머리카락", "몸 · 의상", "모자 · 소품 · 기타"];

/** Splits a flat id list into labelled groups, keeping the order inside each group. */
export function groupTargets(ids: readonly string[]): { label: string; ids: string[] }[] {
  return GROUP_ORDER.map((label) => ({
    label,
    ids: ids.filter((id) => targetGroup(id) === label),
  })).filter((g) => g.ids.length > 0);
}
