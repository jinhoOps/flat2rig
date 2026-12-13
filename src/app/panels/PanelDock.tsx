import { ChevronRight, Layers, SlidersHorizontal } from "lucide-react";
import ExpressionPanel from "../../components/ExpressionPanel";
import { REST } from "../../types";
import AdjustPanel from "../../components/AdjustPanel";
import PlaybackPanel from "../../components/PlaybackPanel";
import LayerPreparePanel from "../../workspace/LayerPreparePanel";
import { StepFooter } from "../../workspace/StepNav";
import LayersPanel from "../../workspace/LayersPanel";
import { selectLayerRow, selectLayerThumb } from "../../workspace/layers";
import { nextUnreviewed } from "../../workspace/workflow";
import HandoffPanel from "./HandoffPanel";
import ParameterPanel from "./ParameterPanel";
import PartPropertiesPanel from "./PartPropertiesPanel";
import AutoSeparationPanel from "../autoSeparation/AutoSeparationPanel";
import type { Workspace } from "../useWorkspace";

/** Right dock: properties of the current step, layers and the rail. */
export default function PanelDock({ ws }: { ws: Workspace }) {
  const {
    dockOpen,
    propsOpen,
    layersOpen,
    tab,
    project,
    parameters,
    projectTextures,
    meshes,
    busy,
    commitRig,
    beginDrag,
    previewDrag,
    commitDrag,
    setParameters,
    setSelected,
    setAdvancedPreview,
    changeTab,
    regenerateShapeAssets,
    exportCurrentFramePng,
    advancedPreview,
    setPlaying,
    trackingConfig,
    updateTrackingConfig,
    trackingNote,
    total,
    layerProject,
    remaining,
    runFaceAnalysis,
    part,
    goToUnreviewed,
    selectFaceCandidate,
    setModal,
    generate,
    selected,
    save,
    setLayersOpen,
    rows,
    editTarget,
    setEditTarget,
    toggleVisible,
    toggleGroupVisible,
    rowParts,
    addEmptyPart,
    addDynamicLayer,
    setDockOpen,
    setPropsOpen,
  } = ws;
  return (
    <aside className="ws-dock" aria-label="패널 도크">
      {dockOpen && (propsOpen || layersOpen) && (
        <div className="ws-dock-panels">
          {propsOpen && (
            <section className="ws-panel ws-props inspector" aria-label="속성">
              <div className="ws-panel-head">
                <span>
                  <SlidersHorizontal size={14} />
                  {tab === "prepare"
                    ? "준비 · 파츠 확인"
                    : tab === "expressions"
                      ? "표정 고르기 · 저장"
                      : tab === "adjust"
                        ? "눈 · 입 · 고개 조정"
                        : tab === "play"
                          ? "재생 · 저장"
                          : "고급 · 파츠 · Cubism"}
                </span>
              </div>
              <div className="inspector-scroll" key={tab}>
                {tab === "expressions" && project ? (
                  <ExpressionPanel
                    project={project}
                    parameters={parameters}
                    partTextures={projectTextures.partTextures}
                    meshes={meshes}
                    substituteTextures={projectTextures.substituteTextures}
                    busy={!!busy}
                    onCommit={commitRig}
                    onBeginDrag={beginDrag}
                    onPreviewDrag={previewDrag}
                    onCommitDrag={commitDrag}
                    onResetPoseToNeutral={() =>
                      setParameters({
                        ...(project.rigProfile?.neutralParameters ?? REST),
                      })
                    }
                    onOpenAdvancedParts={(partId) => {
                      if (partId) setSelected(partId);
                      setAdvancedPreview(false);
                      changeTab("advanced");
                    }}
                  />
                ) : tab === "adjust" && project ? (
                  <AdjustPanel
                    project={project}
                    parameters={parameters}
                    onChangeParameters={setParameters}
                    partTextures={projectTextures.partTextures}
                    meshes={meshes}
                    substituteTextures={projectTextures.substituteTextures}
                    busy={!!busy}
                    onCommit={commitRig}
                    onBeginDrag={beginDrag}
                    onPreviewDrag={previewDrag}
                    onCommitDrag={commitDrag}
                    onRegenerateShapeAssets={regenerateShapeAssets}
                    onOpenAdvancedParts={(partId) => {
                      if (partId) setSelected(partId);
                      setAdvancedPreview(false);
                      changeTab("advanced");
                    }}
                  />
                ) : tab === "play" && project ? (
                  <PlaybackPanel
                    project={project}
                    busy={!!busy}
                    onCommit={commitRig}
                    onBeginDrag={beginDrag}
                    onPreviewDrag={previewDrag}
                    onCommitDrag={commitDrag}
                    onExportPng={exportCurrentFramePng}
                    onEngineSetup={() => setModal("engine")}
                    trackingConfig={trackingConfig}
                    trackingNote={trackingNote}
                    onChangeTracking={updateTrackingConfig}
                  />
                ) : (
                  <>
                    {tab === "advanced" && (
                      <section>
                        <div className="section-title">
                          <span>00</span>
                          <h2>고급 작업 보기</h2>
                        </div>
                        <div className="seg" role="group" aria-label="고급 작업 보기">
                          <button
                            className={!advancedPreview ? "active" : ""}
                            disabled={!!busy}
                            onClick={() => {
                              setAdvancedPreview(false);
                              setPlaying(false);
                            }}
                          >
                            파츠 · 마스크 보정
                          </button>
                          <button
                            className={advancedPreview ? "active" : ""}
                            disabled={!total || !!busy}
                            onClick={() => setAdvancedPreview(true)}
                          >
                            메쉬 · 파라미터 확인
                          </button>
                        </div>
                      </section>
                    )}
                    {tab === "prepare" && project && layerProject && (
                      <LayerPreparePanel
                        project={project}
                        busy={!!busy}
                        remaining={remaining}
                        onAnalyze={() => runFaceAnalysis(null, false)}
                        onReview={() => {
                          if (!part || part.status === "approved" || part.status === "missing")
                            goToUnreviewed();
                          document.querySelector(".part-section")?.scrollIntoView({ block: "start" });
                        }}
                        onSelectFace={selectFaceCandidate}
                      />
                    )}
                    {tab === "prepare" && !layerProject && <AutoSeparationPanel ws={ws} />}
                    {(tab === "prepare" || (tab === "advanced" && !advancedPreview)) && (
                      <PartPropertiesPanel ws={ws} />
                    )}
                    {tab === "advanced" && advancedPreview && <ParameterPanel ws={ws} />}
                    {tab === "advanced" && <HandoffPanel ws={ws} />}
                  </>
                )}
              </div>
              <StepFooter
                tab={tab}
                hasParts={total > 0}
                busy={!!busy}
                onTab={changeTab}
                onExport={() => setModal("export")}
                onSave={save}
                onGenerate={layerProject ? undefined : () => generate(undefined, undefined, false, "full")}
              />
            </section>
          )}
          <section
            className={`ws-panel ws-layers${layersOpen ? "" : " is-collapsed"}`}
            aria-label="레이어 패널"
          >
            <div className="ws-panel-head">
              <button
                type="button"
                className="ws-panel-toggle"
                aria-expanded={layersOpen}
                onClick={() => setLayersOpen((v) => !v)}
              >
                <ChevronRight size={13} className={layersOpen ? "is-open" : ""} />
                <Layers size={14} />
                레이어
              </button>
              <span className="badge">{total.toString().padStart(2, "0")}</span>
            </div>
            {layersOpen && (
              <LayersPanel
                rows={rows}
                width={project?.width ?? 1}
                height={project?.height ?? 1}
                selected={selected}
                editTarget={editTarget}
                busy={!!busy}
                hasProject={!!project}
                partTextures={projectTextures.partTextures}
                missingParts={project?.layerSource?.missingDefaultParts}
                approved={total - remaining}
                total={total}
                onSelectRow={(row) => {
                  const next = selectLayerRow({ selected, editTarget }, row);
                  setSelected(next.selected);
                  setEditTarget(next.editTarget);
                }}
                onSelectThumb={(row, kind) => {
                  const next = selectLayerThumb({ selected, editTarget }, row, kind);
                  setSelected(next.selected);
                  setEditTarget(next.editTarget);
                }}
                onToggleVisible={toggleVisible}
                onToggleGroup={toggleGroupVisible}
                onNextUnreviewed={nextUnreviewed(rowParts, selected) ? goToUnreviewed : undefined}
                onAddPart={addEmptyPart}
                onAddDynamic={addDynamicLayer}
              />
            )}
          </section>
        </div>
      )}
      <div className="ws-rail" role="toolbar" aria-orientation="vertical" aria-label="패널">
        <button
          type="button"
          className={`tb-tool${dockOpen && propsOpen ? " is-active" : ""}`}
          aria-label="속성 패널"
          aria-pressed={dockOpen && propsOpen}
          title="속성 패널 표시/숨김"
          onClick={() => {
            if (!dockOpen) {
              setDockOpen(true);
              setPropsOpen(true);
            } else setPropsOpen((v) => !v);
          }}
        >
          <SlidersHorizontal size={16} />
        </button>
        <button
          type="button"
          className={`tb-tool${dockOpen && layersOpen ? " is-active" : ""}`}
          aria-label="레이어 패널"
          aria-pressed={dockOpen && layersOpen}
          title="레이어 패널 펼치기/접기"
          onClick={() => {
            if (!dockOpen) {
              setDockOpen(true);
              setLayersOpen(true);
            } else setLayersOpen((v) => !v);
          }}
        >
          <Layers size={16} />
        </button>
        <button
          type="button"
          className="tb-tool"
          aria-label={dockOpen ? "도크 접기" : "도크 펼치기"}
          title={dockOpen ? "도크 접기" : "도크 펼치기"}
          onClick={() => setDockOpen((v) => !v)}
        >
          <ChevronRight size={16} className={dockOpen ? "" : "is-flipped"} />
        </button>
      </div>
    </aside>
  );
}
