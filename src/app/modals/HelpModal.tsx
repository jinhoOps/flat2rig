import { CircleHelp, Download } from "lucide-react";
import { downloadSpriteGuide } from "../../demo";
import type { Workspace } from "../useWorkspace";

/** Work order and shortcuts. */
export default function HelpModal({ ws }: { ws: Workspace }) {
  const { setGuideZoom, setModal, notify } = ws;
  return (
    <>
      <h2>작업 순서</h2>
      <div className="modal-actions-row">
        <button
          className="primary"
          onClick={() => {
            setGuideZoom("fit");
            setModal("spriteGuide");
          }}
        >
          <CircleHelp size={15} />
          권장 일러스트 · 텍스처 아틀라스 예시 확대 보기
        </button>
        <button
          onClick={() => {
            downloadSpriteGuide();
            notify("텍스처 아틀라스 준비 가이드 PNG를 저장했습니다.");
          }}
        >
          <Download size={14} />
          가이드 PNG 저장
        </button>
      </div>
      <ol className="help-list">
        <li>
          <strong>이미지 열기 (일반 LD / SD 치비)</strong>정면 흉상 PNG/JPEG를 준비합니다. 작업 해상도는 긴 변
          최대 2,048px입니다. 일반 등신과 SD 치비는 자동 판별되며 실루엣 패널에서 수동 전환할 수 있습니다.
        </li>
        <li>
          <strong>얼굴과 랜드마크 맞추기</strong>YOLOv3+HRNetV2가 얼굴과 28점 랜드마크를 자동 추출합니다. 다중
          얼굴 후보를 전환하거나 F/L로 수동 수정하세요.
        </li>
        <li>
          <strong>파츠 분리·클릭 보정</strong>MobileSAM과 랜드마크 하이브리드 분할을 실행하고 클릭
          보정(P)·브러시(B/E)로 다듬습니다.
        </li>
        <li>
          <strong>가림 보완·차이 확인</strong>가림 보완은 가시 마스크와 분리된 12px 인접색 외삽이며,
          눈·입·머리카락 내부 디테일은 생성되지 않으므로 필요시 PNG로 교체하세요.
        </li>
        <li>
          <strong>움직임 확인·내보내기</strong>윤곽·랜드마크 메쉬와 극단 포즈 경고를 점검한 뒤 Cubism용
          PSD·패키지를 내보냅니다.
        </li>
      </ol>
      <p className="muted tiny">
        열기 Ctrl+O · 저장 Ctrl+S · 내보내기 Ctrl+E · 실행 취소 Ctrl+Z · 다시 실행 Ctrl+Shift+Z · 확대/축소
        Ctrl+휠 · 맞춤 Ctrl+0 · 선택 V · 얼굴 F · 랜드마크 L · 클릭 보정 P · 브러시 B · 지우개 E
      </p>
    </>
  );
}
