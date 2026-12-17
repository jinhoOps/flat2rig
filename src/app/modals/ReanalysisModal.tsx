import { type LandmarkId } from "../../types";
import { applyAnalysisResponse } from "../landmarks";
import type { Workspace } from "../useWorkspace";

/** Keep or overwrite manual landmarks after a new detection. */
export default function ReanalysisModal({ ws }: { ws: Workspace }) {
  const { pendingReanalysis, project, commit, setPendingReanalysis, setModal, notify } = ws;
  if (!pendingReanalysis || !project) return null;
  return (
    <>
      <h2>직접 옮긴 점이 있습니다</h2>
      <p>
        직접 옮긴 점({pendingReanalysis.manualKeys.join(", ")})을 그대로 둘지, 새로 찾은 위치로 바꿀지
        고르세요.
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
            notify("직접 옮긴 점은 그대로 두고 나머지를 바꿨습니다.");
          }}
        >
          옮긴 점 그대로 두기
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
          모두 새 위치로
        </button>
      </div>
      <button
        className="text-button full"
        onClick={() => {
          setPendingReanalysis(null);
          setModal(null);
        }}
      >
        취소
      </button>
    </>
  );
}
