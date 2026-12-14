import { AlertTriangle, ExternalLink, Eye, Layers } from "lucide-react";
import { REST, inferPartRole, type Parameters, type Part } from "../types";
import type { ExposureOverlayResult } from "../native";
import { partLabel } from "../types";

export type TextureViewMode = "visible" | "effective";

export interface WorstPosePreset {
  id: string;
  label: string;
  parameters: Parameters;
}

export const WORST_POSE_PRESETS: WorstPosePreset[] = [
  {
    id: "rest",
    label: "정지 기본",
    parameters: { ...REST },
  },
  {
    id: "opp_left",
    label: "고개·몸 반대 좌",
    parameters: { ...REST, angleX: -30, bodyAngleX: 10, angleZ: -20 },
  },
  {
    id: "opp_right",
    label: "고개·몸 반대 우",
    parameters: { ...REST, angleX: 30, bodyAngleX: -10, angleZ: 20 },
  },
  {
    id: "hair_max",
    label: "머리카락 최대",
    parameters: { ...REST, hair: 1, hairSide: 1, hairBack: -1, angleZ: 30 },
  },
  {
    id: "eye_seal",
    label: "눈 감김 밀폐",
    parameters: { ...REST, eyeL: 0, eyeR: 0, eyeBallX: 1 },
  },
  {
    id: "mouth_open",
    label: "입 최대 벌림",
    parameters: { ...REST, mouth: 1, mouthForm: 1 },
  },
];

export type WarningSeverity = "high" | "medium" | "low";

export interface PartExposureWarning {
  id: string;
  name: string;
  severity: WarningSeverity;
  visiblePx: number;
  hiddenPx: number;
  hiddenRatio: number;
  exposedPx: number;
  maxDepthPx: number | null;
  reason: string;
}

const SEVERITY_RANK: Record<WarningSeverity, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

function isKeyOccludedPart(part: Part): boolean {
  const role = inferPartRole(part.id, part.role);
  if (
    role === "neck" ||
    role === "face" ||
    role === "hair_back" ||
    part.id === "mouth_inner"
  ) {
    return true;
  }
  return part.id.startsWith("eye") && part.id.endsWith("_white");
}

function countMaskPx(mask?: Uint8Array): number {
  if (!mask) return 0;
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] > 8) count++;
  }
  return count;
}

export function buildExposureWarnings(
  parts: Part[],
  exposureResult?: ExposureOverlayResult | null,
): PartExposureWarning[] {
  const layerMap = new Map(
    (exposureResult?.summary.layers ?? []).map((layer) => [layer.id, layer]),
  );
  const warnings: PartExposureWarning[] = [];

  for (const part of parts) {
    if (!part.visible || part.status === "missing") continue;
    const visiblePx = countMaskPx(part.mask);
    const hiddenPx = countMaskPx(part.fillMask);
    const hiddenRatio = visiblePx > 0 ? hiddenPx / visiblePx : hiddenPx > 0 ? 1 : 0;
    const exp = layerMap.get(part.id);
    const exposedPx = exp?.exposedPx ?? 0;
    const maxDepthPx = exp?.maxDepthPx ?? null;
    const keyOccluded = isKeyOccludedPart(part);

    let severity: WarningSeverity | null = null;
    let reason = "";

    if (keyOccluded && hiddenPx === 0) {
      severity = "high";
      reason = "숨은 영역(fillMask) 없음 — 모션 시 틈 위험";
    } else if (maxDepthPx !== null && maxDepthPx >= 15) {
      severity = "high";
      reason = `최대 노출 깊이 ${maxDepthPx.toFixed(1)}px (${exposedPx.toLocaleString()}px 노출)`;
    } else if (keyOccluded && hiddenRatio < 0.08) {
      severity = "medium";
      reason = `숨은 영역 비율 낮음 (${(hiddenRatio * 100).toFixed(1)}%)`;
    } else if (maxDepthPx !== null && maxDepthPx >= 5) {
      severity = "medium";
      reason = `최대 노출 깊이 ${maxDepthPx.toFixed(1)}px (${exposedPx.toLocaleString()}px 노출)`;
    } else if (exposedPx > 0) {
      severity = "low";
      reason = `${exposedPx.toLocaleString()}px 노출${
        maxDepthPx !== null ? ` (최대 ${maxDepthPx.toFixed(1)}px)` : ""
      }`;
    }

    if (severity) {
      warnings.push({
        id: part.id,
        name: partLabel(part.id, part.name || part.id),
        severity,
        visiblePx,
        hiddenPx,
        hiddenRatio,
        exposedPx,
        maxDepthPx,
        reason,
      });
    }
  }

  warnings.sort((a, b) => {
    const sr = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sr !== 0) return sr;
    const da = a.maxDepthPx ?? -1;
    const db = b.maxDepthPx ?? -1;
    if (db !== da) return db - da;
    if (b.exposedPx !== a.exposedPx) return b.exposedPx - a.exposedPx;
    return a.id.localeCompare(b.id);
  });

  return warnings;
}

export interface ExposureWarningsPanelProps {
  parts: Part[];
  selected: string;
  exposureResult?: ExposureOverlayResult | null;
  busy?: boolean;
  textureViewMode: TextureViewMode;
  onTextureViewModeChange: (mode: TextureViewMode) => void;
  activeWorstPoseId?: string | null;
  onApplyWorstPose: (preset: WorstPosePreset) => void;
  onSelectPart: (id: string) => void;
  onExportArtPsd: () => void;
}

export default function ExposureWarningsPanel({
  parts,
  selected,
  exposureResult,
  busy,
  textureViewMode,
  onTextureViewModeChange,
  activeWorstPoseId,
  onApplyWorstPose,
  onSelectPart,
  onExportArtPsd,
}: ExposureWarningsPanelProps) {
  const warnings = buildExposureWarnings(parts, exposureResult);
  const summary = exposureResult?.summary;

  return (
    <div className="ew-panel" data-testid="exposure-warnings-panel">
      <div className="ew-section">
        <div className="ew-title">
          <Eye size={13} />
          <span>텍스처 보기 모드</span>
        </div>
        <div className="ew-segmented" role="group" aria-label="텍스처 보기 모드">
          <button
            type="button"
            className={textureViewMode === "visible" ? "active" : ""}
            aria-pressed={textureViewMode === "visible"}
            onClick={() => onTextureViewModeChange("visible")}
          >
            가시 원화
          </button>
          <button
            type="button"
            className={textureViewMode === "effective" ? "active" : ""}
            aria-pressed={textureViewMode === "effective"}
            onClick={() => onTextureViewModeChange("effective")}
          >
            유효 전체 (숨은 영역 포함)
          </button>
        </div>
      </div>

      <div className="ew-section">
        <div className="ew-title">
          <Layers size={13} />
          <span>최대 노출 포즈 미리보기</span>
        </div>
        <div className="ew-pose-grid" role="group" aria-label="최대 노출 포즈 미리보기">
          {WORST_POSE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`ew-pose-btn ${activeWorstPoseId === preset.id ? "active" : ""}`}
              disabled={busy}
              onClick={() => onApplyWorstPose(preset)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="ew-section">
        <div className="ew-title">
          <AlertTriangle size={13} />
          <span>숨은 영역 · 노출 경고 ({warnings.length})</span>
        </div>

        {summary && (
          <div className="ew-metrics" data-testid="exposure-summary-metrics">
            <div className="ew-metric">
              <span>총 노출 픽셀</span>
              <strong>{summary.exposedPxTotal.toLocaleString()}px</strong>
            </div>
            <div className="ew-metric">
              <span>최대 노출 깊이</span>
              <strong>{summary.maxDepthPx.toFixed(1)}px</strong>
            </div>
            <div className="ew-metric">
              <span>모션 구멍</span>
              <strong>{summary.holes.holePxTotal.toLocaleString()}px</strong>
            </div>
            <div className="ew-metric">
              <span>최악 포즈</span>
              <strong title={summary.holes.worstPose ?? "없음"}>
                {summary.holes.worstPose ?? "없음"}
              </strong>
            </div>
          </div>
        )}

        {warnings.length === 0 ? (
          <div className="ew-empty">주요 가림 파츠의 숨은 영역 경고가 없습니다.</div>
        ) : (
          <div className="ew-list" role="list">
            {warnings.map((w) => (
              <button
                key={w.id}
                type="button"
                role="listitem"
                className={`ew-row sev-${w.severity} ${selected === w.id ? "selected" : ""}`}
                onClick={() => onSelectPart(w.id)}
              >
                <div className="ew-row-top">
                  <span className="ew-badge">
                    {w.severity === "high" ? "높음" : w.severity === "medium" ? "주의" : "참고"}
                  </span>
                  <strong className="ew-part-name">{w.name}</strong>
                  <span className="ew-hidden-count">숨은 {w.hiddenPx.toLocaleString()}px</span>
                </div>
                <small className="ew-reason">{w.reason}</small>
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          className="ew-export-btn"
          disabled={busy || parts.length === 0}
          onClick={onExportArtPsd}
        >
          <ExternalLink size={13} />
          외부 편집용 PSD 내보내기 (PhotoCraft)…
        </button>
      </div>
    </div>
  );
}
