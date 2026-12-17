import { Box, Download, FileImage, Layers, Upload } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** Export choices. */
export default function ExportModal({ ws }: { ws: Workspace }) {
  const { project, total, approved, exportCurrentFramePng, exportArtPsdForEdit, output, remaining, exportProjectFile } = ws;
  return (
    <>
      <h2>내보내기</h2>
      <p>현재 표정 이미지(PNG) 또는 후반 작업용 Cubism 자료를 내보냅니다.</p>
      <div className="export-summary">
        <span>
          {project?.width} × {project?.height}px
        </span>
        <span>{total}개 파츠</span>
        <span>{approved}개 확인됨</span>
      </div>
      <button className="export-choice is-main" onClick={exportCurrentFramePng}>
        <span className="choice-icon">
          <FileImage size={22} />
        </span>
        <span>
          <strong>현재 표정 PNG</strong>
          <small>투명 배경 · 지금 보이는 자세와 표정 그대로</small>
        </span>
        <Download size={18} />
      </button>
      <h3 className="export-group">이어서 작업하기</h3>
      <button className="export-choice" onClick={exportArtPsdForEdit}>
        <span className="choice-icon">
          <Layers size={22} />
        </span>
        <span>
          <strong>외부 편집용 PSD (PhotoCraft 왕복)</strong>
          <small>PhotoCraft에서 고친 뒤 다시 가져오기 · 가려진 곳 포함</small>
        </span>
        <Upload size={18} />
      </button>
      <button className="export-choice" onClick={() => output("bundle")}>
        <span className="choice-icon">
          <Box size={22} />
        </span>
        <span>
          <strong>Cubism 인계 패키지</strong>
          <small>PSD · 파츠 PNG · 프로젝트 · JSON · CSV · 가이드</small>
        </span>
        <Download size={18} />
      </button>
      <button className="export-choice" onClick={() => output("psd")}>
        <span className="choice-icon">
          <FileImage size={22} />
        </span>
        <span>
          <strong>레이어드 PSD만</strong>
          <small>기본 모습의 파츠별 레이어 · RGB 8bit</small>
        </span>
        <Download size={18} />
      </button>
      <button className="export-choice" data-action="export-project" onClick={exportProjectFile}>
        <span className="choice-icon">
          <Box size={22} />
        </span>
        <span>
          <strong>.flat2rig 파일로 내보내기…</strong>
          <small>작업 전체를 원하는 곳에 따로 저장 · 다른 PC로 옮길 때</small>
        </span>
        <Download size={18} />
      </button>
      {remaining > 0 && (
        <p className="export-warning">확인하지 않은 파츠 {remaining}개의 상태는 작업 가이드에 기록합니다.</p>
      )}
      <p className="muted tiny">
        바꾼 눈·입 모양, 표정, 물리 설정은 프로젝트에 저장됩니다. PSD에는 기본 파츠 그림만 들어가고 움직임
        설정은 들어가지 않습니다. Cubism Editor에서 잘 열리는지는 직접 확인해 주세요.
      </p>
    </>
  );
}
