import { desktop, getModelStatus } from "../../native";
import { ROLE_LABELS } from "../labels";
import { Download, FolderOpen, RefreshCw } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** ONNX model links and downloads. */
export default function ModelsModal({ ws }: { ws: Workspace }) {
  const {
    modelStatus,
    modelBusyRole,
    busy,
    linkModelRole,
    downloadModelRole,
    unlinkModelRole,
    setModelStatus,
    setError,
  } = ws;
  return (
    <>
      <h2>ONNX 모델 관리 · SHA-256 검증</h2>
      <p>models/manifest.json 기준으로 무결성을 검증하며 모든 추론은 로컬 기기에서 실행됩니다.</p>
      <div className="model-list">
        {modelStatus.length === 0 ? (
          <p className="muted tiny">
            {desktop
              ? "등록된 모델 상태를 불러오는 중입니다."
              : "데스크톱 앱(tauri) 환경에서 로컬 ONNX 모델을 연결·검증할 수 있습니다."}
          </p>
        ) : (
          modelStatus.map((entry) => {
            const busySelf = modelBusyRole === entry.role;
            const sizeMb = (entry.expectedBytes / (1024 * 1024)).toFixed(1);
            return (
              <div key={entry.role} className="model-row">
                <div className="model-row-head">
                  <div>
                    <strong>{ROLE_LABELS[entry.role] ?? entry.role}</strong>
                    <small>
                      {entry.filename} · {sizeMb} MB · {entry.license}
                    </small>
                  </div>
                  <span
                    className={`prov-chip ${
                      entry.hashMatches ? "prov-manual" : entry.installed ? "prov-estimated" : "prov-danger"
                    }`}
                  >
                    {entry.hashMatches ? "SHA-256 일치" : entry.installed ? "해시 불일치" : "미설치"}
                  </span>
                </div>
                <div className="model-row-meta">
                  <code>sha256: {entry.expectedSha256.slice(0, 16)}…</code>
                  {entry.path && <span title={entry.path}>{entry.path}</span>}
                </div>
                {entry.error && !entry.hashMatches && <p className="tiny muted">{entry.error}</p>}
                <div className="candidate-pills">
                  <button
                    className="compact-pill"
                    disabled={!desktop || !!busy || busySelf}
                    onClick={() => void linkModelRole(entry.role)}
                  >
                    <FolderOpen size={12} />
                    로컬 .onnx 연결
                  </button>
                  {entry.downloadUrl && !entry.hashMatches && (
                    <button
                      className="compact-pill active"
                      disabled={!desktop || !!busy || busySelf}
                      onClick={() => void downloadModelRole(entry.role)}
                    >
                      <Download size={12} />
                      {busySelf ? "다운로드 중…" : "자동 다운로드"}
                    </button>
                  )}
                  {!entry.downloadUrl && !entry.hashMatches && (
                    <span className="tiny muted">
                      python tools/model-export/export_models.py 실행 또는 파일 연결
                    </span>
                  )}
                  {entry.path && (
                    <button
                      className="compact-pill"
                      disabled={!desktop || !!busy || busySelf}
                      onClick={() => void unlinkModelRole(entry.role)}
                    >
                      연결 해제
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
      {desktop && (
        <button
          className="full"
          disabled={!!modelBusyRole}
          onClick={() => {
            void getModelStatus()
              .then(setModelStatus)
              .catch((e) => setError(String(e)));
          }}
        >
          <RefreshCw size={14} />
          상태 새로고침
        </button>
      )}
    </>
  );
}
