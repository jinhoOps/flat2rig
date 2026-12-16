import { CheckCircle2, ScanFace } from "lucide-react";
import { partLabel, type LandmarkId, type Project } from "../types";

const LANDMARKS: readonly (readonly [LandmarkId, string])[] = [
  ["eyeR", "오른눈"],
  ["eyeL", "왼눈"],
  ["mouth", "입"],
  ["chin", "턱"],
  ["crown", "얼굴 위"],
];
const SOURCE: Record<string, string> = { manual: "수동", estimated: "추정", model: "모델", layer: "레이어" };

export interface LayerPreparePanelProps {
  project: Project;
  busy: boolean;
  remaining: number;
  onAnalyze: () => void;
  onReview: () => void;
  onSelectFace: (id: number) => void;
}

/** Prepare step of a layered PSD: the parts exist already, so only what is left to check is shown. */
export default function LayerPreparePanel(props: LayerPreparePanelProps) {
  const { project, busy, remaining } = props;
  const missing = project.layerSource?.missingDefaultParts ?? [];
  const names = missing.map((id) => partLabel(id));
  const prov = project.landmarkProvenance;
  const estimated = prov ? LANDMARKS.filter(([k]) => prov[k] === "estimated").length : 0;
  return (
    <section className="prep">
      <div className="prep-head">
        <CheckCircle2 size={20} />
        <div>
          <strong>파츠 {project.parts.length}개가 준비됐습니다</strong>
          <small>
            {remaining > 0
              ? "바로 표정으로 넘어가도 됩니다. 파츠 확인은 언제든 할 수 있습니다."
              : "모든 파츠를 확인했습니다."}
          </small>
        </div>
      </div>
      {!!project.stateLayers?.length && (
        <p className="muted tiny">표정 레이어 {project.stateLayers.length}개는 파츠 수와 별도로 라이브 모드에 씁니다.</p>
      )}
      {remaining > 0 && (
        <button type="button" className="full" disabled={busy} onClick={props.onReview}>
          파츠 하나씩 확인하기 (남은 {remaining}개)
        </button>
      )}
      {names.length > 0 && (
        <p className="prep-note">
          <strong>PSD에 없는 파츠</strong> {names.join(", ")} — 자동으로 채우지 않습니다.
        </p>
      )}
      <details className="ux-more">
        <summary>
          얼굴 위치 · 랜드마크
          {estimated > 0 && <em>추정 {estimated}</em>}
        </summary>
        <p className="muted tiny">
          눈 · 입 · 턱 위치가 어긋나면 자동 검출을 다시 실행하거나 랜드마크 도구(L)로 점을 옮기세요.
        </p>
        {prov && (
          <div className="provenance-row">
            {LANDMARKS.map(([k, label]) => (
              <span key={k} className={`prov-chip prov-${prov[k]}`}>
                {label} · {SOURCE[prov[k]] ?? prov[k]}
              </span>
            ))}
          </div>
        )}
        {project.faceCandidates && project.faceCandidates.length > 1 && (
          <div className="candidate-pills">
            {project.faceCandidates.map((cand) => (
              <button
                key={cand.id}
                type="button"
                className={`compact-pill${(project.selectedFaceId ?? 0) === cand.id ? " active" : ""}`}
                disabled={busy}
                onClick={() => props.onSelectFace(cand.id)}
              >
                얼굴 {cand.id + 1} · {Math.round(cand.score * 100)}%
              </button>
            ))}
          </div>
        )}
        {project.analysisNote && (
          <div className={`analysis-banner status-${project.analysisStatus ?? "idle"}`}>
            <span>{project.analysisNote}</span>
          </div>
        )}
        <button type="button" className="full" disabled={busy} onClick={props.onAnalyze}>
          <ScanFace size={15} />
          얼굴 · 랜드마크 자동 검출
        </button>
      </details>
    </section>
  );
}
