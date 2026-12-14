import { useState } from "react";
import { AlertTriangle, Check, Info } from "lucide-react";
import type { ArtPsdReimportReport, ReimportPartReport, ReimportPartStatus } from "../io";
import { partLabel } from "../types";

export interface ArtPsdReimportModalProps {
  fileName: string;
  report: ArtPsdReimportReport;
  busy: boolean;
  onApply: () => void;
  onCancel: () => void;
}

const STATUS_PRIORITY: Record<ReimportPartStatus, number> = {
  visibleChanged: 0,
  added: 1,
  removed: 2,
  hiddenOnlyChanged: 3,
  unchanged: 4,
};

function statusLabel(status: ReimportPartStatus): string {
  switch (status) {
    case "visibleChanged":
      return "가시 변경";
    case "added":
      return "추가";
    case "removed":
      return "제거";
    case "hiddenOnlyChanged":
      return "숨은 영역";
    case "unchanged":
      return "변경 없음";
  }
}

function badgeClass(status: ReimportPartStatus): string {
  switch (status) {
    case "visibleChanged":
      return "ar-badge is-visible";
    case "added":
      return "ar-badge is-added";
    case "removed":
      return "ar-badge is-removed";
    case "hiddenOnlyChanged":
      return "ar-badge is-hidden";
    case "unchanged":
      return "ar-badge";
  }
}

/**
 * B6 modal presenting diffs and safety warnings before applying an externally edited art.psd
 * back into the active project. Blocks unsupported blend modes and requires explicit confirmation
 * when visible pixels or silhouettes changed.
 */
export default function ArtPsdReimportModal({
  fileName,
  report,
  busy,
  onApply,
  onCancel,
}: ArtPsdReimportModalProps) {
  const [ackVisible, setAckVisible] = useState(false);

  let hiddenOnlyCount = 0;
  let visibleCount = 0;
  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;
  const changedParts: ReimportPartReport[] = [];

  for (const p of report.parts) {
    if (p.status === "hiddenOnlyChanged") {
      hiddenOnlyCount++;
      changedParts.push(p);
    } else if (p.status === "visibleChanged") {
      visibleCount++;
      changedParts.push(p);
    } else if (p.status === "added") {
      addedCount++;
      changedParts.push(p);
    } else if (p.status === "removed") {
      removedCount++;
      changedParts.push(p);
    } else {
      unchangedCount++;
    }
  }

  changedParts.sort((a, b) => STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status]);

  const canApply =
    !busy &&
    !report.hasUnsupportedBlendModes &&
    (!report.hasVisibleChanges || ackVisible);

  return (
    <div className="ar-modal">
      <div className="ar-summary">
        <strong>{fileName}</strong>
        <span>
          숨은 영역 {hiddenOnlyCount} · 가시 변경 {visibleCount} · 추가 {addedCount} · 제거{" "}
          {removedCount} · 유지 {unchangedCount}
        </span>
      </div>

      {report.hasUnsupportedBlendModes && (
        <div className="st-status is-error" role="alert">
          <AlertTriangle size={14} />
          <div>
            <strong>
              지원하지 않는 블렌드 모드가 포함되어 있어 가져올 수 없습니다 (normal · multiply ·
              additive만 지원)
            </strong>
            {report.warnings.map((w, i) => (
              <small key={i}>{w}</small>
            ))}
          </div>
        </div>
      )}

      {report.hasVisibleChanges && (
        <div className="st-status is-warn" role="alert">
          <AlertTriangle size={14} />
          <div>
            <strong>정지 원화의 가시 영역(실루엣·색상)이 변경되었습니다</strong>
            <small>
              가시 영역 수정은 정지 상태의 원본 외형을 바꿉니다. 의도한 수정인지 확인한 뒤 적용하세요.
            </small>
            <label className="ar-confirm">
              <input
                type="checkbox"
                data-testid="confirm-visible-changes"
                checked={ackVisible}
                disabled={busy || report.hasUnsupportedBlendModes}
                onChange={(e) => setAckVisible(e.target.checked)}
              />
              <span>가시 영역 변경을 확인했고 프로젝트에 반영합니다</span>
            </label>
          </div>
        </div>
      )}

      {report.hasBlendWarnings && !report.hasUnsupportedBlendModes && (
        <div className="st-status is-warn">
          <AlertTriangle size={14} />
          <div>
            <strong>비 normal 블렌드 모드가 감지되었습니다</strong>
            <small>
              multiply/additive 모드는 .flat2rig 프로젝트에서 보존되지만, Cubism용 PSD
              내보내기에서는 지원되지 않습니다.
            </small>
          </div>
        </div>
      )}

      {changedParts.length > 0 ? (
        <div className="ar-list" role="list" aria-label="변경된 파츠 목록">
          {changedParts.map((p) => (
            <div key={p.id} className="ar-row" role="listitem">
              <div className="ar-row-head">
                <strong>{partLabel(p.id)}</strong>
                <div className="ar-badges">
                  <span className={badgeClass(p.status)}>{statusLabel(p.status)}</span>
                  {p.blendMode !== "normal" && (
                    <span className="ar-badge is-warn">{p.blendMode}</span>
                  )}
                </div>
              </div>
              {(p.status === "visibleChanged" || p.status === "removed") && (
                <small className="ar-delta">
                  가시 변경 {p.changedVisiblePx.toLocaleString()}px (
                  {(p.changedVisibleRatio * 100).toFixed(2)}%)
                </small>
              )}
              {p.warnings.map((w, i) => (
                <small key={i} className="ar-warn-text">
                  {w}
                </small>
              ))}
            </div>
          ))}
          {unchangedCount > 0 && (
            <div className="ar-unchanged">변경 없는 파츠 {unchangedCount}개는 그대로 유지됩니다.</div>
          )}
        </div>
      ) : (
        <div className="st-status is-ok">
          <Check size={14} />
          <div>
            <strong>변경된 파츠가 없습니다</strong>
            <small>가시 영역과 숨은 영역 모두 현재 프로젝트와 동일합니다.</small>
          </div>
        </div>
      )}

      <div className="ar-note">
        <Info size={13} />
        <span>
          기존 랜드마크(수동·승인), 리깅 프로파일, 모양·표정 프리셋은 유지되며, 수정된 파츠 출처는
          &apos;manual&apos;로 기록됩니다.
        </span>
      </div>

      <div className="modal-actions">
        <button type="button" disabled={busy} onClick={onCancel}>
          취소
        </button>
        <button
          type="button"
          className="primary"
          data-action="apply-art-reimport"
          disabled={!canApply}
          onClick={onApply}
        >
          수정 사항 적용
        </button>
      </div>
    </div>
  );
}
