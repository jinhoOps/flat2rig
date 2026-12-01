import { Box, Check, FileImage, FolderOpen, RefreshCw, Upload } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** External editor round trip and Cubism hand-off. */
export default function HandoffPanel({ ws }: { ws: Workspace }) {
  const { advancedPreview, total, busy, exportArtPsdForEdit, reimportPsdInput, csvInput, csv } = ws;
  return (
    <>
      <section className="handoff-card">
        <div className="section-title">
          <span>{advancedPreview ? "02" : "03"}</span>
          <h2>외부 편집기 왕복 (PhotoCraft · PSD)</h2>
        </div>
        <p className="muted tiny">
          숨은 영역이나 파츠 그림을 PhotoCraft 등 외부 편집기에서 수정한 뒤 다시 가져옵니다. 기존 랜드마크와
          리깅 설정은 유지됩니다.
        </p>
        <div className="two-buttons">
          <button disabled={!total || !!busy} onClick={exportArtPsdForEdit}>
            <Upload size={14} />
            외부 편집용 PSD 내보내기
          </button>
          <button disabled={!total || !!busy} onClick={() => reimportPsdInput.current?.click()}>
            <RefreshCw size={14} />
            수정된 PSD 다시 가져오기
          </button>
        </div>
      </section>
      <section className="handoff-card">
        <div className="section-title">
          <span>{advancedPreview ? "03" : "04"}</span>
          <h2>Cubism 내보내기 (고급)</h2>
        </div>
        <div className="export-item">
          <FileImage size={17} />
          <span>
            레이어드 PSD<small>기준(Rest) 파츠 이미지 · 원본 위치</small>
          </span>
          <Check size={13} />
        </div>
        <div className="export-item">
          <Box size={17} />
          <span>
            리깅 초안 + 작업 가이드
            <small>메쉬 · 랜드마크 · 변형 샘플</small>
          </span>
          <Check size={13} />
        </div>
        <button className="full" disabled={!!busy} onClick={() => csvInput.current?.click()}>
          <FolderOpen size={14} />
          {csv ? "Cubism CSV 샘플 연결됨" : "Cubism CSV 샘플 연결"}
        </button>
        <p className="muted tiny">
          활성 대체 눈·입 모양 및 표정·물리 설정은 .flat2rig에 저장됩니다. 기본 PSD에는 기준 파츠만 포함되며
          메쉬·키폼은 Cubism에서 적용합니다.
        </p>
      </section>
    </>
  );
}
