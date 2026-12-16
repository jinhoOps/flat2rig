/** After a pack was put in: where to go next. */
import { Radio } from "lucide-react";
import { requestMode } from "../app/mode";

export default function ImportResult({ ids }: { ids: string[] }) {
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
    </div>
  );
}
