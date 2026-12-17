import { useState } from "react";
import { importPackFiles, useEngine } from "../../engine-live/store";
import ErrorNote from "../../engine-live/ErrorNote";
import ImportResult from "../../engine-live/ImportResult";
import type { Workspace } from "../useWorkspace";

/** A folder opened as part sheets that is something else: offers the way that fits it. */
export default function WrongFolderModal({ ws }: { ws: Workspace }) {
  const { busy, error } = useEngine();
  const [done, setDone] = useState<string[] | null>(null);
  const folder = ws.wrongFolder;
  if (!folder) return null;
  const { packs, psd, projects, nested } = folder;
  return (
    <>
      <h2>파츠 시트 폴더가 아니에요</h2>
      {packs.length > 0 || nested ? (
        <p>
          완성된 캐릭터 폴더라면 첫 화면 오른쪽의 <strong>캐릭터 폴더 열기</strong>를 쓰세요.
        </p>
      ) : (
        <p>AI로 파츠 그림 만들기(1단계)로 만든 폴더가 아니에요.</p>
      )}
      {nested && <p>캐릭터는 「{nested}」 폴더에 있어요. 그 폴더를 고르세요.</p>}
      {packs.length > 0 && (
        <>
          <p>
            <strong>완성된 캐릭터</strong>가 들어 있어요: {packs.map((p) => p.id).join(", ")}
          </p>
          {error && <ErrorNote error={error} />}
          {done ? (
            <ImportResult ids={done} />
          ) : (
            <div className="engine-row">
              <button
                type="button"
                className="primary"
                data-action="import-found-pack"
                disabled={!!busy}
                onClick={() => void importPackFiles(packs).then(setDone)}
              >
                {busy === "import" ? "가져오는 중…" : "이 캐릭터 열기"}
              </button>
              {error && (
                <button type="button" onClick={() => ws.setModal("engine")}>
                  엔진 설정
                </button>
              )}
            </div>
          )}
        </>
      )}
      {projects.length > 0 && packs.length === 0 && (
        <>
          <p>
            작업 파일(.flat2rig)이 있어요. <strong>{ws.library?.available ? "파일에서 가져오기" : "저장한 프로젝트 열기"}</strong>로
            여세요.
          </p>
          <button
            type="button"
            data-action="wrong-folder-project"
            disabled={!!ws.busy}
            onClick={() => {
              ws.setModal(null);
              ws.projectInput.current?.click();
            }}
          >
            {ws.library?.available ? "파일에서 가져오기" : "저장한 프로젝트 열기"}
          </button>
        </>
      )}
      {psd.length > 0 && (
        <>
          <p>
            PSD 파일이 있어요({psd.map((f) => f.name).slice(0, 3).join(", ")}
            {psd.length > 3 ? " 외" : ""}). <strong>레이어 PSD 열기</strong>로 여세요.
          </p>
          <button
            type="button"
            data-action="wrong-folder-psd"
            disabled={!!ws.busy}
            onClick={() => {
              ws.setModal(null);
              ws.psdInput.current?.click();
            }}
          >
            레이어 PSD 열기
          </button>
        </>
      )}
    </>
  );
}
