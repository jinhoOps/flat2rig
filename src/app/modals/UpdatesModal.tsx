import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { engineOpenLink } from "../../engineHost";
import { desktop, relaunchApp } from "../../native";
import ErrorNote from "../../engine-live/ErrorNote";
import type { Workspace } from "../useWorkspace";

/** App version and update. */
export default function UpdatesModal({ ws }: { ws: Workspace }) {
  const {
    appVersion,
    updateInfo,
    checkingUpdate,
    installingUpdate,
    updateError,
    updateProgressPct,
    updateCustomUrl,
    setUpdateCustomUrl,
    runUpdateCheck,
    updateDownloaded,
    runUpdateInstall,
    setModal,
    dirty,
  } = ws;
  const status = updateInfo?.status;
  const title =
    status === "available"
      ? `새 버전 v${updateInfo?.latestVersion ?? ""}이 나왔습니다`
      : status === "unsigned-release"
        ? `새 버전 v${updateInfo?.latestVersion ?? ""}은 직접 받아야 합니다`
        : status === "up-to-date"
          ? "최신 버전입니다"
          : checkingUpdate
            ? "새 버전을 찾는 중…"
            : "새 버전을 확인하지 못했습니다";
  return (
    <>
      <h2>앱 업데이트</h2>
      <p>
        지금 쓰는 버전은 <strong>v{appVersion}</strong>입니다.
      </p>
      <div className="update-box">
        <div className="model-row-head">
          <div>
            <strong>{title}</strong>
            {updateInfo?.message && <small>{updateInfo.message}</small>}
          </div>
          <span
            className={`prov-chip ${
              status === "available" ? "prov-manual" : status === "up-to-date" ? "prov-model" : "prov-estimated"
            }`}
          >
            {status === "available"
              ? "설치 가능"
              : status === "up-to-date"
                ? "최신"
                : status === "unsigned-release"
                  ? "직접 받기"
                  : "확인 필요"}
          </span>
        </div>
        {updateInfo?.notes && <pre className="update-notes">{updateInfo.notes}</pre>}
        {installingUpdate && updateProgressPct !== null && (
          <div className="update-progress">
            <div className="update-progress-bar" style={{ width: `${updateProgressPct}%` }} />
          </div>
        )}
      </div>
      {status === "available" && !updateDownloaded && (
        <p className="welcome-note">
          설치를 누르면 하던 작업을 저장한 뒤 앱이 잠시 닫히고, 새 버전으로 다시 열립니다. Windows가 설치를 허용할지 물으면 「예」를 누르세요.
        </p>
      )}
      {updateError && (
        <>
          <ErrorNote error={{ summary: updateError, detail: "" }} />
          <button onClick={() => void engineOpenLink("releases")}>
            <ExternalLink size={14} />
            다운로드 페이지 열기
          </button>
        </>
      )}
      <div className="two-buttons" style={{ marginTop: 14 }}>
        <button disabled={checkingUpdate || installingUpdate} onClick={() => void runUpdateCheck()}>
          <RefreshCw size={14} className={checkingUpdate ? "spin" : ""} />
          {checkingUpdate ? "확인 중…" : "다시 확인"}
        </button>
        {updateDownloaded ? (
          // A restart does not pass the close question, so unsaved work has to be saved first.
          <button className="primary" disabled={dirty} onClick={() => void relaunchApp()}>
            {dirty ? "작업을 저장하면 다시 열 수 있습니다" : "다시 열어 새 버전 쓰기"}
          </button>
        ) : status === "available" ? (
          <button className="primary" disabled={installingUpdate || !desktop} onClick={() => void runUpdateInstall()}>
            <Download size={14} />
            {installingUpdate ? `받는 중 (${updateProgressPct ?? 0}%)` : updateError ? "다시 설치" : "지금 설치"}
          </button>
        ) : status === "unsigned-release" || status === "unavailable" ? (
          <button onClick={() => void engineOpenLink("releases")}>
            <ExternalLink size={14} />
            다운로드 페이지 열기
          </button>
        ) : (
          <button onClick={() => setModal(null)}>닫기</button>
        )}
      </div>
      <details className="update-advanced" style={{ marginTop: 12 }}>
        <summary>고급: 다른 업데이트 주소로 확인</summary>
        <label className="style-preset-field" style={{ marginTop: 8 }}>
          <span>비워 두면 공식 주소를 씁니다.</span>
          <input
            type="url"
            placeholder="https://github.com/jinhoOps/flat2rig/releases/latest/download/latest.json"
            value={updateCustomUrl}
            disabled={checkingUpdate || installingUpdate}
            onChange={(e) => setUpdateCustomUrl(e.target.value)}
          />
        </label>
      </details>
    </>
  );
}
