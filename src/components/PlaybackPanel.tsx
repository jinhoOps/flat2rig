import { useState } from "react";
import { Download } from "lucide-react";
import type { Project } from "../types";
import { selectExpressionPreset, updatePlayback } from "../rig/state";
import { DEFAULT_TRACKING_CONFIG, type TrackingConfig, type TrackingMode } from "../studio/faceTracker";
import {
  closePetWindow,
  desktop,
  getBridgeStatus,
  getPetWindowState,
  openPetWindow,
  setPetPassthrough,
  startLocalBridge,
  stopLocalBridge,
  type BridgeStatus,
  type PetWindowState,
} from "../native";

interface Props {
  project: Project;
  busy: boolean;
  onCommit: (next: Project, message?: string) => void;
  onBeginDrag: () => void;
  onPreviewDrag: (next: Project) => void;
  onCommitDrag: () => void;
  onExportPng: () => void;
  trackingConfig?: TrackingConfig;
  trackingNote?: string | null;
  onChangeTracking?: (patch: Partial<TrackingConfig>) => void;
}

const TRACKING_MODES: readonly { id: TrackingMode; label: string }[] = [
  { id: "auto", label: "자동" },
  { id: "cursor", label: "커서" },
  { id: "mic", label: "마이크" },
  { id: "webcam", label: "웹캠" },
];

export default function PlaybackPanel({
  project,
  busy,
  onCommit,
  onBeginDrag,
  onPreviewDrag,
  onCommitDrag,
  onExportPng,
  trackingConfig,
  trackingNote,
  onChangeTracking,
}: Props) {
  const pb = project.playback;
  const track = trackingConfig ?? DEFAULT_TRACKING_CONFIG;
  const [petState, setPetState] = useState<PetWindowState | null>(null);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | null>(null);
  const [bridgeBusy, setBridgeBusy] = useState(false);

  const refreshNativeStatus = async () => {
    if (!desktop) return;
    const [pet, br] = await Promise.all([getPetWindowState(), getBridgeStatus()]);
    setPetState(pet);
    setBridgeStatus(br);
  };

  const togglePet = async () => {
    if (!desktop || bridgeBusy) return;
    setBridgeBusy(true);
    try {
      const next = petState?.open ? await closePetWindow() : await openPetWindow();
      setPetState(next);
    } finally {
      setBridgeBusy(false);
    }
  };

  const togglePassthrough = async () => {
    if (!desktop || bridgeBusy) return;
    setBridgeBusy(true);
    try {
      const next = await setPetPassthrough(!(petState?.passthrough ?? false));
      setPetState(next);
    } finally {
      setBridgeBusy(false);
    }
  };

  const toggleBridge = async () => {
    if (!desktop || bridgeBusy) return;
    setBridgeBusy(true);
    try {
      const next = bridgeStatus?.running ? await stopLocalBridge() : await startLocalBridge();
      setBridgeStatus(next);
    } finally {
      setBridgeBusy(false);
    }
  };

  return (
    <>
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
          <label>
            <input
              type="checkbox"
              checked={pb.physicsEnabled !== false}
              disabled={busy}
              onChange={(e) =>
                onCommit(
                  updatePlayback(project, { physicsEnabled: e.target.checked }),
                )
              }
            />
            다단 물리 시뮬레이션 (Physics3)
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

        <details className="ux-more" style={{ marginTop: 10 }}>
          <summary>스튜디오 물리 · 애니메이션 효과</summary>
          <div className="param-row">
            <div className="param-head">
              <label htmlFor="physics-intensity">물리 반응 강도</label>
              <span className="param-val">{(pb.physicsIntensity ?? 1).toFixed(2)}×</span>
            </div>
            <input
              id="physics-intensity"
              aria-label="물리 반응 강도"
              type="range"
              min="0"
              max="2"
              step="0.05"
              disabled={busy || pb.physicsEnabled === false}
              value={pb.physicsIntensity ?? 1}
              onPointerDown={onBeginDrag}
              onChange={(e) => {
                onBeginDrag();
                onPreviewDrag(
                  updatePlayback(project, { physicsIntensity: +e.target.value }),
                );
              }}
              onPointerUp={onCommitDrag}
              onBlur={onCommitDrag}
            />
          </div>
          <div className="param-row">
            <div className="param-head">
              <label htmlFor="physics-wind">바람 세기 (좌우)</label>
              <span className="param-val">{(pb.physicsWind ?? 0).toFixed(2)}</span>
            </div>
            <input
              id="physics-wind"
              aria-label="바람 세기 (좌우)"
              type="range"
              min="-1"
              max="1"
              step="0.05"
              disabled={busy || pb.physicsEnabled === false}
              value={pb.physicsWind ?? 0}
              onPointerDown={onBeginDrag}
              onChange={(e) => {
                onBeginDrag();
                onPreviewDrag(
                  updatePlayback(project, { physicsWind: +e.target.value }),
                );
              }}
              onPointerUp={onCommitDrag}
              onBlur={onCommitDrag}
            />
          </div>
          <div className="check-options">
            <label>
              <input
                type="checkbox"
                checked={pb.bangsShadow === true}
                disabled={busy}
                onChange={(e) =>
                  onCommit(
                    updatePlayback(project, { bangsShadow: e.target.checked }),
                  )
                }
              />
              앞머리 그림자 투영 (WebGL2)
            </label>
            <label>
              <input
                type="checkbox"
                checked={pb.bangsThrough === true}
                disabled={busy}
                onChange={(e) =>
                  onCommit(
                    updatePlayback(project, { bangsThrough: e.target.checked }),
                  )
                }
              />
              앞머리 투과 눈썹 · 속눈썹
            </label>
          </div>
        </details>
      </section>

      <section>
        <div className="section-title">
          <span>03</span>
          <h2>실시간 입력 · 트래킹</h2>
        </div>
        <div className="seg" role="group" aria-label="실시간 입력 모드">
          {TRACKING_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={track.mode === m.id ? "active" : ""}
              disabled={busy || !onChangeTracking}
              onClick={() => onChangeTracking?.({ mode: m.id })}
            >
              {m.label}
            </button>
          ))}
        </div>
        {track.mode === "mic" && (
          <div className="param-row" style={{ marginTop: 10 }}>
            <div className="param-head">
              <label htmlFor="mic-gain">마이크 감도</label>
              <span className="param-val">{track.micGain.toFixed(1)}×</span>
            </div>
            <input
              id="mic-gain"
              aria-label="마이크 감도"
              type="range"
              min="0.5"
              max="3.0"
              step="0.1"
              disabled={busy || !onChangeTracking}
              value={track.micGain}
              onChange={(e) => onChangeTracking?.({ micGain: +e.target.value })}
            />
          </div>
        )}
        {track.mode === "webcam" && (
          <div className="check-options" style={{ marginTop: 8 }}>
            <label>
              <input
                type="checkbox"
                checked={track.privacyMode}
                disabled={busy || !onChangeTracking}
                onChange={(e) => onChangeTracking?.({ privacyMode: e.target.checked })}
              />
              프라이버시 모드 (카메라 숨김)
            </label>
            <label>
              <input
                type="checkbox"
                checked={track.mirror}
                disabled={busy || !onChangeTracking}
                onChange={(e) => onChangeTracking?.({ mirror: e.target.checked })}
              />
              좌우 반전 (거울)
            </label>
          </div>
        )}
        {trackingNote && (
          <p className="muted tiny" style={{ marginTop: 8 }}>
            {trackingNote}
          </p>
        )}
      </section>

      <section>
        <div className="section-title">
          <span>04</span>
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

        <details
          className="ux-more"
          style={{ marginTop: 12 }}
          onToggle={(e) => {
            if ((e.currentTarget as HTMLDetailsElement).open) {
              void refreshNativeStatus();
            }
          }}
        >
          <summary>데스크톱 펫 · OBS / Agent 로컬 브리지</summary>
          {desktop ? (
            <div style={{ display: "grid", gap: 8 }}>
              <div className="two-buttons compact">
                <button type="button" disabled={busy || bridgeBusy} onClick={() => void togglePet()}>
                  {petState?.open ? "펫 창 닫기" : "데스크톱 펫 열기"}
                </button>
                <button
                  type="button"
                  disabled={busy || bridgeBusy || !petState?.open}
                  onClick={() => void togglePassthrough()}
                >
                  {petState?.passthrough ? "클릭 통과 해제" : "클릭 통과 켜기"}
                </button>
              </div>
              <button
                type="button"
                className="full"
                disabled={busy || bridgeBusy}
                onClick={() => void toggleBridge()}
              >
                {bridgeStatus?.running ? "로컬 OBS · Agent 브리지 중지" : "로컬 OBS · Agent 브리지 시작"}
              </button>
              {bridgeStatus?.running && (
                <p className="muted tiny">
                  HTTP: <code>{bridgeStatus.httpUrl}</code> · OBS: <code>{bridgeStatus.obsUrl}</code> · VTS UDP :{bridgeStatus.udpPort}
                </p>
              )}
            </div>
          ) : (
            <p className="muted tiny">
              투명 데스크톱 펫 창과 상시 로컬 HTTP/UDP 브리지는 Tauri 데스크톱 앱에서 실행됩니다.
            </p>
          )}
        </details>
      </section>
    </>
  );
}
