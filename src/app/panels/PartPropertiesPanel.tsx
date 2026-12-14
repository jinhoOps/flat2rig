import {
  diagnosticLabel,
  fillLinesLabel,
  fillRegionLabel,
  fillSynthLabel,
  partProvenanceLabel,
} from "../labels";
import { bounds } from "../../engine";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Crosshair,
  Eraser,
  MousePointer2,
  Plus,
  Sparkles,
  Upload,
} from "lucide-react";
import { type BlendMode, isHairPart } from "../../types";
import ExposureWarningsPanel, { type WorstPosePreset } from "../../workspace/ExposureWarningsPanel";
import type { Workspace } from "../useWorkspace";
import { partLabel } from "../../types";

/** Review state, masks, prompts and hidden area of the selected part. */
export default function PartPropertiesPanel({ ws }: { ws: Workspace }) {
  const {
    part,
    busy,
    project,
    toggleApproved,
    remaining,
    patchPart,
    tool,
    setTool,
    subtractHairOnPrompt,
    setSubtractHairOnPrompt,
    promptResult,
    clearPartPrompts,
    promptCandidateIdx,
    selectPromptCandidate,
    overlay,
    setOverlay,
    solo,
    setSolo,
    tab,
    exposureOverlay,
    toggleExposureOverlay,
    textureViewMode,
    setTextureViewMode,
    selected,
    exposureData,
    activeWorstPoseId,
    setParameters,
    setPlaying,
    setAdvancedPreview,
    setActiveWorstPoseId,
    setSelected,
    exportArtPsdForEdit,
    fillPart,
    defaultFillRadius,
    partInput,
    fillCriticalOcclusions,
    clearFillMask,
    shiftPart,
  } = ws;
  return (
    <section className="part-section">
      <div className="section-title">
        <span>02</span>
        <h2>선택 파츠 보정</h2>
      </div>
      {part ? (
        <>
          <div className="selected-part-title">
            <i style={{ background: part.color }} />
            <strong>{partLabel(part.id, part.name)}</strong>
            <span>
              {part.status === "approved" ? "확인됨" : part.status === "missing" ? "미해당" : "초안"}
            </span>
          </div>
          <div className="provenance-row">
            <span
              className={`prov-chip prov-${part.provenance ?? "geometry"}`}
              title="생성 출처 (검토 상태와 별개)"
            >
              출처·{partProvenanceLabel(part.provenance)}
              {part.confidence !== undefined && part.confidence > 0
                ? ` ${(part.confidence * 100).toFixed(0)}%`
                : ""}
            </span>
            {part.fillKind && part.fillKind !== "none" && (
              <span className="prov-chip prov-estimated">
                보완·{part.fillKind === "external" ? "외부PNG" : "인접외삽"}
              </span>
            )}
            {part.fillMask && part.fillKind !== "external" && (
              <span
                className={`prov-chip ${part.fillSynth === "diffusion" || !part.fillRegion ? "prov-danger" : "prov-estimated"}`}
                title={`${fillSynthLabel(part.fillSynth)} · ${fillLinesLabel(part.fillLines)}`}
              >
                유형·{fillRegionLabel(part.fillRegion)}
              </span>
            )}
            {part.diagnostics?.map((diag) => (
              <span key={diag} className="prov-chip prov-danger">
                {diagnosticLabel(diag)}
              </span>
            ))}
          </div>
          <button
            className={`full approve ${part.status === "approved" ? "is-approved" : ""}`}
            disabled={!!busy || !bounds(part.mask, project!.width, project!.height)}
            onClick={toggleApproved}
          >
            <Check size={15} />
            {part.status === "approved"
              ? "확인 완료 · 클릭하여 해제"
              : remaining > 1
                ? "확인하고 다음 파츠"
                : "이 파츠 확인 완료"}
          </button>
          <button
            className="text-button small part-missing"
            disabled={!!busy}
            onClick={() =>
              patchPart({
                status: part.status === "missing" ? "draft" : "missing",
              })
            }
          >
            {part.status === "missing" ? "미해당 해제" : "원본에 없는 파츠로 표시"}
          </button>
          <label className="field-label" htmlFor="part-name">
            레이어 이름
          </label>
          <input
            id="part-name"
            type="text"
            key={part.id + part.name}
            defaultValue={partLabel(part.id, part.name)}
            disabled={!!busy}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== partLabel(part.id, part.name)) patchPart({ name });
            }}
          />
          <div className="field-label">마스크 고치기</div>
          <div className="seg" role="group" aria-label="마스크 고치기 도구">
            <button
              className={tool === "prompt" ? "active" : ""}
              disabled={!!busy}
              onClick={() => setTool("prompt")}
              title="좌클릭: 포함(+), 우클릭/Alt+클릭: 제외(-)"
            >
              <Crosshair size={14} />
              클릭 보정
            </button>
            <button
              className={tool === "add" ? "active" : ""}
              disabled={!!busy}
              onClick={() => setTool("add")}
            >
              <Plus size={14} />
              추가
            </button>
            <button
              className={tool === "erase" ? "active" : ""}
              disabled={!!busy}
              onClick={() => setTool("erase")}
            >
              <Eraser size={14} />
              제거
            </button>
          </div>
          {isHairPart(part) && (
            <div className="check-options">
              <label>
                <input
                  type="checkbox"
                  checked={subtractHairOnPrompt}
                  disabled={!!busy}
                  onChange={(e) => setSubtractHairOnPrompt(e.target.checked)}
                />
                클릭 추출 시 기존 머리카락에서 겹침 빼기
              </label>
            </div>
          )}
          {(promptResult?.partId === part.id || (part.prompts && part.prompts.length > 0)) && (
            <div className="prompt-card">
              <div className="prompt-card-head">
                <span>프롬프트 점 {part.prompts?.length ?? 0}개</span>
                <button className="text-button small" disabled={!!busy} onClick={clearPartPrompts}>
                  점 초기화
                </button>
              </div>
              {promptResult?.partId === part.id && (
                <div className="candidate-pills">
                  {promptResult.candidates.map((cand) => (
                    <button
                      key={cand.index}
                      className={`compact-pill ${promptCandidateIdx === cand.index ? "active" : ""}`}
                      disabled={!!busy}
                      onClick={() => selectPromptCandidate(cand.index)}
                    >
                      후보 #{cand.index + 1} · {(cand.iouScore * 100).toFixed(0)}%
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="field-label">화면에 표시</div>
          <div className="check-options">
            <label>
              <input type="checkbox" checked={overlay} onChange={(e) => setOverlay(e.target.checked)} />
              마스크 색상 표시
            </label>
            <label>
              <input type="checkbox" checked={solo} onChange={(e) => setSolo(e.target.checked)} />
              선택 파츠만 보기
            </label>
            {tab === "advanced" && (
              <label title="허용 모션(공유 포즈 포락선) 전체에서 숨은 영역이 드러나는 빈도: 노랑(드묾)→빨강(항상), 옅은 파랑=드러나지 않는 숨은 영역(유지), 자홍=갇힌 구멍">
                <input
                  type="checkbox"
                  checked={exposureOverlay}
                  disabled={!!busy || !project?.parts.length}
                  onChange={(e) => toggleExposureOverlay(e.target.checked)}
                />
                노출 빈도 히트맵
              </label>
            )}
          </div>
          {tab === "prepare" && (
            <div
              className="ew-segmented"
              role="group"
              aria-label="텍스처 보기 모드"
              style={{ marginBottom: 8 }}
            >
              <button
                type="button"
                className={textureViewMode === "visible" ? "active" : ""}
                aria-pressed={textureViewMode === "visible"}
                onClick={() => setTextureViewMode("visible")}
              >
                가시 원화
              </button>
              <button
                type="button"
                className={textureViewMode === "effective" ? "active" : ""}
                aria-pressed={textureViewMode === "effective"}
                onClick={() => setTextureViewMode("effective")}
              >
                유효 전체 (숨은 영역 포함)
              </button>
            </div>
          )}
          {tab === "advanced" && project && (
            <ExposureWarningsPanel
              parts={project.parts}
              selected={selected}
              exposureResult={exposureData?.parts === project.parts ? exposureData.result : null}
              busy={!!busy}
              textureViewMode={textureViewMode}
              onTextureViewModeChange={setTextureViewMode}
              activeWorstPoseId={activeWorstPoseId}
              onApplyWorstPose={(preset: WorstPosePreset) => {
                setParameters({ ...preset.parameters });
                setPlaying(false);
                setAdvancedPreview(true);
                setActiveWorstPoseId(preset.id);
              }}
              onSelectPart={(id) => setSelected(id)}
              onExportArtPsd={exportArtPsdForEdit}
            />
          )}
          <details className="ux-more" open={tab === "advanced"}>
            <summary>가림 보완 · 순서 · 합성</summary>
            <div className="two-buttons">
              <button disabled={!!busy} onClick={fillPart}>
                <Sparkles size={14} />
                가림 보완 ({defaultFillRadius(part)}px)
              </button>
              <button disabled={!!busy} onClick={() => partInput.current?.click()}>
                <Upload size={14} />
                PNG 교체
              </button>
            </div>
            <button
              className="text-button small"
              disabled={!!busy}
              onClick={fillCriticalOcclusions}
              style={{ marginTop: 4 }}
            >
              얼굴·목·뒷머리 가림 일괄 보완 (모션 비례)
            </button>
            {part.fillMask && (
              <div className="analysis-banner status-model-missing">
                <div>
                  <div>
                    <strong>가림 보완({part.fillKind ?? "neighbor"})</strong> 가시 마스크와 분리 저장됨
                  </div>
                  <small>
                    영역 유형: {fillRegionLabel(part.fillRegion)} · 숨은 색 합성:{" "}
                    {fillSynthLabel(part.fillSynth)} · 숨은 선화: {fillLinesLabel(part.fillLines)}
                  </small>
                  {(part.id.startsWith("eye") ||
                    part.id.startsWith("mouth") ||
                    part.id.startsWith("hair")) && (
                    <small>
                      인접 픽셀 외삽만 적용되며 가려진 눈·입·머리카락 내부 디테일은 복원되지 않습니다.
                    </small>
                  )}
                  <button className="text-button small" disabled={!!busy} onClick={clearFillMask}>
                    보완 영역만 제거
                  </button>
                </div>
              </div>
            )}
            <div className="two-buttons compact">
              <button disabled={!!busy} onClick={() => shiftPart(1)}>
                <ArrowUp size={13} />
                앞으로
              </button>
              <button disabled={!!busy} onClick={() => shiftPart(-1)}>
                <ArrowDown size={13} />
                뒤로
              </button>
            </div>
            <label
              className="field-row"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                marginTop: 6,
                marginBottom: 6,
              }}
            >
              <span className="tiny">합성 모드 (PSD는 일반만)</span>
              <select
                aria-label="레이어 합성 모드"
                disabled={!!busy}
                value={part.blendMode ?? "normal"}
                onChange={(e) =>
                  patchPart({
                    blendMode: e.target.value as BlendMode,
                  })
                }
              >
                <option value="normal">일반 (Normal)</option>
                <option value="multiply">곱하기 (Multiply)</option>
                <option value="additive">가산 (Additive)</option>
              </select>
            </label>
          </details>
        </>
      ) : (
        <div className="placeholder-info">
          <MousePointer2 size={21} />
          <p>
            레이어를 선택하면
            <br />
            보정 도구가 표시됩니다.
          </p>
        </div>
      )}
    </section>
  );
}
