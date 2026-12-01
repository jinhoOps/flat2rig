import { type LandmarkId } from "../../types";
import { applyAnalysisResponse } from "../landmarks";
import type { Workspace } from "../useWorkspace";

/** Keep or overwrite manual landmarks after a new detection. */
export default function ReanalysisModal({ ws }: { ws: Workspace }) {
  const { pendingReanalysis, project, commit, setPendingReanalysis, setModal, notify } = ws;
  if (!pendingReanalysis || !project) return null;
  return (
    <>
      <h2>수동 보정한 랜드마크가 있습니다</h2>
      <p>
        사용자가 직접 드래그한 좌표({pendingReanalysis.manualKeys.join(", ")})를 유지할지, 새 자동 예측으로
        덮어쓸지 선택하세요.
      </p>
      <div className="reanalysis-diffs">
        {(["eyeR", "eyeL", "mouth", "chin", "crown"] as LandmarkId[]).map((k) => {
          const cur = project.landmarks[k];
          const next = pendingReanalysis.response.rigLandmarks?.[k];
          const diffPx = next ? Math.hypot(cur.x - next.x, cur.y - next.y).toFixed(1) : "0.0";
          const isManual = pendingReanalysis.manualKeys.includes(k);
          return (
            <div key={k} className="diff-row">
              <span>
                <strong>{k}</strong>
                {isManual && <em>수동</em>}
              </span>
              <span>차이 {diffPx}px</span>
            </div>
          );
        })}
      </div>
      <div className="two-buttons">
        <button
          className="primary"
          onClick={() => {
            const next = applyAnalysisResponse(project, pendingReanalysis.response, true);
            commit(next, project);
            setPendingReanalysis(null);
            setModal(null);
            notify("수동 보정 좌표를 보존하고 나머지 결과를 적용했습니다.");
          }}
        >
          수동 수정 보존
        </button>
        <button
          onClick={() => {
            const next = applyAnalysisResponse(project, pendingReanalysis.response, false);
            commit(next, project);
            setPendingReanalysis(null);
            setModal(null);
            notify(pendingReanalysis.response.message);
          }}
        >
          모두 덮어쓰기
        </button>
      </div>
      <button
        className="text-button full"
        onClick={() => {
          setPendingReanalysis(null);
          setModal(null);
        }}
      >
        취소하고 현재 좌표 유지
      </button>
    </>
  );
}
