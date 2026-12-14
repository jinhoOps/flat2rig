import { PARAM_DEFS, PARAM_GROUPS, REST } from "../../types";
import { AlertCircle, ChevronRight, Pause, Play, RefreshCw } from "lucide-react";
import type { Workspace } from "../useWorkspace";
import { partLabel } from "../../types";

/** Mesh preview with every parameter and the mesh warnings. */
export default function ParameterPanel({ ws }: { ws: Workspace }) {
  const {
    setParameters,
    paramGroupFilter,
    setParamGroupFilter,
    parameters,
    setPlaying,
    playing,
    meshWarnings,
    meshes,
    setAdvancedPreview,
  } = ws;
  return (
    <>
      <section>
        <div className="section-title">
          <span>01</span>
          <h2>기본 모션 테스트</h2>
          <button
            className="icon-button"
            aria-label="파라미터 초기화"
            onClick={() => setParameters({ ...REST })}
          >
            <RefreshCw size={13} />
          </button>
        </div>
        <p className="muted">
          작은 범위의 변형 초안입니다.
          <br />
          Cubism의 최종 키폼과 다를 수 있습니다.
        </p>
        <div className="param-group-tabs" role="tablist" aria-label="파라미터 그룹 필터">
          <button
            type="button"
            className={`param-group-tab ${paramGroupFilter === "all" ? "active" : ""}`}
            onClick={() => setParamGroupFilter("all")}
          >
            전체
            <span className="param-group-badge">{PARAM_DEFS.length}</span>
          </button>
          {PARAM_GROUPS.map((g) => (
            <button
              type="button"
              key={g.id}
              className={`param-group-tab ${paramGroupFilter === g.id ? "active" : ""}`}
              onClick={() => setParamGroupFilter(g.id)}
            >
              {g.label === "XYZ" ? "고개" : g.label}
              <span className="param-group-badge">{PARAM_DEFS.filter((d) => d.groupId === g.id).length}</span>
            </button>
          ))}
        </div>
        {(paramGroupFilter === "all"
          ? PARAM_DEFS
          : PARAM_DEFS.filter((d) => d.groupId === paramGroupFilter)
        ).map((def) => (
          <div className="parameter" key={def.key}>
            <label htmlFor={def.key}>
              {def.name}
              <span>{parameters[def.key].toFixed(def.max > 1 ? 0 : 2)}</span>
            </label>
            <small>{def.id}</small>
            <input
              id={def.key}
              type="range"
              min={def.previewMin}
              max={def.previewMax}
              step={def.max > 1 ? 0.5 : 0.01}
              value={parameters[def.key]}
              onChange={(e) =>
                setParameters((v) => ({
                  ...v,
                  [def.key]: +e.target.value,
                }))
              }
            />
            <div className="range-ends">
              <span>{def.previewMin}</span>
              <span>{def.previewMax}</span>
            </div>
          </div>
        ))}
        <button className="full" onClick={() => setPlaying((v) => !v)}>
          {playing ? <Pause size={15} /> : <Play size={15} />}자동 테스트 {playing ? "정지" : "재생"}
        </button>
      </section>
      <section>
        <h2>미리보기 확인 사항</h2>
        <p className="muted">
          눈을 감았을 때의 빈 영역, 입 주변 경계와 고개 회전 시 틈을 확인하세요. 보완한 파츠를 Cubism에서
          정밀하게 마무리합니다.
        </p>
        {meshWarnings.length > 0 ? (
          <div className="analysis-banner status-no-face">
            <AlertCircle size={15} />
            <div>
              <strong>극단 포즈 · 메쉬 품질 경고 ({meshWarnings.length})</strong>
              {meshWarnings.map((w) => (
                <div key={w.partId} className="tiny">
                  {/* The check names the part by id (same text as the Rust one). */}
                  {w.warnings.join(" / ").replaceAll(`${w.partId}:`, `${partLabel(w.partId)}:`)}
                </div>
              ))}
            </div>
          </div>
        ) : (
          meshes.size > 0 && (
            <div className="analysis-banner status-detected">
              <span>극단 포즈(±30°) 및 구멍 횡단 메쉬 검증을 통과했습니다.</span>
            </div>
          )
        )}
        <button
          className="full"
          onClick={() => {
            setAdvancedPreview(false);
            setPlaying(false);
          }}
        >
          파츠 보정으로 돌아가기
          <ChevronRight size={14} />
        </button>
      </section>
    </>
  );
}
