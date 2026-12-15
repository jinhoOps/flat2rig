import { Download, RefreshCw } from "lucide-react";
import { desktop, relaunchApp } from "../../native";
import type { Workspace } from "../useWorkspace";

/** App version and update. */
export default function UpdatesModal({ ws }: { ws: Workspace }) {
  const {
    appVersion,
    updateInfo,
    checkingUpdate,
    installingUpdate,
    updateProgressPct,
    updateCustomUrl,
    setUpdateCustomUrl,
    runUpdateCheck,
    updateDownloaded,
    runUpdateInstall,
    setModal,
    dirty,
  } = ws;
  return (
    <>
      <h2>앱 버전 및 자동 업데이트</h2>
      <p>
        현재 설치된 버전은 <strong>v{appVersion}</strong>입니다. 서명 검증(Minisign)된 공식 업데이트
        매니페스트만 자동 설치합니다.
      </p>
      <div className="update-box">
        <div className="model-row-head">
          <div>
            <strong>
              {updateInfo?.status === "available"
                ? `새 버전 v${updateInfo.latestVersion ?? ""} 사용 가능`
                : updateInfo?.status === "unsigned-release"
                  ? `릴리스 v${updateInfo.latestVersion ?? ""} (수동 다운로드 안내)`
                  : updateInfo?.status === "up-to-date"
                    ? "최신 버전 사용 중"
                    : checkingUpdate
                      ? "업데이트 확인 중…"
                      : "업데이트 상태"}
            </strong>
            <small>{updateInfo?.message ?? "업데이트 확인 버튼을 눌러 최신 배포 버전을 조회하세요."}</small>
          </div>
          <span
            className={`prov-chip ${
              updateInfo?.status === "available"
                ? "prov-manual"
                : updateInfo?.status === "up-to-date"
                  ? "prov-model"
                  : "prov-estimated"
            }`}
          >
            {updateInfo?.status === "available"
              ? "설치 가능"
              : updateInfo?.status === "up-to-date"
                ? "최신"
                : updateInfo?.status === "unsigned-release"
                  ? "서명 미배포"
                  : "대기"}
          </span>
        </div>
        {updateInfo?.notes && <pre className="update-notes">{updateInfo.notes}</pre>}
        {installingUpdate && updateProgressPct !== null && (
          <div className="update-progress">
            <div className="update-progress-bar" style={{ width: `${updateProgressPct}%` }} />
          </div>
        )}
      </div>
      <label className="style-preset-field" style={{ marginTop: 10 }}>
        <span>업데이트 매니페스트 URL (선택 · 비우면 공식 GitHub Releases 사용)</span>
        <input
          type="url"
          placeholder="https://github.com/jinhoOps/flat2rig/releases/latest/download/latest.json"
          value={updateCustomUrl}
          disabled={checkingUpdate || installingUpdate}
          onChange={(e) => setUpdateCustomUrl(e.target.value)}
        />
      </label>
      <div className="two-buttons" style={{ marginTop: 14 }}>
        <button disabled={checkingUpdate || installingUpdate} onClick={() => void runUpdateCheck()}>
          <RefreshCw size={14} className={checkingUpdate ? "spin" : ""} />
          {checkingUpdate ? "확인 중…" : "지금 다시 확인"}
        </button>
        {updateDownloaded ? (
          // A restart does not pass the close question, so unsaved work has to be saved first.
          <button className="primary" disabled={dirty} onClick={() => void relaunchApp()}>
            {dirty ? "작업을 저장하면 재시작할 수 있습니다" : "앱 재시작하여 업데이트 적용"}
          </button>
        ) : updateInfo?.status === "available" ? (
          <button
            className="primary"
            disabled={installingUpdate || !desktop}
            onClick={() => void runUpdateInstall()}
          >
            <Download size={14} />
            {installingUpdate ? `설치 중 (${updateProgressPct ?? 0}%)` : "지금 다운로드 및 설치"}
          </button>
        ) : (
          <button onClick={() => setModal(null)}>닫기</button>
        )}
      </div>
    </>
  );
}
