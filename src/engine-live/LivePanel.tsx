/** Top of the 재생 panel: start the live stage, or its controls once it runs. */
import { Play, Settings } from "lucide-react";
import type { Project } from "../types";
import { desktop } from "../native";
import { goLive, useEngine } from "./store";
import LiveControls, { PetButtons } from "./LiveControls";
import "./engine-live.css";

export default function LivePanel({
  project,
  busy,
  onSetup,
}: {
  project: Project;
  busy: boolean;
  onSetup: () => void;
}) {
  const { live } = useEngine();
  if (live.phase === "live") return <LiveControls />;
  return (
    <section>
      <div className="section-title">
        <h2>라이브</h2>
      </div>
      {desktop ? (
        <>
          <button
            type="button"
            className="engine-cta full"
            data-action="engine-live"
            disabled={busy || live.phase === "working"}
            onClick={async () => {
              if ((await goLive(project)) === "setup") onSetup();
            }}
          >
            <Play size={16} />
            라이브로 움직이기
          </button>
          <p className="muted tiny">LangCore 엔진으로 고개·물리·표정까지 움직여요.</p>
          <PetButtons />
          <button type="button" className="full" data-action="engine-setup" onClick={onSetup}>
            <Settings size={14} />
            엔진 설정
          </button>
        </>
      ) : (
        <p className="muted tiny">라이브 엔진은 데스크톱 앱에서 쓸 수 있어요.</p>
      )}
    </section>
  );
}
