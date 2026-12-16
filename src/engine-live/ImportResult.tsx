/** After a pack was put in: where to go next. */
import { Brush, Radio } from "lucide-react";
import { requestMode } from "../app/mode";

export default function ImportResult({ ids, onEdit }: { ids: string[]; onEdit?: () => void }) {
  return (
    <div className="import-result" role="status">
      <p>
        가져왔어요: {ids.join(", ")}
        <br />
        방송하기에서 고르세요.
      </p>
      <button type="button" className="primary" data-action="go-cast" onClick={() => requestMode("cast")}>
        <Radio size={14} />
        방송하기로
      </button>
      {onEdit && (
        <button type="button" data-action="edit-character" onClick={onEdit}>
          <Brush size={14} />
          만들기에서 고치기
        </button>
      )}
    </div>
  );
}
