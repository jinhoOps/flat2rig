/**
 * The start screen and the two uses of the app. Each is its own chunk, so broadcasting does not
 * load the editor. Closing the window and the tray menu are handled here, above both.
 */
import { lazy, Suspense, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import { Brush, Radio } from "lucide-react";
import { BrandMark } from "./brand/Brand";
import FailedUpdateNotice from "./app/panels/FailedUpdateNotice";
import StartGuideLink from "./app/panels/StartGuideLink";
import { askUnsaved, closeDecision, closeNow, hasUnsaved, saveUnsaved } from "./app/closeGuard";
import { readMode, rememberMode, requestMode, useRequestedMode, type AppMode } from "./app/mode";
import { appIsLive, closeTracker, hideToTray, onTray, showMainWindow } from "./cast/api";
import { FACES } from "./cast/logic";
import GuideDialog, { guideDismissed } from "./cast/GuideDialog";
import "./cast/cast.css";

const Editor = lazy(() => import("./App"));
const CastScreen = lazy(() => import("./cast/CastScreen"));

const hide = () => void hideToTray(FACES).catch((e) => console.error(e));

async function trayAction(action: string) {
  if (action.startsWith("face:")) {
    const { fireFace } = await import("./cast/faces");
    fireFace(action.slice(5));
  } else if (action === "stop") {
    const { stopEngine } = await import("./engine-live/store");
    await closeTracker();
    await stopEngine();
  } else if (action === "quit") {
    await showMainWindow();
    if (hasUnsaved()) askUnsaved();
    else await closeNow();
  }
}

export default function Root() {
  const [mode, setMode] = useState<AppMode>(() => readMode());
  const wanted = useRequestedMode();
  const [trayNotice, setTrayNotice] = useState(false);
  const leaving = !!wanted && wanted !== mode && mode === "work" && hasUnsaved();

  /** Leaving the editor saves its work; the question is left for when that is not possible. */
  const [unsaved, setUnsaved] = useState(false);
  const enter = (next: AppMode) => {
    setUnsaved(false);
    rememberMode(next);
    setMode(next);
    requestMode(null);
  };
  useEffect(() => {
    if (!wanted) return setUnsaved(false);
    if (!leaving) return enter(wanted);
    void saveUnsaved().then((saved) => (saved ? enter(wanted) : setUnsaved(true)));
  }, [wanted, leaving]);

  useEffect(() => {
    if (!isTauri()) return;
    const closing = getCurrentWindow().onCloseRequested(async (event) => {
      const live = await appIsLive().catch(() => false);
      const decision = closeDecision(hasUnsaved(), live);
      if (decision === "close") return;
      event.preventDefault();
      if (decision === "tray") {
        if (guideDismissed("tray")) hide();
        else setTrayNotice(true);
      } else {
        askUnsaved();
        // Closed from the taskbar, the question would otherwise stay out of sight.
        await getCurrentWindow().unminimize();
        await getCurrentWindow().setFocus();
      }
    });
    const tray = onTray((action) => void trayAction(action));
    return () => {
      void closing.then((off) => off());
      void tray.then((off) => off());
    };
  }, []);

  return (
    <>
      <Suspense fallback={null}>
        {mode === "work" && <Editor />}
        {mode === "cast" && <CastScreen />}
      </Suspense>
      {mode === "home" && (
        <main className="start-screen">
          <BrandMark />
          <h1>flat2rig</h1>
          <div className="start-choices">
            <button type="button" data-mode="work" onClick={() => requestMode("work")}>
              <Brush size={36} />
              <strong>만들기</strong>
              <span>캐릭터 다듬기</span>
            </button>
            <button type="button" data-mode="cast" onClick={() => requestMode("cast")}>
              <Radio size={36} />
              <strong>방송하기</strong>
              <span>얼굴 따라 움직여 OBS로</span>
            </button>
          </div>
          <StartGuideLink />
        </main>
      )}
      {leaving && unsaved && (
        <div className="guide-scrim">
          <div className="guide" role="alertdialog" aria-modal="true" aria-label="저장하지 않은 작업">
            <h2>저장하지 않은 작업이 있어요</h2>
            <p>화면을 옮기면 사라집니다.</p>
            <div className="guide-foot">
              <button type="button" onClick={() => enter(wanted!)}>
                버리고 이동
              </button>
              <button type="button" className="primary" autoFocus onClick={() => requestMode(null)}>
                계속 만들기
              </button>
            </div>
          </div>
        </div>
      )}
      <FailedUpdateNotice />
      {trayNotice && (
        <GuideDialog
          id="tray"
          title="트레이에서 계속 실행 중"
          onClose={() => {
            setTrayNotice(false);
            hide();
          }}
        >
          <p>방송은 끊기지 않아요. 끝낼 때는 트레이 아이콘 → 종료.</p>
        </GuideDialog>
      )}
    </>
  );
}
