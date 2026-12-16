/** The projects the app keeps itself: open, rename, delete, or bring a file in. */
import { useState } from "react";
import { FolderOpen, Import, Pencil, Trash2 } from "lucide-react";
import type { LibraryEntry } from "../../library/api";
import { shortDate } from "../../library/dates";
import type { Workspace } from "../useWorkspace";
import "./recent-projects.css";

export default function RecentProjects({ ws }: { ws: Workspace }) {
  const { library, busy, projectInput, openFromLibrary } = ws;
  return (
    <section className="recent" aria-labelledby="recent-title">
      <div className="recent-head">
        <h2 id="recent-title">최근 작업</h2>
        <button type="button" data-action="open-project" disabled={!!busy} onClick={() => projectInput.current?.click()}>
          <Import size={13} />
          파일에서 가져오기
        </button>
        <button type="button" onClick={library.reveal}>
          <FolderOpen size={13} />
          보관함 폴더 열기
        </button>
      </div>
      {library.entries.length === 0 ? (
        <p className="recent-empty">작업한 프로젝트가 여기에 알아서 저장됩니다.</p>
      ) : (
        <ul className="recent-list">
          {library.entries.map((entry) => (
            <RecentCard
              key={entry.id}
              entry={entry}
              open={entry.id === library.openId}
              disabled={!!busy}
              onOpen={() => openFromLibrary(entry)}
              onRename={(name) => void library.rename(entry.id, name)}
              onDelete={() => void library.remove(entry.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function RecentCard({
  entry,
  open,
  disabled,
  onOpen,
  onRename,
  onDelete,
}: {
  entry: LibraryEntry;
  /** It is the project being edited, which cannot be deleted. */
  open: boolean;
  disabled: boolean;
  onOpen: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [mode, setMode] = useState<"show" | "rename" | "delete">("show");
  const [name, setName] = useState(entry.name);
  return (
    <li className="recent-card" data-id={entry.id}>
      <button type="button" className="recent-open" aria-label={`${entry.name} 열기`} disabled={disabled} onClick={onOpen}>
        <span className="recent-thumb">
          {entry.thumb && <img src={`data:image/png;base64,${entry.thumb}`} alt="" />}
        </span>
        <strong title={entry.name}>{entry.name}</strong>
        <small>{shortDate(entry.updatedAt)}</small>
      </button>
      {mode === "show" && (
        <div className="recent-actions">
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setName(entry.name);
              setMode("rename");
            }}
          >
            <Pencil size={12} />
            이름
          </button>
          <button
            type="button"
            disabled={disabled || open}
            title={open ? "열려 있는 작업은 지울 수 없습니다" : undefined}
            onClick={() => setMode("delete")}
          >
            <Trash2 size={12} />
            삭제
          </button>
        </div>
      )}
      {mode === "rename" && (
        <form
          className="recent-actions"
          onSubmit={(e) => {
            e.preventDefault();
            onRename(name);
            setMode("show");
          }}
        >
          <input
            aria-label="새 이름"
            autoFocus
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setMode("show")}
          />
          <button type="submit">바꾸기</button>
        </form>
      )}
      {mode === "delete" && (
        <div className="recent-confirm" role="alertdialog" aria-label={`${entry.name} 삭제 확인`}>
          <p>보관함에서 지웁니다. 엔진에 넣은 캐릭터와 원본 PSD는 그대로입니다.</p>
          <div className="recent-actions">
            <button type="button" autoFocus onClick={() => setMode("show")}>
              그만두기
            </button>
            <button type="button" className="recent-danger" onClick={onDelete}>
              지우기
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
