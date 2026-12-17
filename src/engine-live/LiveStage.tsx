/** The engine stage shown in place of the flat2rig preview. */
import { useEffect, useRef, useState } from "react";
import CatProgress from "../workspace/CatProgress";
import { engineOpenLink } from "../engineHost";
import type { Project } from "../types";
import { packSources, sameSources, stagePointer, stepProgress } from "./logic";
import { shownCharacter } from "./store";
import { defaultFraming, FRAMINGS, readFrameData, readFraming, writeFraming } from "./framing";
import EngineView from "./EngineView";
import {
  checkAlive,
  closeStage,
  connectStage,
  goLive,
  pointerMoved,
  showCharacter,
  useEngine,
} from "./store";
import ErrorNote from "./ErrorNote";
import LiveControls from "./LiveControls";
import { useStageAway } from "./useStageAway";
import "./engine-live.css";

const HEARTBEAT_MS = 4000;
const AWAY_CHECK_MS = 1000;

export default function LiveStage({
  project,
  onSetup,
}: {
  /** Null when showing a stored character without a project. */
  project: Project | null;
  onSetup: () => void;
}) {
  const { live, mode, character } = useEngine();
  const box = useRef<HTMLDivElement>(null);
  const connecting = live.phase === "working" && live.step === "stage";
  // The stage stops drawing while nobody looks at it: with the pet up, two engines cost twice as much.
  const away = useStageAway(AWAY_CHECK_MS);
  const resting = live.phase === "live" && away !== null;

  useEffect(() => {
    if (connecting) void connectStage();
  }, [connecting, live.stageKey]);
  useEffect(() => {
    const timer = window.setInterval(() => void checkAlive(), HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, []);

  const retry = async () => {
    const result = project ? await goLive(project) : character ? await showCharacter(character) : null;
    if (result === "setup") onSetup();
  };
  const stale =
    live.phase === "live" && !!project && !!live.builtFrom && !sameSources(live.builtFrom, packSources(project));
  const warnings = live.issues.filter((i) => i.severity === "warning");
  const progress = stepProgress(live.step);
  const [chosen, setChosen] = useState(() => readFraming("stage"));
  const data = readFrameData(character);
  const framing = chosen ?? (data ? defaultFraming(data, "stage") : "full");

  return (
    <div className={`engine-stage${project ? "" : " is-standalone"}`} data-phase={live.phase}>
      <div className="engine-stage-main">
        <div className={`engine-frame${resting ? " is-resting" : ""}`}>
          {live.baseUrl && live.phase !== "failed" && (
            <EngineView
              key={live.stageKey}
              title="라이브 무대"
              baseUrl={live.baseUrl}
              data={data}
              framing={framing}
              character={shownCharacter()}
            />
          )}
          {live.phase === "live" && (
            <div
              ref={box}
              className={`engine-pointer${mode === "mouse" ? " is-follow" : ""}`}
              onPointerMove={(e) =>
                pointerMoved(stagePointer(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()))
              }
              onPointerLeave={() => pointerMoved(null)}
            />
          )}
          {live.phase === "live" && data && (
            <div className="seg engine-framing" role="group" aria-label="화면 구도">
              {FRAMINGS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={framing === f.id ? "active" : ""}
                  aria-pressed={framing === f.id}
                  onClick={() => {
                    writeFraming("stage", f.id);
                    setChosen(f.id);
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
          {live.phase === "live" && live.replaced && (
            <div className="engine-updated" role="status">
              같은 이름의 캐릭터를 새로 고쳤어요.
            </div>
          )}
          {resting && away === "pet" && (
            <div className="engine-cover" role="status">
              <p>데스크톱 펫에서 움직이는 중이에요. 펫 창을 닫으면 여기에 다시 보여요.</p>
            </div>
          )}
          {live.phase === "working" && (
            <div className="engine-cover" aria-busy="true">
              <CatProgress label="라이브 준비" fraction={progress.fraction} step={progress.label} />
              <button type="button" onClick={closeStage}>
                그만두기
              </button>
            </div>
          )}
          {live.phase === "failed" && (
            <div className="engine-cover">
              <div className="engine-card">
                {live.error && <ErrorNote error={live.error} />}
                {/* Warnings about a pack that was built fine have no place next to an engine error. */}
                {live.issues.some((i) => i.severity === "error") && (
                  <ul className="engine-issues">
                    {live.issues.map((issue, i) => (
                      <li key={i} className={`is-${issue.severity}`}>
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="engine-row">
                  <button type="button" onClick={closeStage}>
                    미리보기로 돌아가기
                  </button>
                  <button type="button" onClick={onSetup}>
                    엔진 설정
                  </button>
                  <button type="button" className="primary" data-action="engine-retry" onClick={() => void retry()}>
                    다시 시도
                  </button>
                </div>
              </div>
            </div>
          )}
          {stale && (
            <div className="engine-stale" role="status">
              <span>수정한 내용이 아직 반영되지 않았습니다</span>
              <button type="button" onClick={() => void retry()}>
                다시 적용
              </button>
            </div>
          )}
        </div>
        {live.phase === "live" && warnings.length > 0 && (
          <details className="engine-warnings">
            <summary>확인할 점 {warnings.length}개</summary>
            <ul className="engine-issues">
              {warnings.map((issue, i) => (
                <li key={i} className="is-warning">
                  {issue.message}
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="engine-license">
          <span>LangCore Live2D Studio</span>
          <span>AGPL-3.0</span>
          <button type="button" className="engine-link" onClick={() => void engineOpenLink("source")}>
            소스
          </button>
          <button type="button" className="engine-close" onClick={closeStage}>
            {project ? "간단 미리보기로" : "닫기"}
          </button>
        </div>
      </div>
      {!project && live.phase === "live" && (
        <aside className="engine-side inspector">
          <LiveControls />
        </aside>
      )}
    </div>
  );
}
