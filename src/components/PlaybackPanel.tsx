import {
  Download,
} from "lucide-react";
import LivePanel from "../engine-live/LivePanel";
import { useLivePhase } from "../engine-live/useStage";
import type { Project } from "../types";
import { selectExpressionPreset, updatePlayback } from "../rig/state";

interface Props {
  project: Project;
  busy: boolean;
  onCommit: (next: Project, message?: string) => void;
  onBeginDrag: () => void;
  onPreviewDrag: (next: Project) => void;
  onCommitDrag: () => void;
  onExportPng: () => void;
  onEngineSetup?: () => void;
}

export default function PlaybackPanel({
  project,
  busy,
  onCommit,
  onBeginDrag,
  onPreviewDrag,
  onCommitDrag,
  onExportPng,
  onEngineSetup = () => {},
}: Props) {
  const pb = project.playback;
  const livePhase = useLivePhase();
  const livePanel = <LivePanel project={project} busy={busy} onSetup={onEngineSetup} onCommit={onCommit} />;
  // The settings below drive the simple preview, not the live engine.
  if (livePhase === "live") return livePanel;

  return (
    <>
      {livePanel}
      <section>
        <div className="section-title">
          <span>01</span>
          <h2>표정 바꾸기 (1~9 키)</h2>
        </div>
        <div className="candidate-pills" style={{ gap: 6 }}>
          {project.expressions.map((exp, idx) => {
            const shortcut =
              exp.shortcutKey ?? (idx < 9 ? String(idx + 1) : undefined);
            const active = exp.id === project.activeExpressionId;
            return (
              <button
                key={exp.id}
                type="button"
                className={`compact-pill${active ? " active" : ""}`}
                disabled={busy}
                onClick={() =>
                  onCommit(
                    selectExpressionPreset(project, exp.id),
                    `표정 '${exp.name}' 전환`,
                  )
                }
              >
                {shortcut ? `${shortcut} · ` : ""}
                {exp.name}
              </button>
            );
          })}
        </div>
      </section>

      <section>
        <div className="section-title">
          <span>02</span>
          <h2>자동 동작</h2>
        </div>
        <div className="check-options">
          <label>
            <input
              type="checkbox"
              checked={pb.autoBlink}
              disabled={busy}
              onChange={(e) =>
                onCommit(
                  updatePlayback(project, { autoBlink: e.target.checked }),
                )
              }
            />
            자동 눈 깜빡임 (감김·윙크 표정 우선)
          </label>
          <label>
            <input
              type="checkbox"
              checked={pb.autoBreath}
              disabled={busy}
              onChange={(e) =>
                onCommit(
                  updatePlayback(project, { autoBreath: e.target.checked }),
                )
              }
            />
            자동 호흡 (상체 미세 상하)
          </label>
          <label>
            <input
              type="checkbox"
              checked={pb.autoIdle}
              disabled={busy}
              onChange={(e) =>
                onCommit(
                  updatePlayback(project, { autoIdle: e.target.checked }),
                )
              }
            />
            유휴 고개·시선 흔들림
          </label>
          <label>
            <input
              type="checkbox"
              checked={pb.autoMouthDemo === true}
              disabled={busy}
              onChange={(e) =>
                onCommit(
                  updatePlayback(project, { autoMouthDemo: e.target.checked }),
                )
              }
            />
            테스트용 자동 입 개폐 (데모)
          </label>
        </div>

        <div className="param-row" style={{ marginTop: 10 }}>
          <div className="param-head">
            <label htmlFor="blink-interval">깜빡임 주기</label>
            <span className="param-val">{pb.blinkIntervalSec.toFixed(1)}초</span>
          </div>
          <input
            id="blink-interval"
            aria-label="깜빡임 주기"
            type="range"
            min="1.5"
            max="8.0"
            step="0.3"
            disabled={busy || !pb.autoBlink}
            value={pb.blinkIntervalSec}
            onPointerDown={onBeginDrag}
            onChange={(e) => {
              onBeginDrag();
              onPreviewDrag(
                updatePlayback(project, { blinkIntervalSec: +e.target.value }),
              );
            }}
            onPointerUp={onCommitDrag}
            onBlur={onCommitDrag}
          />
        </div>
      </section>

      <section>
        <div className="section-title">
          <span>03</span>
          <h2>지금 모습 저장</h2>
        </div>
        <button
          className="full"
          disabled={busy}
          onClick={onExportPng}
        >
          <Download size={15} />
          투명 배경 PNG 저장
        </button>
        <p className="muted tiny" style={{ marginTop: 8 }}>
          핸들·메쉬·안내선 없이 현재 표정·포즈 상태를 투명 RGBA PNG로 저장합니다.
        </p>
      </section>
    </>
  );
}
