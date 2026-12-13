import { Box, Download, FileImage, Layers, Upload } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** Export choices. */
export default function ExportModal({ ws }: { ws: Workspace }) {
  const { project, total, approved, exportCurrentFramePng, exportStudioPack, exportArtPsdForEdit, output, remaining } = ws;
  return (
    <>
      <h2>내보내기</h2>
      <p>현재 표정 이미지(PNG) 또는 스튜디오 팩 · 후반 작업용 Cubism 자료를 내보냅니다.</p>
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
          <small>오버레이 제외 · 투명 배경 · 현재 자세/모양 반영</small>
        </span>
        <Download size={18} />
      </button>
      <button className="export-choice" onClick={exportStudioPack}>
        <span className="choice-icon">
          <Box size={22} />
        </span>
        <span>
          <strong>스튜디오 팩 (rig.json + .exp3.json)</strong>
          <small>47파츠 스키마 v2 · 표정 프리셋 · QA 진단 리포트 포함 (MIT)</small>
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
          <small>파츠 ID 레이어 보존 · 숨은 영역 포함 · 수정 후 다시 가져오기</small>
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
          <small>기준(Rest) 파츠 이미지 레이어 · normal 모드 · RGB 8bit</small>
        </span>
        <Download size={18} />
      </button>
      {remaining > 0 && (
        <p className="export-warning">확인하지 않은 파츠 {remaining}개의 상태는 작업 가이드에 기록합니다.</p>
      )}
      <p className="muted tiny">
        활성 대체 눈·입 모양 및 저장한 표정·물리 설정은 .flat2rig 프로젝트에만 저장됩니다. 기본 PSD에는 기준
        원본 파츠만 포함되며, 자체 메쉬·변형 키는 저장되지 않습니다. 실제 Cubism Editor 가져오기 호환성은 별도
        확인이 필요합니다.
      </p>
    </>
  );
}
