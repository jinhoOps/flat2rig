import { countStyleOverrides } from "../labels";
import { TEMPLATE_STYLE_CATALOG } from "../../types";
import { RefreshCw } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** Separation styles of the single-image path. */
export default function TemplateStylePanel({ ws }: { ws: Workspace }) {
  const { project, styleMode, busy, setStyleMode, styleSelection, setStyleSelection, total, generate } = ws;
  return (
    <div className="template-match-box">
      <div className="template-match-header">
        <span>분리 · 보완 방식</span>
        {project?.styleMatch && (
          <em>
            {project.styleMatch.resolved.proportionMode === "sd" ? "SD형" : "일반 LD"}
            {" · "}
            {countStyleOverrides(project.styleSelection) > 0
              ? `스타일 변경 (${countStyleOverrides(project.styleSelection)}개)`
              : "원화 유지"}
          </em>
        )}
      </div>
      <div className="seg" style={{ marginBottom: 8 }}>
        <button
          className={styleMode === "preserve" ? "active" : ""}
          disabled={!!busy}
          onClick={() => setStyleMode("preserve")}
        >
          원화 유지 (기본)
        </button>
        <button
          className={styleMode === "override" ? "active" : ""}
          disabled={!!busy}
          onClick={() => setStyleMode("override")}
        >
          스타일 변경
        </button>
      </div>
      <div className="style-preset-grid">
        {(styleMode === "preserve" ? TEMPLATE_STYLE_CATALOG.slice(0, 1) : TEMPLATE_STYLE_CATALOG).map(
          (cat) => {
            const curVal = styleSelection[cat.key] ?? "auto";
            const matchedId = project?.styleMatch?.resolved?.[cat.key];
            const matchedOpt = matchedId ? cat.options.find((o) => o.id === matchedId)?.label : undefined;
            return (
              <label key={cat.key} className="style-preset-field">
                <span>
                  {cat.label}
                  {curVal === "auto" && matchedOpt && <small> · {matchedOpt}</small>}
                </span>
                <select
                  aria-label={cat.label}
                  value={curVal}
                  disabled={!!busy}
                  onChange={(e) =>
                    setStyleSelection((prev) => ({
                      ...prev,
                      [cat.key]: e.target.value,
                    }))
                  }
                >
                  {cat.options.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            );
          },
        )}
      </div>
      {styleMode === "preserve" && (
        <small className="subtle-hint" style={{ display: "block", marginTop: 6 }}>
          원화의 선과 색을 그대로 유지하고 가려진 모션 영역만 보완합니다.
        </small>
      )}
      {total > 0 && (
        <button
          className="full"
          disabled={!project || !!busy}
          onClick={() => {
            const activeStage =
              project?.rigStage === "base_silhouette" ||
              project?.rigStage === "features_overlay" ||
              project?.rigStage === "clothes_overlay" ||
              project?.rigStage === "hair_overlay"
                ? project.rigStage
                : "full";
            generate(
              undefined,
              styleMode === "preserve"
                ? { proportionMode: styleSelection.proportionMode ?? "auto" }
                : styleSelection,
              true,
              activeStage,
            );
          }}
        >
          <RefreshCw size={14} />
          {styleMode === "preserve"
            ? "원화 유지 모드로 다시 적용 (수정·확인 파츠 유지)"
            : "선택 스타일 적용 (수정·확인 파츠 유지)"}
        </button>
      )}
    </div>
  );
}
