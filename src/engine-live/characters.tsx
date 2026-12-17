/** The stored characters, listed the same way on the broadcast screen and in the engine dialog. */
import { useState, useSyncExternalStore, type ReactNode } from "react";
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
}: {
  packs: EnginePackSummary[];
  samples: SampleSetting;
  render: (pack: EnginePackSummary, ours: boolean) => ReactNode;
}) {
  const { character } = useEngine();
  const { mine, builtin } = splitPacks(packs);
  // Hidden samples: only the chosen one stays, above the fold; shown ones are listed inside it.
  const chosen = samples.show ? [] : listedSamples(builtin, false, character);
  return (
    <>
      {mine.map((p) => render(p, true))}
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

/** 「삭제」 and its confirmation. */
export function RemoveCharacter({ pack }: { pack: EnginePackSummary }) {
  const { busy } = useEngine();
  const [asking, setAsking] = useState(false);
  const name = packName(pack);
  if (!asking)
    return (
      <button type="button" className="pack-remove" aria-label={`${name} 삭제`} disabled={!!busy} onClick={() => setAsking(true)}>
        <Trash2 size={12} aria-hidden="true" />
        삭제
      </button>
    );
  return (
    <div className="engine-confirm pack-confirm" role="alertdialog" aria-label={`${name} 삭제 확인`}>
      <p>엔진에서만 지워요. PSD와 프로젝트 파일은 그대로예요.</p>
      <div className="engine-row">
        <button type="button" onClick={() => setAsking(false)}>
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
  );
}
