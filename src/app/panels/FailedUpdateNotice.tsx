/**
 * The installer closes the app before it runs, so a declined or blocked one is only known at the
 * next start. Shown over whichever screen opens first.
 */
import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { engineOpenLink } from "../../engineHost";

export default function FailedUpdateNotice() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    // Told only once, so an empty second answer must not hide the first.
    void invoke<string | null>("take_failed_update")
      .then((failed) => failed && setVersion(failed))
      .catch(() => {});
  }, []);
  if (!version) return null;
  return (
    <div className="guide-scrim">
      <div className="guide" role="alertdialog" aria-modal="true" aria-label="업데이트가 설치되지 않음">
        <h2>v{version} 업데이트가 설치되지 않았어요</h2>
        <p>설치를 취소했거나 Windows·백신이 막았을 수 있어요. 지금은 예전 버전이 그대로 열렸습니다.</p>
        <p>다운로드 페이지에서 .msi 파일을 받아 실행하면 그대로 덮어 설치됩니다.</p>
        <div className="guide-foot">
          <button type="button" onClick={() => setVersion(null)}>
            닫기
          </button>
          <button type="button" className="primary" autoFocus onClick={() => void engineOpenLink("releases").catch(() => {})}>
            다운로드 페이지 열기
          </button>
        </div>
      </div>
    </div>
  );
}
