import { saveFile } from "../../native";
import { safeName, saveProject } from "../../io";
import { Save } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** Save before another file replaces the workspace. */
export default function ReplaceWorkspaceModal({ ws }: { ws: Workspace }) {
  const { pendingDrop, project, dirty, projectRef, setPendingDrop, setModal, task, skinningRef, setDirty } =
    ws;
  if (!pendingDrop) return null;
  const close = () => {
    setPendingDrop(null);
    setModal(null);
  };
  const saveThenOpen = async () => {
    const cur = projectRef.current;
    if (!cur) {
      close();
      return;
    }
    let savedOk = false;
    await task("워크스페이스 저장 중", async () => {
      savedOk = await saveFile(
        `${safeName(cur.name)}.flat2rig`,
        await saveProject(cur, { skinning: skinningRef.current }),
      );
      if (savedOk) setDirty(false);
    });
    if (savedOk) ws.openPendingDrop();
  };
  return (
    <>
      <h2>현재 워크스페이스를 저장할까요?</h2>
      <p>
        새 파일(<strong>{pendingDrop.file.name}</strong>)을 열기 전에 현재 작업(
        <strong>{project?.name ?? "현재 프로젝트"}</strong>)을 <code>.flat2rig</code>로 저장하시겠습니까?
        {dirty ? " 저장하지 않은 변경 사항이 있습니다." : ""}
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
