/** Top of the 재생 panel: start the live stage, or its controls once it runs. */
import { Play, Settings } from "lucide-react";
import type { HeadTurn, Project } from "../types";
import { desktop } from "../native";
import { goLive, useEngine } from "./store";
import LiveControls, { PetButtons } from "./LiveControls";
import "./engine-live.css";

export default function LivePanel({
  project,
  busy,
  onSetup,
  onCommit,
}: {
  project: Project;
  busy: boolean;
  onSetup: () => void;
  onCommit: (next: Project, message?: string) => void;
}) {
  const { live } = useEngine();
  // The last build's explanation, which no longer applies once the user picks a strength.
  const reason =
    (project.engineExport?.headTurn ?? "auto") === "auto"
      ? live.issues.find((i) => i.code === "soft_head_turn")?.message
      : undefined;
  const headTurn = (
    <div className="engine-head-turn">
      <label className="engine-row">
        <span>고개 돌리기</span>
        <select
          data-action="engine-head-turn"
          value={project.engineExport?.headTurn ?? "auto"}
          disabled={busy || live.phase === "working"}
          onChange={(e) =>
            onCommit({ ...project, engineExport: { headTurn: e.target.value as HeadTurn } }, "고개 돌리기를 바꿨습니다.")
          }
        >
          <option value="auto">자동</option>
          <option value="large">크게</option>
          <option value="soft">약하게</option>
        </select>
      </label>
      <p className="muted tiny">라이브 모드에 적용돼요.</p>
      {reason && (
        <p className="muted tiny" role="status">
          {reason}
        </p>
      )}
    </div>
  );
  if (live.phase === "live") return <LiveControls motion={headTurn} />;
  return (
    <>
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
      <section>
        <div className="section-title">
          <h2>움직임</h2>
        </div>
        {headTurn}
      </section>
    </>
  );
}
