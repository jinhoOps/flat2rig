import { useState } from "react";
import Character from "../../brand/Character";
import { ChevronRight, CircleHelp, FolderOpen, ImagePlus, Layers, PackageOpen, Sparkles } from "lucide-react";
import type { Workspace } from "../useWorkspace";
import { ENGINE_DESKTOP_ONLY } from "../../engineHost";
import { desktop } from "../../native";
import { pickPackFolder, type OpenedCharacter } from "../../engine-live/pickers";
import { readClipboardPath } from "../../clipboard";
import { useEngine } from "../../engine-live/store";
import ErrorNote from "../../engine-live/ErrorNote";
import ImportResult from "../../engine-live/ImportResult";
import RecentProjects from "./RecentProjects";
import StartGuideLink from "./StartGuideLink";

/** Start screen: three cards, one for each thing the user may already have. */
export default function WelcomeScreen({ ws }: { ws: Workspace }) {
  const { busy, psdInput, projectInput, runSeeThroughDecompose, runMingDecompose, input, openSample, openSpriteGuide } = ws;
  const engine = useEngine();
  const [imported, setImported] = useState<OpenedCharacter | null>(null);
  // Only the errors of an import started here.
  const [tried, setTried] = useState(false);
  const importPack = async () => {
    setTried(true);
    setImported(null);
    setImported(await pickPackFolder());
  };
  const edit = async (path: string) => {
    try {
      ws.openIncomingFile(await readClipboardPath(path));
    } catch (e) {
      ws.setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="welcome" role="region" aria-label="일러스트 드롭 영역">
      <div className="welcome-drop-zone">
        <Character />
        <h1>캐릭터 PSD를 움직이게</h1>
        <p>
          지금 가지고 있는 것에 맞는 칸을 고르세요.
          <br />
          PSD와 그림은 여기에 끌어 놓거나 Ctrl+V로 붙여 넣어도 됩니다.
        </p>
        {ws.library?.available && <RecentProjects ws={ws} />}
        <div className="welcome-cards">
          <section className="welcome-card" aria-labelledby="welcome-psd">
            <h2 id="welcome-psd">레이어 PSD가 있어요</h2>
            <p>파츠별로 나뉜 PSD나 작업하던 프로젝트를 열 때</p>
            <button
              className="primary large"
              data-action="open-psd"
              disabled={!!busy}
              onClick={() => psdInput.current?.click()}
            >
              <Layers size={18} />
              레이어 PSD 열기
            </button>
            {/* The desktop app lists them above, and imports files from there. */}
            {!ws.library?.available && (
              <button data-action="open-project" disabled={!!busy} onClick={() => projectInput.current?.click()}>
                <FolderOpen size={14} />
                저장한 프로젝트 열기
              </button>
            )}
          </section>

          <section className="welcome-card" aria-labelledby="welcome-art">
            <h2 id="welcome-art">그림부터 시작해요</h2>
            <p>아직 파츠로 나뉜 PSD가 없을 때</p>
            <ol className="welcome-steps">
              <li>
                <span>1단계</span>
                <button data-action="ai-parts" disabled={!!busy} onClick={() => ws.setModal("aiParts")}>
                  <Sparkles size={14} />
                  AI로 파츠 그림 만들기
                </button>
              </li>
              <li>
                <span>2단계</span>
                <button data-action="open-sheets" disabled={!!busy} onClick={() => ws.sheetsInput.current?.click()}>
                  <FolderOpen size={14} />
                  파츠 시트 열기
                </button>
              </li>
            </ol>
            <div className="welcome-external">
              <span className="welcome-tag">외부 도구 필요</span>
              <button
                data-action="open-seethrough"
                disabled={!!busy}
                onClick={() => void runSeeThroughDecompose()}
                title="그림 한 장을 외부 See-through 도구로 레이어 PSD로 나눕니다"
              >
                <ImagePlus size={14} />
                See-through로 그림 분해
              </button>
            </div>
            <details className="welcome-experimental">
              <summary>실험 기능 · Ming 분해 · 자동 분리</summary>
              <div className="welcome-exp-ming">
                <button
                  data-action="open-ming"
                  disabled={!!busy}
                  onClick={() => void runMingDecompose()}
                  title="그림 한 장을 로컬 ComfyUI의 Ming-Image로 레이어와 가려진 부분까지 나눕니다"
                >
                  <ImagePlus size={14} />
                  Ming으로 그림 분해
                </button>
                <span className="welcome-tag">ComfyUI와 Ming 모델 필요</span>
              </div>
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
          </section>

          <section className="welcome-card" aria-labelledby="welcome-pack">
            <h2 id="welcome-pack">완성된 캐릭터가 있어요</h2>
            <p>flat2rig로 만든 캐릭터 결과 폴더를 받았을 때</p>
            <button
              data-action="import-pack"
              disabled={!!busy || !!engine.busy || !desktop}
              onClick={() => void importPack()}
            >
              <PackageOpen size={14} />
              {engine.busy === "import" ? "가져오는 중…" : "캐릭터 폴더 열기"}
            </button>
            {!desktop && <p className="welcome-note">{ENGINE_DESKTOP_ONLY}</p>}
            {tried && engine.error && (
              <>
                <ErrorNote error={engine.error} />
                <button data-action="engine-setup" onClick={() => ws.setModal("engine")}>
                  엔진 설정
                </button>
              </>
            )}
            {imported && (
              <ImportResult
                ids={imported.ids}
                onEdit={imported.source ? () => void edit(imported.source!) : undefined}
              />
            )}
          </section>
        </div>
        <button className="text-button guide-link-btn" disabled={!!busy} onClick={openSpriteGuide}>
          <CircleHelp size={14} />
          어떤 그림을 준비해야 하나요?
        </button>
        <StartGuideLink />
      </div>
    </div>
  );
}
