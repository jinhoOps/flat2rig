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
  const { packs, psd } = folder;
  return (
    <>
      <h2>파츠 시트 폴더가 아니에요</h2>
      <p>고른 폴더에 sheets.json이 없습니다.</p>
      {packs.length > 0 && (
        <>
          <p>
            <strong>완성된 캐릭터 팩</strong>이 들어 있어요: {packs.map((p) => p.id).join(", ")}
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
                {busy === "import" ? "가져오는 중…" : "이 폴더를 팩으로 가져오기"}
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
