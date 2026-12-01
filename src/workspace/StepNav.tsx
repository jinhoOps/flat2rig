import { Check, ChevronRight, Layers, Play, ScanFace, SlidersHorizontal, Smile, WandSparkles, type LucideIcon } from "lucide-react";
import type { WorkTab } from "./OptionsBar";
import { nextStep, stepDone, STEPS, type StepContext, type StepKey } from "./workflow";

const ICONS: Record<StepKey, LucideIcon> = {
  prepare: ScanFace,
  expressions: Smile,
  adjust: SlidersHorizontal,
  play: Play,
};

export interface StepNavProps {
  tab: WorkTab;
  ctx: StepContext;
  busy: boolean;
  onTab: (t: WorkTab) => void;
}

/** Numbered work steps above the canvas; stays reachable when the dock is collapsed. */
export default function StepNav({ tab, ctx, busy, onTab }: StepNavProps) {
  return (
    <div className="ws-steps" role="tablist" aria-label="작업 단계">
      {STEPS.map((s, i) => {
        const done = stepDone(s.key, ctx);
        const active = tab === s.key;
        const Icon = ICONS[s.key];
        return (
          <button
            key={s.key}
            type="button"
            role="tab"
            aria-selected={active}
            className={`${active ? "active" : ""}${done ? " is-done" : ""}`}
            disabled={busy || (s.key !== "prepare" && !ctx.hasParts)}
            onClick={() => onTab(s.key)}
            title={`${i + 1}. ${s.label} · ${s.hint}${done ? " · 완료" : ""}`}
          >
            <span className="st-num" aria-hidden="true">
              {active ? <Icon size={12} /> : done ? <Check size={12} /> : i + 1}
            </span>
            {s.label}
            {done && <span className="sr-only"> (완료)</span>}
          </button>
        );
      })}
      <span className="st-gap" />
      <button
        type="button"
        role="tab"
        aria-selected={tab === "advanced"}
        className={`tab-advanced${tab === "advanced" ? " active" : ""}`}
        disabled={busy}
        onClick={() => onTab("advanced")}
        title="고급 (파츠 · 메쉬 · PSD)"
      >
        <Layers size={13} />
        고급
      </button>
    </div>
  );
}

export interface StepFooterProps {
  tab: WorkTab;
  hasParts: boolean;
  busy: boolean;
  onTab: (t: WorkTab) => void;
  onExport: () => void;
  onSave: () => void;
  /** Single-image path with no parts yet: makes them. */
  onGenerate?: () => void;
}

const NEXT_LABEL: Record<StepKey, string> = {
  prepare: "준비",
  expressions: "다음: 표정 고르기",
  adjust: "다음: 세부 조정",
  play: "다음: 재생해 보기",
};

/** One primary action per step, always at the same place (bottom of the properties panel). */
export function StepFooter({ tab, hasParts, busy, onTab, onExport, onSave, onGenerate }: StepFooterProps) {
  if (!hasParts && tab === "prepare" && onGenerate) {
    return (
      <div className="step-footer">
        <button type="button" className="primary" data-action="generate-parts" disabled={busy} onClick={onGenerate}>
          <WandSparkles size={15} />
          파츠 만들기
        </button>
      </div>
    );
  }
  if (!hasParts || tab === "advanced") return null;
  const next = nextStep(tab);
  return (
    <div className="step-footer">
      {tab === "expressions" && (
        <button type="button" disabled={busy} onClick={() => onTab("play")}>
          바로 재생
        </button>
      )}
      {tab === "play" && (
        <button type="button" disabled={busy} onClick={onSave}>
          프로젝트 저장
        </button>
      )}
      {next ? (
        <button type="button" className="primary" data-action="next-step" disabled={busy} onClick={() => onTab(next)}>
          {NEXT_LABEL[next]}
          <ChevronRight size={15} />
        </button>
      ) : (
        <button type="button" className="primary" data-action="open-export" disabled={busy} onClick={onExport}>
          내보내기
          <ChevronRight size={15} />
        </button>
      )}
    </div>
  );
}
