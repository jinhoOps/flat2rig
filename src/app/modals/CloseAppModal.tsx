import { useEffect, useRef } from "react";
import { Save } from "lucide-react";
import { saveFile } from "../../native";
import { safeName, saveProject } from "../../io";
import { closeNow, saveThenClose } from "../closeGuard";
import type { Workspace } from "../useWorkspace";

/** Save before the window closes; the same choices as before another file replaces the work. */
export default function CloseAppModal({ ws }: { ws: Workspace }) {
  const { project, projectRef, setModal, task, skinningRef, setDirty, isBusy } = ws;
  // Dismissing the question while the save runs means: do not close after all.
  const asking = useRef(true);
  useEffect(() => {
    asking.current = true;
    return () => {
      asking.current = false;
    };
  }, []);
  const save = async () => {
    const cur = projectRef.current;
    if (!cur) return true;
    let saved = false;
    await task("워크스페이스 저장 중", async () => {
      saved = await saveFile(
        `${safeName(cur.name)}.flat2rig`,
        await saveProject(cur, { skinning: skinningRef.current }),
      );
      if (saved) setDirty(false);
    });
    return saved && asking.current;
  };
  return (
    <>
      <h2>현재 워크스페이스를 저장할까요?</h2>
      <p>
        닫기 전에 현재 작업(<strong>{project?.name ?? "현재 프로젝트"}</strong>)을 <code>.flat2rig</code>로
        저장하시겠습니까? 저장하지 않은 변경 사항이 있습니다.
      </p>
      <div className="two-buttons">
        <button className="primary" disabled={isBusy} onClick={() => void saveThenClose(save, closeNow)}>
          <Save size={14} />
          저장
        </button>
        <button disabled={isBusy} onClick={() => void closeNow()}>
          저장하지 않고 닫기
        </button>
      </div>
      <button className="text-button full" onClick={() => setModal(null)}>
        취소
      </button>
    </>
  );
}
