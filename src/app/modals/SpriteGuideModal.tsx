import { demoFile, downloadSpriteGuide } from "../../demo";
import { Download } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** Recommended illustration and texture atlas. */
export default function SpriteGuideModal({ ws }: { ws: Workspace }) {
  const { guideZoom, setGuideZoom, spriteGuideUrl, setModal, notify, openImage } = ws;
  return (
    <>
      <div className="sprite-guide-head-row">
        <div>
          <span className="eyebrow">TEXTURE ATLAS PREPARATION GUIDE</span>
          <h2>권장 일러스트 구도 &amp; LD/SD 실루엣 21파츠 텍스처 아틀라스</h2>
        </div>
        <div className="sprite-guide-zoom-controls" role="group" aria-label="아틀라스 배율">
          {(["fit", 100, 150, 200] as const).map((level) => (
            <button
              key={String(level)}
              className={`compact-pill${guideZoom === level ? " active" : ""}`}
              onClick={() => setGuideZoom(level)}
            >
              {level === "fit" ? "창 맞춤" : `${level}%`}
            </button>
          ))}
        </div>
      </div>
      <p>
        일반 등신(LD)과 SD 치비(2~3등신)를 자동 구분해 모션 예비 파츠(원형 동공·눈꺼풀·입안·뒷머리)까지
        구성합니다. 배율 버튼이나 이미지를 클릭해 크게 확대해 확인하세요.
      </p>
      {spriteGuideUrl && (
        <div className="sprite-guide-viewport">
          <img
            className="sprite-guide-modal-img"
            style={
              guideZoom === "fit"
                ? { width: "100%", height: "auto" }
                : {
                    width: `${Math.round(12.4 * guideZoom)}px`,
                    maxWidth: "none",
                    height: "auto",
                    cursor: guideZoom === 200 ? "zoom-out" : "zoom-in",
                  }
            }
            src={spriteGuideUrl}
            alt="일러스트 구도 및 21개 파츠 텍스처 아틀라스 분해 예시"
            onClick={() => setGuideZoom((z) => (z === "fit" ? 150 : z === 150 ? 200 : "fit"))}
            title="클릭하여 창 맞춤 / 150% / 200% 전환"
          />
        </div>
      )}
      <div className="two-buttons" style={{ marginTop: 14 }}>
        <button onClick={() => setModal("help")}>← 사용 가이드로</button>
        <button
          onClick={() => {
            downloadSpriteGuide();
            notify("텍스처 아틀라스 준비 가이드 PNG를 저장했습니다.");
          }}
        >
          <Download size={14} />
          고해상도 가이드 PNG 저장
        </button>
        <button
          className="primary"
          onClick={() => {
            setModal(null);
            void demoFile().then((file) => openImage(file, false, "sample"));
          }}
        >
          샘플 일러스트로 체험
        </button>
      </div>
    </>
  );
}
