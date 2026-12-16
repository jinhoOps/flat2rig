import { X } from "lucide-react";
import HelpModal from "./HelpModal";
import AiPartsModal from "./AiPartsModal";
import SheetReportModal from "./SheetReportModal";
import WrongFolderModal from "./WrongFolderModal";
import PartsModal from "./PartsModal";
import ArtReimportModal from "./ArtReimportModal";
import SeeThroughSettingsModal from "./SeeThroughSettingsModal";
import MingSettingsModal from "./MingSettingsModal";
import UpdatesModal from "./UpdatesModal";
import SpriteGuideModal from "./SpriteGuideModal";
import RegenerateModal from "../autoSeparation/RegenerateModal";
import ModelsModal from "./ModelsModal";
import ReplaceWorkspaceModal from "./ReplaceWorkspaceModal";
import CloseAppModal from "./CloseAppModal";
import ReanalysisModal from "./ReanalysisModal";
import ExportModal from "./ExportModal";
import EngineModal from "../../engine-live/EngineModal";
import { goLive } from "../../engine-live/store";
import type { Workspace } from "../useWorkspace";

/** The open dialog. */
export default function ModalHost({ ws }: { ws: Workspace }) {
  const {
    setModal,
    setPendingArtReimport,
    modal,
    project,
    pendingReanalysis,
    pendingDrop,
    pendingArtReimport,
    changeTab,
  } = ws;
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setModal(null);
          setPendingArtReimport(null);
        }
      }}
    >
      <div
        className={`modal${modal === "spriteGuide" || modal === "parts" ? " modal-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={
          modal === "wrongFolder"
            ? "파츠 시트 폴더가 아니에요"
            : modal === "aiParts"
            ? "AI로 파츠 그림 만들기"
            : modal === "sheetReport"
              ? "파츠 시트 결과"
              : modal === "parts"
                ? "파츠 바꾸기"
                : modal === "engine"
            ? "라이브 엔진"
            : modal === "export"
            ? "내보내기"
            : modal === "help"
              ? "사용 가이드"
              : modal === "spriteGuide"
                ? "권장 일러스트 및 텍스처 아틀라스 예시"
                : modal === "reanalysis"
                  ? "랜드마크 재추출 확인"
                  : modal === "replaceWorkspace" || modal === "closeApp"
                    ? "워크스페이스 저장 확인"
                    : modal === "models"
                      ? "모델 관리"
                      : modal === "seethrough"
                        ? "See-through 외부 도구 설정"
                        : modal === "ming"
                          ? "Ming 레이어 분해 설정"
                        : modal === "artReimport"
                          ? "수정된 PSD 다시 가져오기"
                          : modal === "updates"
                            ? "앱 자동 업데이트"
                            : "파츠 재생성"
        }
      >
        <button
          className="modal-close icon-button"
          aria-label="닫기"
          onClick={() => {
            setModal(null);
            setPendingArtReimport(null);
          }}
        >
          <X size={19} />
        </button>
        {modal === "wrongFolder" ? (
          <WrongFolderModal ws={ws} />
        ) : modal === "aiParts" ? (
          <AiPartsModal ws={ws} />
        ) : modal === "sheetReport" ? (
          <SheetReportModal ws={ws} />
        ) : modal === "parts" ? (
          <PartsModal ws={ws} />
        ) : modal === "engine" ? (
          <EngineModal
            onShowStage={() => {
              setModal(null);
              if (project) changeTab("play");
            }}
            onStart={
              project
                ? () => {
                    setModal(null);
                    changeTab("play");
                    void goLive(project);
                  }
                : undefined
            }
          />
        ) : modal === "export" ? (
          <ExportModal ws={ws} />
        ) : modal === "reanalysis" && pendingReanalysis && project ? (
          <ReanalysisModal ws={ws} />
        ) : modal === "replaceWorkspace" && pendingDrop ? (
          <ReplaceWorkspaceModal ws={ws} />
        ) : modal === "closeApp" ? (
          <CloseAppModal ws={ws} />
        ) : modal === "models" ? (
          <ModelsModal ws={ws} />
        ) : modal === "regenerate" ? (
          <RegenerateModal ws={ws} />
        ) : modal === "spriteGuide" ? (
          <SpriteGuideModal ws={ws} />
        ) : modal === "updates" ? (
          <UpdatesModal ws={ws} />
        ) : modal === "seethrough" ? (
          <SeeThroughSettingsModal ws={ws} />
        ) : modal === "ming" ? (
          <MingSettingsModal ws={ws} />
        ) : modal === "artReimport" && pendingArtReimport ? (
          <ArtReimportModal ws={ws} />
        ) : (
          <HelpModal ws={ws} />
        )}
      </div>
    </div>
  );
}
