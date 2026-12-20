/** The stored characters, listed the same way on the broadcast screen and in the engine dialog. */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Trash2 } from "lucide-react";
import type { EnginePackSummary } from "../engineHost";
import { readSettings, writeSettings } from "../cast/logic";
import { removeCharacter, restoreChloe, useEngine } from "./store";
import { CHLOE_ID, CHLOE_LABEL } from "./logic";
import "./engine-live.css";

/** Ours (`f2r-`, which the user put in and may delete) apart from the engine's own. */
export function splitPacks(packs: EnginePackSummary[]) {
  return {
    // The character the app carries comes after the ones the user made.
    mine: packs
      .filter((p) => p.id.startsWith("f2r-"))
      .sort((a, b) => Number(a.id === CHLOE_ID) - Number(b.id === CHLOE_ID)),
    builtin: packs.filter((p) => !p.id.startsWith("f2r-")),
  };
}

export const packName = (pack: EnginePackSummary) => (pack.id === CHLOE_ID ? CHLOE_LABEL : (pack.name ?? pack.id));

/** Offered while the engine has no Chloe (the user deleted her). */
export function RestoreChloe() {
  const { busy, packs } = useEngine();
  if (packs.some((p) => p.id === CHLOE_ID)) return null;
  return (
    <button type="button" className="pack-restore" disabled={!!busy} onClick={() => void restoreChloe()}>
      클로이 다시 넣기
    </button>
  );
}

/** "12월 17일 14:05": enough to tell two versions of the same day apart. */
export function packDate(modified: number | null | undefined): string {
  if (!modified) return "";
  const d = new Date(modified);
  const two = (n: number) => String(n).padStart(2, "0");
  const year = d.getFullYear() === new Date().getFullYear() ? "" : `${d.getFullYear()}년 `;
  return `${year}${d.getMonth() + 1}월 ${d.getDate()}일 ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Ours under one name: one entry per name, in list order, each with its versions newest first. */
export function packGroups(packs: EnginePackSummary[]): EnginePackSummary[][] {
  const groups = new Map<string, EnginePackSummary[]>();
  for (const p of packs) groups.set(packName(p), [...(groups.get(packName(p)) ?? []), p]);
  return [...groups.values()].map((g) => [...g].sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0)));
}

/**
 * What tells a character apart from others of the same name: the end of its id where the ids part
 * ("sd2", "v10"), else the day it was put in. Empty when its name is its own.
 */
export function versionLabel(pack: EnginePackSummary, packs: EnginePackSummary[]): string {
  const same = packs.filter((p) => packName(p) === packName(pack));
  if (same.length < 2) return "";
  const ids = same.map((p) => p.id.replace(/^f2r-/, ""));
  let common = ids[0];
  for (const id of ids) while (!id.startsWith(common)) common = common.slice(0, -1);
  // Back to a whole word: "rritteang-v1" and "rritteang-v12" part at "v1", not at "2".
  const cut = common.includes("-") ? common.lastIndexOf("-") + 1 : 0;
  const own = pack.id.replace(/^f2r-/, "").slice(cut);
  return own || packDate(pack.modified) || pack.id;
}

/** Date put in, and the id when the name alone does not say which one this is. */
export function PackMeta({ pack, packs }: { pack: EnginePackSummary; packs: EnginePackSummary[] }) {
  const same = packs.filter((p) => (p.name ?? p.id) === (pack.name ?? pack.id)).length > 1;
  const text = [same ? pack.id : "", packDate(pack.modified)].filter(Boolean).join(" · ");
  return text ? <small className="pack-meta">{text}</small> : null;
}

/** The engine's samples to list: all of them, or only the chosen one while they are hidden. */
export function listedSamples(builtin: EnginePackSummary[], showSamples: boolean, chosen: string | null | undefined) {
  return showSamples ? builtin : builtin.filter((p) => p.id === chosen);
}

/** What a list of characters holds: ours, and the engine's samples by the rule above. */
export function listedPacks(packs: EnginePackSummary[], showSamples: boolean, chosen: string | null | undefined) {
  const samples = listedSamples(splitPacks(packs).builtin, showSamples, chosen);
  return packs.filter((p) => p.id.startsWith("f2r-") || samples.includes(p));
}

const sampleListeners = new Set<() => void>();
const watchSamples = (listener: () => void) => {
  sampleListeners.add(listener);
  return () => void sampleListeners.delete(listener);
};

/** The saved 「엔진 샘플 캐릭터 보기」 choice, for screens that do not hold the cast settings. */
export type SampleSetting = { show: boolean; set: (show: boolean) => void };

export function useSampleSetting(): SampleSetting {
  // Shared: the engine dialog's checkbox also changes the list behind it.
  const show = useSyncExternalStore(watchSamples, () => readSettings().showSamples);
  return {
    show,
    set: (next) => {
      writeSettings({ ...readSettings(), showSamples: next });
      sampleListeners.forEach((listener) => listener());
    },
  };
}

/** Our characters first; the engine's own samples folded below, hidden unless asked for. */
export function CharacterGroups({
  packs,
  samples,
  render,
  renderGroup,
}: {
  packs: EnginePackSummary[];
  samples: SampleSetting;
  render: (pack: EnginePackSummary, ours: boolean) => ReactNode;
  /** Ours one entry per name, its versions inside, instead of one entry each. */
  renderGroup?: (versions: EnginePackSummary[]) => ReactNode;
}) {
  const { character } = useEngine();
  const { mine, builtin } = splitPacks(packs);
  // Hidden samples: only the chosen one stays, above the fold; shown ones are listed inside it.
  const chosen = samples.show ? [] : listedSamples(builtin, false, character);
  return (
    <>
      {renderGroup ? packGroups(mine).map(renderGroup) : mine.map((p) => render(p, true))}
      {chosen.map((p) => render(p, false))}
      {(builtin.length > 0 || !mine.some((p) => p.id === CHLOE_ID)) && (
        <details className="pack-builtin">
          <summary>엔진 샘플{builtin.length > 0 && ` ${builtin.length}`}</summary>
          <RestoreChloe />
          {builtin.length > 0 && (
            <label className="engine-consent">
              <input type="checkbox" checked={samples.show} onChange={(e) => samples.set(e.target.checked)} />
              엔진 샘플 캐릭터 보기
            </label>
          )}
          {samples.show && builtin.map((p) => render(p, false))}
        </details>
      )}
    </>
  );
}

/** 「삭제」 and its confirmation, a dialog in the middle of the window. */
export function RemoveCharacter({ pack, label = "", iconOnly = false }: { pack: EnginePackSummary; label?: string; iconOnly?: boolean }) {
  const { busy } = useEngine();
  const [asking, setAsking] = useState(false);
  const name = label ? `${packName(pack)} · ${label}` : packName(pack);
  useEffect(() => {
    if (!asking) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setAsking(false);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [asking]);
  return (
    <>
      <button
        type="button"
        className={`pack-remove${iconOnly ? " is-icon" : ""}`}
        aria-label={`${name} 삭제`}
        title={`${name} 삭제`}
        disabled={!!busy}
        onClick={() => setAsking(true)}
      >
        <Trash2 size={12} aria-hidden="true" />
        {!iconOnly && "삭제"}
      </button>
      {asking &&
        createPortal(
          <div className="modal-backdrop pack-remove-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setAsking(false)}>
            <div className="modal pack-confirm" role="alertdialog" aria-modal="true" aria-label={`${name} 삭제 확인`}>
              <h2>{name} 삭제</h2>
              <p>엔진에서만 지워요. PSD와 프로젝트 파일은 그대로예요.</p>
              <p className="pack-meta">
                {[pack.id, packDate(pack.modified)].filter(Boolean).join(" · ")}
              </p>
              <div className="engine-row pack-confirm-actions">
                <button type="button" autoFocus onClick={() => setAsking(false)}>
                  그만두기
                </button>
                <button
                  type="button"
                  className="engine-danger"
                  disabled={!!busy}
                  onClick={() => {
                    setAsking(false);
                    void removeCharacter(pack.id);
                  }}
                >
                  삭제
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
