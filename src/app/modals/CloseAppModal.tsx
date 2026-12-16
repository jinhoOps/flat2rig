import { useEffect, useRef } from "react";
import { Save } from "lucide-react";
import { closeNow, saveThenClose } from "../closeGuard";
import type { Workspace } from "../useWorkspace";

/**
 * Before the window closes with unsaved work. On desktop it only appears when saving into the
 * library failed; the browser asks whether to download the project.
 */
export default function CloseAppModal({ ws }: { ws: Workspace }) {
  const { project, setModal, task, setDirty, isBusy, library, writeProjectFile } = ws;
  // Dismissing the question while the save runs means: do not close after all.
  const asking = useRef(true);
  useEffect(() => {
    asking.current = true;
    return () => {
      asking.current = false;
    };
  }, []);
  const save = async () => {
    let saved = false;
    if (library.available) saved = await library.saveNow();
    else
      await task("워크스페이스 저장 중", async () => {
        saved = await writeProjectFile();
        if (saved) setDirty(false);
      });
    return saved && asking.current;
  };
  const name = <strong>{project?.name ?? "현재 프로젝트"}</strong>;
  return (
    <>
      <h2>{library.available ? "작업을 저장하지 못했어요" : "저장하지 않은 작업이 있어요"}</h2>
      {library.available ? (
        <p>{name}의 마지막 변경이 저장되지 않았습니다. 디스크 공간을 확인하고 다시 시도하세요.</p>
      ) : (
        <p>
          닫기 전에 {name}를 <code>.flat2rig</code> 파일로 내려받을 수 있습니다.
        </p>
      )}
      <div className="two-buttons">
        <button className="primary" disabled={isBusy} onClick={() => void saveThenClose(save, closeNow)}>
          <Save size={14} />
          {library.available ? "다시 저장" : "저장"}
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
