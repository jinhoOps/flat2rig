import { isExperimentalAutoProject } from "../../workspace/layers";
import { AlertCircle, ChevronRight, Layers, ScanFace, Settings, Sparkles } from "lucide-react";
import { type LandmarkId } from "../../types";
import { desktop, getModelStatus } from "../../native";
import StagePipeline from "./StagePipeline";
import TemplateStylePanel from "./TemplateStylePanel";
import type { Workspace } from "../useWorkspace";

/** Experimental single-image separation (frozen): landmarks, settings and runs. */
export default function AutoSeparationPanel({ ws }: { ws: Workspace }) {
  const {
    project,
    busy,
    psdInput,
    runSeeThroughDecompose,
    runFaceAnalysis,
    selectFaceCandidate,
    modelPath,
    tolerance,
    setTolerance,
    detailMode,
    setDetailMode,
    total,
    setModal,
    templateMode,
    setTemplateMode,
    hairSplit,
    setHairSplit,
    setModelStatus,
    modelStatus,
    openSeeThroughSettings,
    seeThroughStatus,
    seeThroughDir,
  } = ws;
  return (
    <>
      {isExperimentalAutoProject(project) && (
        <div className="exp-banner" role="note">
          <div className="exp-banner-head">
            <AlertCircle size={14} />
            <strong>실험 경로 · 내장 단일 이미지 자동 분리</strong>
          </div>
          <p>
            규칙 기반 자동 분리는 시연·폴백용이며 경계·숨은 영역 오차가 남을 수 있습니다. 정확한 파츠 분리는
            레이어 PSD 또는 See-through 분해를 권장합니다.
          </p>
          <div className="two-buttons compact">
            <button type="button" disabled={!!busy} onClick={() => psdInput.current?.click()}>
              레이어 PSD 열기
            </button>
            <button type="button" disabled={!!busy} onClick={() => void runSeeThroughDecompose()}>
              See-through로 분해
            </button>
          </div>
        </div>
      )}
      <section>
        <div className="section-title">
          <span>01</span>
          <h2>얼굴 · 파츠 초안</h2>
        </div>
        <p className="muted">자동 검출 후 수동 드래그로 눈·입·crown을 보정하세요.</p>
        <button className="full" disabled={!project || !!busy} onClick={() => runFaceAnalysis(null, false)}>
          <ScanFace size={15} />
          얼굴 · 랜드마크 자동 검출
        </button>
        {project?.analysisNote && (
          <div className={`analysis-banner status-${project.analysisStatus ?? "idle"}`}>
            <span>{project.analysisNote}</span>
          </div>
        )}
        {project?.faceCandidates && project.faceCandidates.length > 1 && (
          <div className="candidate-list">
            <span className="field-label">검출된 얼굴 후보 ({project.faceCandidates.length})</span>
            <div className="candidate-pills">
              {project.faceCandidates.map((cand) => (
                <button
                  key={cand.id}
                  className={`compact-pill ${(project.selectedFaceId ?? 0) === cand.id ? "active" : ""}`}
                  disabled={!!busy}
                  onClick={() => selectFaceCandidate(cand.id)}
                >
                  #{cand.id + 1} · {Math.round(cand.score * 100)}%
                </button>
              ))}
            </div>
          </div>
        )}
        {project?.landmarkProvenance && (
          <div className="provenance-row">
            {(["eyeR", "eyeL", "mouth", "chin", "crown"] as LandmarkId[]).map((k) => {
              const src = project.landmarkProvenance![k];
              return (
                <span key={k} className={`prov-chip prov-${src}`} title={`${k}: ${src}`}>
                  {k}·{src === "manual" ? "수동" : src === "estimated" ? "추정" : src === "layer" ? "레이어" : "모델"}
                </span>
              );
            })}
          </div>
        )}
        <details className="ux-more">
          <summary>분리 세부 설정</summary>
          <label className="field-label">
            배경 제거
            <span>{modelPath ? "ONNX" : tolerance === 0 ? "알파 유지" : "테두리 색상"}</span>
          </label>
          <input
            aria-label="배경 제거 허용값"
            type="range"
            min="0"
            max="120"
            value={tolerance}
            disabled={!!busy}
            onChange={(e) => setTolerance(+e.target.value)}
          />
          <div className="range-ends">
            <span>유지</span>
            <span>유사색 제거 {tolerance}</span>
          </div>
          <div className="field-label">
            분할 단위
            <span>{detailMode === "parent" ? "통합(눈·입)" : "세부 파츠"}</span>
          </div>
          <div className="seg" role="group" aria-label="분할 단위">
            <button
              className={detailMode === "detail" ? "active" : ""}
              disabled={!!busy}
              onClick={() => {
                if (detailMode !== "detail") {
                  setDetailMode("detail");
                  if (total > 0) setModal("regenerate");
                }
              }}
            >
              세부 파츠
            </button>
            <button
              className={detailMode === "parent" ? "active" : ""}
              disabled={!!busy}
              onClick={() => {
                if (detailMode !== "parent") {
                  setDetailMode("parent");
                  if (total > 0) setModal("regenerate");
                }
              }}
            >
              눈·입 통합
            </button>
          </div>
          <div className="check-options">
            {detailMode === "detail" && (
              <label>
                <input
                  type="checkbox"
                  checked={templateMode}
                  disabled={!!busy}
                  onChange={(e) => {
                    setTemplateMode(e.target.checked);
                    if (total > 0) setModal("regenerate");
                  }}
                />
                실루엣 스타일 매칭 (LD/SD 모션 보완)
              </label>
            )}
            <label>
              <input
                type="checkbox"
                checked={hairSplit}
                disabled={!!busy}
                onChange={(e) => {
                  setHairSplit(e.target.checked);
                  if (total > 0) setModal("regenerate");
                }}
              />
              다중 머리카락 분리 (앞·옆·뒷머리)
            </label>
          </div>
          {detailMode === "detail" && templateMode && <TemplateStylePanel ws={ws} />}
        </details>
        {<StagePipeline ws={ws} />}
        <details className="ux-more">
          <summary>모델 · 외부 도구</summary>
          <button
            className="model-button"
            style={{ marginTop: 8 }}
            disabled={!!busy}
            onClick={() => {
              if (desktop)
                void getModelStatus()
                  .then(setModelStatus)
                  .catch(() => {});
              setModal("models");
            }}
          >
            <Settings size={15} />
            <span>
              ONNX 모델 관리 ({modelStatus.filter((m) => m.hashMatches).length}/{modelStatus.length || 5})
              <small>
                {desktop ? "MobileSAM · HRNet · YOLOv3 · U2NetP" : "데스크톱 앱에서 ONNX 연결/다운로드"}
              </small>
            </span>
            <ChevronRight size={14} />
          </button>
          <button
            className="model-button"
            style={{ marginTop: 8 }}
            disabled={!!busy}
            onClick={openSeeThroughSettings}
          >
            <Layers size={15} />
            <span>
              See-through 외부 도구 설정
              <small>
                {seeThroughStatus?.installed
                  ? "연결됨 (OpenRAIL++, 외부 실행)"
                  : seeThroughDir.trim()
                    ? "경로 확인 필요 (미번들)"
                    : "선택 기능 · 미설정"}
              </small>
            </span>
            <ChevronRight size={14} />
          </button>
        </details>
        <div className="note">
          <Sparkles size={13} />
          <span>MobileSAM + 랜드마크 분할 후 클릭 보정(P)과 브러시로 세부 경계를 다듬으세요.</span>
        </div>
      </section>
    </>
  );
}
