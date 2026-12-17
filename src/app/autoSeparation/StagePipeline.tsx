import { partPipelineStage } from "../../io";
import { Sparkles, WandSparkles } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** Four-stage run buttons of the single-image path. */
export default function StagePipeline({ ws }: { ws: Workspace }) {
  const { project, total, busy, setModal, generate } = ws;
  return (() => {
    const s1Done = project?.parts.some((t) => partPipelineStage(t.id) === "base_silhouette") ?? false;
    const s2Done = project?.parts.some((t) => partPipelineStage(t.id) === "features_overlay") ?? false;
    const s3Done = project?.parts.some((t) => partPipelineStage(t.id) === "clothes_overlay") ?? false;
    const s4Done = project?.parts.some((t) => partPipelineStage(t.id) === "hair_overlay") ?? false;
    const stageItems: Array<{
      key: "base_silhouette" | "features_overlay" | "clothes_overlay" | "hair_overlay";
      shortLabel: string;
      buttonLabel: string;
      tooltip: string;
      done: boolean;
    }> = [
      {
        key: "base_silhouette",
        shortLabel: "1 소체",
        buttonLabel: "1단계 · 실루엣 소체",
        tooltip: "구멍·잔선 없는 순수 SD/LD 실루엣(몸·목·얼굴·눈흰자·입내부)만 먼저 생성합니다",
        done: s1Done,
      },
      {
        key: "features_overlay",
        shortLabel: "2 이목구비",
        buttonLabel: "2단계 · 이목구비 적층",
        tooltip:
          "볼터치·코·눈(홍채/속눈썹)·눈썹·입술을 실루엣 위에 클리핑·적층합니다 (선행 단계 미실행 시 자동 실행)",
        done: s2Done,
      },
      {
        key: "clothes_overlay",
        shortLabel: "3 의상·소품",
        buttonLabel: "3단계 · 의상·소품 적층",
        tooltip: "의상·손·안경을 소체 위에 적층합니다 (선행 단계 미실행 시 자동 실행)",
        done: s3Done,
      },
      {
        key: "hair_overlay",
        shortLabel: "4 머리카락",
        buttonLabel: "4단계 · 머리카락 적층",
        tooltip: "앞·옆·뒷머리·모자·머리장식을 분리해 최종 적층합니다 (선행 단계 미실행 시 자동 실행)",
        done: s4Done,
      },
    ];
    const nextStage = stageItems.find((st) => !st.done)?.key ?? null;
    const stageHint =
      !project || total === 0
        ? "권장: 1 실루엣 소체 -> 2 이목구비 -> 3 의상·소품 -> 4 머리카락"
        : nextStage === "features_overlay"
          ? "1단계 소체 완료 · 얼굴·눈흰자 확인 후 2단계 이목구비를 적층하세요"
          : nextStage === "clothes_overlay"
            ? "2단계 이목구비 완료 · 클리핑·표정 확인 후 3단계 의상을 적층하세요"
            : nextStage === "hair_overlay"
              ? "3단계 의상 완료 · 마지막 4단계 머리카락·모자를 적층하세요"
              : s1Done && s2Done && s3Done && s4Done
                ? "1→4단계 하이브리드 실루엣 적층 완료"
                : `현재 ${stageItems.filter((st) => st.done).length}/4단계 구성됨 · 빈 단계를 눌러 적층할 수 있습니다`;
    return (
      <>
        <div
          className="note"
          style={{
            marginBottom: 8,
            flexDirection: "column",
            alignItems: "stretch",
            gap: 5,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Sparkles size={13} />
            <span>{stageHint}</span>
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
              gap: 4,
              fontSize: 11,
            }}
          >
            {stageItems.map((st) => {
              const isNext = nextStage === st.key;
              return (
                <span
                  key={st.key}
                  style={{
                    textAlign: "center",
                    padding: "2px 3px",
                    borderRadius: "var(--radius-xs)",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    background: st.done ? "var(--ok-tint)" : isNext ? "var(--accent-tint)" : "transparent",
                    border: `1px solid ${st.done ? "var(--ok-border)" : isNext ? "var(--accent-border)" : "var(--border)"}`,
                    color: st.done ? "var(--ok)" : isNext ? "var(--accent-text)" : "var(--muted)",
                    fontWeight: st.done || isNext ? 600 : 400,
                  }}
                >
                  {st.done ? "✓ " : ""}
                  {st.shortLabel}
                </span>
              );
            })}
          </div>
        </div>
        <button
          className="full"
          disabled={!project || !!busy}
          onClick={() => (total ? setModal("regenerate") : generate(undefined, undefined, false, "full"))}
        >
          <WandSparkles size={16} />
          {total ? "파츠 초안 다시 생성" : "전체 한 번에 생성 (1→4단계)"}
        </button>
        <details className="ux-more" open={total > 0 && !!nextStage}>
          <summary>한 단계씩 만들기</summary>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
              gap: 6,
              marginBottom: 8,
            }}
          >
            {stageItems.map((st) => (
              <button
                key={st.key}
                className={
                  nextStage === st.key && (total > 0 || st.key === "base_silhouette") ? "is-next" : undefined
                }
                disabled={!project || !!busy}
                title={st.tooltip}
                onClick={() => generate(undefined, undefined, st.key !== "base_silhouette", st.key)}
              >
                {st.buttonLabel}
              </button>
            ))}
          </div>
        </details>
      </>
    );
  })();
}
