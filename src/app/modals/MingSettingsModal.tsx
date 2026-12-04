import { AlertTriangle, Check, Play, RotateCcw } from "lucide-react";
import { desktop } from "../../native";
import { MING_LICENSE_NOTE, MING_LIMITATIONS } from "../../ming";
import {
  MING_DEFAULT_SEED,
  MING_DEFAULT_SERVER,
  MING_DEFAULT_STEPS,
  MING_INSTALL_GUIDE,
  type MingHeadPass,
} from "../../mingFlow";
import type { Workspace } from "../useWorkspace";

/** B8: Ming-Image (local ComfyUI) settings, server check and run. */
export default function MingSettingsModal({ ws }: { ws: Workspace }) {
  const {
    busy,
    mingSettings,
    setMingSettings,
    mingStatus,
    mingChecking,
    verifyMingServer,
    runMingDecompose,
    setModal,
  } = ws;
  const ready = desktop && Boolean(mingStatus?.ready);
  return (
    <>
      <h2>Ming 레이어 분해 (로컬 ComfyUI)</h2>
      <div className="st-modal">
        <p className="st-desc">
          사용자가 실행한 <strong>ComfyUI</strong>에서{" "}
          <strong>Ming-Image-0.2-Design-Layer</strong>(MIT)로 일러스트 한 장을
          레이어로 나누고, 가려진 부분까지 그린 결과를 원화와 합쳐 매핑 화면으로
          엽니다. 보이는 픽셀은 원화 그대로이고 가려진 영역만 생성 그림입니다.
          이미지는 아래 주소의 서버로만 전송됩니다.
        </p>

        <div className="st-field">
          <label htmlFor="ming-url">ComfyUI 주소</label>
          <div className="st-row">
            <input
              id="ming-url"
              type="text"
              value={mingSettings.serverUrl}
              placeholder={MING_DEFAULT_SERVER}
              disabled={!!busy}
              onChange={(e) =>
                setMingSettings({ ...mingSettings, serverUrl: e.target.value })
              }
            />
            <button
              type="button"
              disabled={!!busy || mingChecking}
              onClick={() => void verifyMingServer()}
            >
              {mingChecking ? "확인 중…" : "서버 확인"}
            </button>
            <button
              type="button"
              disabled={!!busy}
              title="기본값으로"
              onClick={() =>
                setMingSettings({
                  serverUrl: MING_DEFAULT_SERVER,
                  seed: MING_DEFAULT_SEED,
                  steps: MING_DEFAULT_STEPS,
                  headPass: "auto",
                })
              }
            >
              <RotateCcw size={13} />
            </button>
          </div>
        </div>

        <div className="st-field st-seed">
          <label htmlFor="ming-seed">시드 (기본 {MING_DEFAULT_SEED})</label>
          <input
            id="ming-seed"
            type="number"
            min={0}
            max={4294967295}
            value={mingSettings.seed}
            disabled={!!busy}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v >= 0)
                setMingSettings({ ...mingSettings, seed: Math.trunc(v) });
            }}
          />
        </div>
        <div className="st-field st-seed">
          <label htmlFor="ming-head">머리 확대 2차 실행</label>
          <select
            id="ming-head"
            value={mingSettings.headPass}
            disabled={!!busy}
            onChange={(e) =>
              setMingSettings({
                ...mingSettings,
                headPass: e.target.value as MingHeadPass,
              })
            }
          >
            <option value="auto">자동 (얼굴이 작을 때, 시간 약 2배)</option>
            <option value="on">항상</option>
            <option value="off">끄기</option>
          </select>
        </div>
        <div className="st-field st-seed">
          <label htmlFor="ming-steps">스텝 (기본 {MING_DEFAULT_STEPS})</label>
          <input
            id="ming-steps"
            type="number"
            min={1}
            max={100}
            value={mingSettings.steps}
            disabled={!!busy}
            onChange={(e) => {
              const v = Math.trunc(Number(e.target.value));
              if (v >= 1 && v <= 100)
                setMingSettings({ ...mingSettings, steps: v });
            }}
          />
        </div>

        {mingStatus && (
          <div
            className={`st-status ${mingStatus.ready ? "is-ok" : "is-warn"}`}
          >
            {mingStatus.ready ? (
              <Check size={14} />
            ) : (
              <AlertTriangle size={14} />
            )}
            <div>
              <strong>{mingStatus.message}</strong>
              {mingStatus.dit && <small>DiT: {mingStatus.dit}</small>}
              {mingStatus.textEncoder && (
                <small>텍스트 인코더: {mingStatus.textEncoder}</small>
              )}
              {mingStatus.vae && <small>VAE: {mingStatus.vae}</small>}
            </div>
          </div>
        )}

        {!mingStatus?.ready && (
          <div className="st-guide">
            <strong>외부 설치 안내 (선택 기능)</strong>
            <p>{MING_INSTALL_GUIDE}</p>
            {!desktop && (
              <p className="st-browser-note">
                브라우저 미리보기에서는 실행할 수 없습니다. Tauri 데스크톱
                앱에서 사용하세요.
              </p>
            )}
          </div>
        )}

        <div className="st-warnings">
          <p className="st-license">
            <strong>라이선스:</strong> {MING_LICENSE_NOTE}
          </p>
          <ul>
            <li>
              <strong>시간</strong>: 12GB GPU에서 장당 11–25분 걸립니다. 다른
              앱이 GPU 메모리를 쓰면 더 느려집니다.
            </li>
            {MING_LIMITATIONS.map((lim) => (
              <li key={lim.id}>
                <strong>{lim.title}</strong>: {lim.detail}
              </li>
            ))}
          </ul>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            disabled={!!busy}
            onClick={() => setModal(null)}
          >
            닫기
          </button>
          <button
            type="button"
            className="primary"
            data-action="ming-decompose"
            disabled={!!busy || !ready}
            onClick={() => void runMingDecompose()}
          >
            <Play size={13} />
            이미지 선택 후 분해 실행…
          </button>
        </div>
      </div>
    </>
  );
}
