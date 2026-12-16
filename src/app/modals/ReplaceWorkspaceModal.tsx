import { Save } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/**
 * Before another project replaces unsaved work. On desktop it only appears when saving into the
 * library failed; the browser asks whether to download the project.
 */
export default function ReplaceWorkspaceModal({ ws }: { ws: Workspace }) {
  const { pendingDrop, project, setPendingDrop, setModal, task, setDirty, library, writeProjectFile } = ws;
  if (!pendingDrop) return null;
  const close = () => {
    setPendingDrop(null);
    setModal(null);
  };
  const saveThenOpen = async () => {
    let saved = false;
    if (library.available) saved = await library.saveNow();
    else
      await task("워크스페이스 저장 중", async () => {
        saved = await writeProjectFile();
        if (saved) setDirty(false);
      });
    if (saved) ws.openPendingDrop();
  };
  const name = <strong>{project?.name ?? "현재 프로젝트"}</strong>;
  return (
    <>
      <h2>{library.available ? "작업을 저장하지 못했어요" : "지금 작업이 열려 있어요"}</h2>
      <p>
        {library.available ? (
          <>{name}의 마지막 변경이 저장되지 않았습니다.</>
        ) : (
          <>
            {name}를 <code>.flat2rig</code> 파일로 내려받고 열 수 있습니다.
          </>
        )}{" "}
        다음에 열 것: <strong>{pendingDrop.name}</strong>
      </p>
      <div className="two-buttons">
        <button className="primary" onClick={() => void saveThenOpen()}>
          <Save size={14} />
          저장하고 열기
        </button>
        <button onClick={ws.openPendingDrop}>저장하지 않고 열기</button>
      </div>
      <button className="text-button full" onClick={close}>
        취소하고 현재 작업 유지
      </button>
    </>
  );
}
