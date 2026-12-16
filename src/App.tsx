import { CircleHelp, FileImage, ImagePlus, RefreshCw, Replace, Save, Upload } from "lucide-react";
import { readCsvTemplate } from "./io";
import MenuBar from "./workspace/MenuBar";
import { BrandMark } from "./brand/Brand";
import OptionsBar from "./workspace/OptionsBar";
import Toolbox from "./workspace/Toolbox";
import StepNav from "./workspace/StepNav";
import PsdMappingPanel from "./workspace/PsdMappingPanel";
import Viewport from "./Viewport";
import CatProgress from "./workspace/CatProgress";
import { cancelAnalysis, desktop } from "./native";
import DoneToast from "./workspace/DoneToast";
import TransportBar from "./workspace/TransportBar";
import StatusBar from "./workspace/StatusBar";
import ModalHost from "./app/modals/ModalHost";
import PanelDock from "./app/panels/PanelDock";
import WelcomeScreen from "./app/panels/WelcomeScreen";
import { useWorkspace } from "./app/useWorkspace";
import { closeNow, useCloseGuard } from "./app/closeGuard";
import SaveStatus from "./app/panels/SaveStatus";
import ModeSwitch from "./app/ModeSwitch";
import { requestMode } from "./app/mode";
import LiveStage from "./engine-live/LiveStage";
import { useStage } from "./engine-live/useStage";

export default function App() {
  const ws = useWorkspace();
  // On desktop, closing saves into the library and asks only when that fails.
  useCloseGuard(
    ws.dirty,
    () => {
      if (!ws.library.available) return ws.setModal("closeApp");
      void ws.library.flush().then((saved) => (saved ? closeNow() : ws.setModal("closeApp")));
    },
    ws.library.available ? ws.library.flush : undefined,
  );
  const {
    dragging,
    focusMode,
    theme,
    dragDepth,
    busy,
    modal,
    setDragging,
    setError,
    openIncomingFile,
    input,
    openImage,
    psdInput,
    openPsd,
    openInput,
    reimportPsdInput,
    inspectArtPsdReimport,
    projectInput,
    openProjectFile,
    partInput,
    replacePart,
    csvInput,
    sheetsInput,
    openSheets,
    task,
    setCsv,
    notify,
    menus,
    project,
    dirty,
    appVersion,
    updateInfo,
    openUpdates,
    checkingUpdate,
    setModal,
    save,
    total,
    tab,
    tool,
    navTool,
    preview,
    isRigStage,
    radius,
    setRadius,
    setTool,
    editTarget,
    part,
    historyCount,
    undo,
    redo,
    viewToggles,
    zoom,
    zoomOut,
    zoomIn,
    setZoom,
    dockOpen,
    propsOpen,
    layersOpen,
    setNavTool,
    captionMode,
    stepCtx,
    changeTab,
    psdSession,
    setPsdSession,
    generateFromPsd,
    selected,
    original,
    overlay,
    fillOverlay,
    exposureImage,
    compareDiff,
    wire,
    solo,
    textureViewMode,
    playing,
    parameters,
    meshes,
    projectTextures,
    start,
    move,
    end,
    commitBrushMask,
    taskProgress,
    controller,
    setBusy,
    doneNotice,
    setDoneNotice,
    expressionIndex,
    setPlaying,
    stepExpression,
    resetToNeutral,
    meshing,
    message,
    error,
  } = ws;
  const stageOn = useStage(project?.createdAt);
  const liveStage = stageOn && (!project || tab === "play");

  return (
    <div
      className={`app ws-app${dragging ? " is-dragging" : ""}${focusMode ? " is-focus" : ""}`}
      data-theme={theme}
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        dragDepth.current++;
        if (!busy && !modal) setDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = busy || modal ? "none" : "copy";
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        if (busy || modal) return;
        const files = Array.from(e.dataTransfer.files);
        if (files.length !== 1) {
          setError("PNG, JPG 이미지, 레이어 PSD 또는 .flat2rig 파일 한 개를 놓으세요.");
          return;
        }
        openIncomingFile(files[0]);
      }}
    >
      {dragging && (
        <div className="drop-target" role="status" aria-live="polite">
          <div className="drop-card">
            <ImagePlus size={22} />
            <strong>레이어 PSD · 일러스트 · 프로젝트 놓기</strong>
            <span>PSD · PNG · JPG · .flat2rig 한 개</span>
          </div>
        </div>
      )}
      <input
        aria-label="이미지 파일 입력"
        ref={input}
        type="file"
        hidden
        accept="image/png,image/jpeg"
        onChange={(e) => {
          openImage(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        aria-label="레이어 PSD 파일 입력"
        ref={psdInput}
        type="file"
        hidden
        accept=".psd,image/vnd.adobe.photoshop"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) openPsd(file);
        }}
      />
      <input
        aria-label="파일 열기 입력"
        ref={openInput}
        type="file"
        hidden
        accept=".psd,.flat2rig,image/vnd.adobe.photoshop"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) openIncomingFile(file);
        }}
      />
      <input
        aria-label="파츠 시트 폴더 입력"
        ref={sheetsInput}
        type="file"
        hidden
        multiple
        // A folder, not files: React has no type for the attribute.
        {...{ webkitdirectory: "" }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) openSheets(files);
        }}
      />
      <input
        aria-label="수정된 PSD 다시 가져오기 입력"
        ref={reimportPsdInput}
        type="file"
        hidden
        accept=".psd,image/vnd.adobe.photoshop"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) inspectArtPsdReimport(file);
        }}
      />
      <input
        aria-label="프로젝트 파일 입력"
        ref={projectInput}
        type="file"
        hidden
        accept=".flat2rig"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) openProjectFile(file);
        }}
      />
      <input
        aria-label="파츠 PNG 입력"
        ref={partInput}
        type="file"
        hidden
        accept="image/png"
        onChange={(e) => {
          replacePart(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        aria-label="Cubism CSV 샘플 입력"
        ref={csvInput}
        type="file"
        hidden
        accept=".csv"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f)
            void task("CSV 형식 확인 중", async () => {
              const t = readCsvTemplate(await f.text());
              setCsv(t);
              notify("CSV 샘플을 연결했습니다. 이 세션의 내보내기에 적용됩니다.");
            });
        }}
      />
      <header className="ws-titlebar topbar">
        <MenuBar menus={menus}>
          <a className="brand ws-brand" href="#" onClick={(e) => (e.preventDefault(), requestMode("home"))} aria-label="시작 화면">
            <BrandMark />
          </a>
        </MenuBar>
        <span className="project-title ws-title">
          {project?.name ?? "새 프로젝트"}
          {ws.library.available ? (
            project && <SaveStatus saving={ws.library.saving} dirty={dirty} savedAt={ws.library.savedAt} />
          ) : (
            dirty && <i className="dirty-dot" aria-label="저장하지 않은 변경" />
          )}
          <span className="version">v{appVersion}</span>
        </span>
        <div className="header-actions ws-actions">
          <ModeSwitch mode="work" />
          {updateInfo?.status === "available" && (
            <button
              className="compact-pill active"
              disabled={!!busy}
              onClick={openUpdates}
              title="앱 버전 확인 및 자동 업데이트"
            >
              <RefreshCw size={14} className={checkingUpdate ? "spin" : ""} />
              <span className="ws-btn-text">
                {updateInfo.latestVersion ? `업데이트 v${updateInfo.latestVersion}` : "업데이트"}
              </span>
            </button>
          )}
          <button
            className="icon-button"
            aria-label="사용 가이드"
            title="사용 가이드"
            onClick={() => setModal("help")}
          >
            <CircleHelp size={17} />
          </button>
          <button data-action="replace-parts" disabled={!total || !!busy} onClick={() => setModal("parts")} title="눈웃음 · 입만 다른 그림으로 바꾸기">
            <Replace size={15} />
            파츠 바꾸기
          </button>
          <button data-action="save" disabled={!project || !!busy} onClick={save} title="저장 (Ctrl+S)">
            <Save size={15} />
            저장
          </button>
          <button
            data-action="header-export"
            disabled={!total || !!busy}
            onClick={() => setModal("export")}
            title="내보내기 (Ctrl+E)"
          >
            <Upload size={15} />
            내보내기
          </button>
        </div>
      </header>
      {!focusMode && (
        <OptionsBar
          tab={tab}
          tool={tool}
          navTool={navTool}
          preview={preview}
          isRigStage={isRigStage}
          hasProject={!!project}
          busy={!!busy}
          radius={radius}
          onRadius={setRadius}
          onTool={setTool}
          editTarget={editTarget}
          selectedName={!preview ? part?.name : undefined}
          selectedColor={part?.color}
          canUndo={!!historyCount[0]}
          canRedo={!!historyCount[1]}
          onUndo={undo}
          onRedo={redo}
          toggles={viewToggles}
          zoom={zoom}
          onZoomOut={zoomOut}
          onZoomIn={zoomIn}
          onFit={() => setZoom(1)}
        />
      )}
      <div className={`ws-body${dockOpen && (propsOpen || layersOpen) ? "" : " is-dock-collapsed"}`}>
        {!focusMode && (
          <Toolbox
            tool={tool}
            navTool={navTool}
            editEnabled={!preview}
            hasParts={!!total}
            hasProject={!!project}
            busy={!!busy}
            onTool={setTool}
            onNav={setNavTool}
          />
        )}
        <main className="ws-center editor">
          {!focusMode && project && (
            <div className="ws-doctabs">
              <div
                className="ws-doctab is-active"
                title={`${project.name} · ${project.width} × ${project.height}px`}
              >
                <FileImage size={13} />
                <span className="ws-doctab-name">{project.name}</span>
                <span className="ws-doctab-mode">{captionMode}</span>
              </div>
              <StepNav tab={tab} ctx={stepCtx} busy={!!busy} onTab={changeTab} />
            </div>
          )}
          <div className={`stage ${busy ? "working" : ""}`} aria-busy={busy ? true : undefined}>
            {psdSession && (
              <PsdMappingPanel
                session={psdSession}
                busy={!!busy}
                onChange={(mappings) => setPsdSession((s) => (s ? { ...s, mappings } : s))}
                onToggleSeeThroughOrder={(applySeeThroughOrderFix) =>
                  setPsdSession((s) => (s ? { ...s, applySeeThroughOrderFix } : s))
                }
                onGenerate={generateFromPsd}
                onCancel={() => {
                  setPsdSession(null);
                  notify("PSD 매핑을 취소했습니다. 현재 작업은 그대로입니다.");
                }}
              />
            )}
            {liveStage ? (
              <LiveStage project={project} onSetup={() => setModal("engine")} />
            ) : project ? (
              <Viewport
                project={project}
                selected={selected}
                tool={tool}
                radius={radius}
                zoom={zoom}
                original={original}
                overlay={overlay}
                fillOverlay={fillOverlay}
                exposureOverlay={tab === "advanced" ? exposureImage : null}
                compareDiff={compareDiff}
                wire={wire}
                solo={solo}
                textureViewMode={textureViewMode}
                preview={preview}
                playing={playing}
                cleanStage={tab === "play"}
                parameters={parameters}
                meshes={meshes}
                sharedTextures={projectTextures}
                onStart={start}
                onMove={move}
                onEnd={end}
                onCommitMask={commitBrushMask}
                navTool={navTool}
                onZoomStep={(d) => (d > 0 ? zoomIn() : zoomOut())}
              />
            ) : psdSession ? null : (
              <WelcomeScreen ws={ws} />
            )}
            {busy && (
              <div className="busy-overlay" aria-busy="true">
                <div>
                  <CatProgress label={busy} fraction={taskProgress.fraction} step={taskProgress.step} />
                  <strong>{busy}</strong>
                  <p>이미지는 이 기기에서 처리됩니다.</p>
                  <button
                    onClick={() => {
                      controller.current?.abort();
                      void cancelAnalysis();
                      setBusy("취소 요청됨 · 처리 결과 폐기 대기");
                    }}
                  >
                    취소
                  </button>
                </div>
              </div>
            )}
            {doneNotice && !busy && (
              <DoneToast key={doneNotice.id} notice={doneNotice} onClose={() => setDoneNotice(null)} />
            )}
          </div>
          {!focusMode && !liveStage && project && isRigStage && total > 0 && (
            <TransportBar
              playing={playing}
              busy={!!busy}
              expression={project.expressions[expressionIndex]?.name ?? "기본"}
              index={expressionIndex}
              count={project.expressions.length}
              onTogglePlay={() => setPlaying((v) => !v)}
              onStep={stepExpression}
              onReset={resetToNeutral}
            />
          )}
        </main>
        {!focusMode && <PanelDock ws={ws} />}
      </div>
      <StatusBar
        zoom={zoom}
        width={project?.width}
        height={project?.height}
        parts={total}
        vertices={[...meshes.values()].reduce((n, m) => n + m.vertices.length, 0)}
        meshing={meshing}
        message={message}
        error={error}
        busy={busy}
        progress={taskProgress}
        place={desktop ? "로컬 처리" : "브라우저 미리보기"}
        onFit={() => setZoom(1)}
      />
      {modal && <ModalHost ws={ws} />}
    </div>
  );
}
