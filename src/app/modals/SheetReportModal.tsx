import { Play } from "lucide-react";
import type { Workspace } from "../useWorkspace";

/** What the sheets did not have, in the importer's own words. */
export default function SheetReportModal({ ws }: { ws: Workspace }) {
  const troubles = ws.sheetFindings.filter((f) => f.level !== "ok");
  return (
    <>
      <h2>파츠 시트를 열었습니다</h2>
      {troubles.length ? (
        <ul className="sheet-notes">
          {troubles.map((f) => (
            <li key={f.text}>{f.text}</li>
          ))}
        </ul>
      ) : (
        <p>빠진 그림이 없습니다.</p>
      )}
      <p>눈웃음이나 입이 마음에 안 들면 「파츠 바꾸기」로 그 부분만 바꿀 수 있습니다.</p>
      <div className="two-buttons">
        <button
          className="primary"
          onClick={() => {
            ws.setModal(null);
            ws.changeTab("play");
            ws.setPlaying(true);
          }}
        >
          <Play size={14} />
          움직임 보기
        </button>
        <button onClick={() => ws.setModal("parts")}>파츠 바꾸기</button>
      </div>
    </>
  );
}
