import Character from "../../brand/Character";
import { ChevronRight, CircleHelp, FolderOpen, ImagePlus, Layers, Sparkles } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** Start screen: open a layered PSD, a saved project or the external decomposition. */
export default function WelcomeScreen({ ws }: { ws: Workspace }) {
  const { busy, psdInput, projectInput, runSeeThroughDecompose, runMingDecompose, input, openSample, openSpriteGuide } = ws;
  return (
    <div className="welcome" role="region" aria-label="일러스트 드롭 영역">
      <div className="welcome-drop-zone">
        <Character />
        <h1>캐릭터 PSD를 움직이게</h1>
        <p>
          파츠별 레이어 PSD를 열면 눈 · 입 · 표정을 자동으로 준비합니다.
          <br />
          여기에 끌어 놓거나 Ctrl+V로 붙여 넣어도 됩니다.
        </p>
        <button
          className="primary large"
          data-action="open-psd"
          disabled={!!busy}
          onClick={() => psdInput.current?.click()}
        >
          <Layers size={18} />
          레이어 PSD 열기
        </button>
        <div className="welcome-alt">
          <button data-action="ai-parts" disabled={!!busy} onClick={() => ws.setModal("aiParts")}>
            <Sparkles size={14} />
            AI로 파츠 그림 만들기
          </button>
          <button data-action="open-sheets" disabled={!!busy} onClick={() => ws.sheetsInput.current?.click()}>
            <FolderOpen size={14} />
            파츠 시트 열기
          </button>
        </div>
        <div className="welcome-alt">
          <button disabled={!!busy} onClick={() => projectInput.current?.click()}>
            <FolderOpen size={14} />
            저장한 프로젝트 열기
          </button>
          <button
            data-action="open-seethrough"
            disabled={!!busy}
            onClick={() => void runSeeThroughDecompose()}
            title="그림 한 장을 외부 See-through 도구로 레이어 PSD로 나눕니다"
          >
            <ImagePlus size={14} />
            See-through로 그림 분해
          </button>
          <button
            data-action="open-ming"
            disabled={!!busy}
            onClick={() => void runMingDecompose()}
            title="그림 한 장을 로컬 ComfyUI의 Ming-Image로 레이어와 가려진 부분까지 나눕니다"
          >
            <ImagePlus size={14} />
            Ming으로 그림 분해
          </button>
        </div>
        <details className="welcome-experimental">
          <summary>PSD가 없나요? 실험 기능 · 그림 한 장 자동 분리</summary>
          <p className="welcome-exp-note">
            내장 규칙 기반 자동 분리는 빠른 시연·오프라인 폴백용입니다. 정확한 파츠 분리와 숨은 영역은 레이어
            PSD 또는 See-through 분해를 권장합니다.
          </p>
          <div className="welcome-exp-actions">
            <button className="text-button" disabled={!!busy} onClick={() => input.current?.click()}>
              <ImagePlus size={14} />
              일러스트 한 장(PNG · JPG) 자동 분리 열기
            </button>
            <button className="text-button" disabled={!!busy} onClick={openSample}>
              샘플 일러스트로 자동 분리 체험
              <ChevronRight size={13} />
            </button>
          </div>
        </details>
        <button className="text-button guide-link-btn" disabled={!!busy} onClick={openSpriteGuide}>
          <CircleHelp size={14} />
          어떤 그림을 준비해야 하나요?
        </button>
      </div>
    </div>
  );
}
