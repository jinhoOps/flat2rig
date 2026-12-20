/** Character, motion, expression and pet controls for the live stage. */
import { useEffect, useState, type ReactNode } from "react";
import { requestMode } from "../app/mode";
import { engineOpenLink } from "../engineHost";
import {
  closePetWindow,
  getPetWindowState,
  openPetWindow,
  setPetPassthrough,
  type PetWindowState,
} from "../native";
import { expressionLabel, SLIDERS, SMILES, type MotionMode } from "./logic";
import {
  playMotion,
  setExpression,
  setMode,
  setSlider,
  showCharacter,
  stopEngine,
  talk,
  toggleSmile,
  useEngine,
} from "./store";
import { pickPackFolder } from "./pickers";
import { listedPacks, useSampleSetting } from "./characters";
import { PET_LOCK_KEY } from "./pet";

const MODES: readonly { id: MotionMode; label: string }[] = [
  { id: "auto", label: "자동" },
  { id: "mouse", label: "마우스 따라보기" },
  { id: "manual", label: "직접 조작" },
];

export function PetButtons() {
  const [pet, setPet] = useState<PetWindowState | null>(null);
  useEffect(() => {
    void getPetWindowState().then(setPet);
    // The pet window has its own lock and close buttons.
    const refresh = () => void getPetWindowState().then(setPet);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const unlock = async () => {
    window.localStorage.removeItem(PET_LOCK_KEY);
    setPet(await setPetPassthrough(false));
  };
  return (
    <div className="engine-row">
      <button
        type="button"
        data-action="engine-pet"
        onClick={async () => setPet(pet?.open ? await closePetWindow() : await openPetWindow())}
      >
        {pet?.open ? "펫 창 닫기" : "데스크톱 펫으로 띄우기"}
      </button>
      {pet?.open && pet.passthrough && (
        <button type="button" onClick={() => void unlock()}>
          펫 클릭 통과 해제
        </button>
      )}
    </div>
  );
}

export default function LiveControls({
  motion,
}: {
  /** The open project's motion settings, shown with the movement controls. */
  motion?: ReactNode;
}) {
  const { packs, character, mode, sliders, expressions, expression, smile, talking, motion: playing } = useEngine();
  const shown = packs.find((p) => p.id === character);
  const canSmile = !!shown?.smile;
  const motions = shown?.motions ?? [];
  const listed = listedPacks(packs, useSampleSetting().show, character);
  return (
    <>
      <section>
        <div className="section-title">
          <h2>캐릭터</h2>
        </div>
        <select
          aria-label="캐릭터 선택"
          value={character ?? ""}
          onChange={(e) => void showCharacter(e.target.value)}
        >
          {character && !packs.some((p) => p.id === character) && (
            <option value={character}>{character}</option>
          )}
          {listed.map((p) => (
            <option key={p.id} value={p.id} title={p.id}>
              {/* The id only helps when two characters share a name. */}
              {p.name && listed.every((o) => o.id === p.id || o.name !== p.name) ? p.name : `${p.name ?? ""} (${p.id})`}
            </option>
          ))}
        </select>
        <button type="button" className="full" onClick={() => void pickPackFolder()}>
          캐릭터 폴더 열기
        </button>
      </section>

      <section>
        <div className="section-title">
          <h2>움직임</h2>
        </div>
        <div className="seg engine-modes" role="group" aria-label="움직임 방식">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={mode === m.id ? "active" : ""}
              onClick={() => setMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
        {mode === "mouse" && <p className="muted tiny">무대 위에서 마우스를 움직여 보세요.</p>}
        {mode === "manual" &&
          SLIDERS.map((s) => (
            <div className="param-row" key={s.id}>
              <div className="param-head">
                <label htmlFor={`engine-${s.id}`}>{s.label}</label>
                <span className="param-val">{(sliders[s.id] ?? s.rest).toFixed(s.max > 1 ? 0 : 2)}</span>
              </div>
              <input
                id={`engine-${s.id}`}
                aria-label={s.label}
                type="range"
                min={s.min}
                max={s.max}
                step={s.max > 1 ? 1 : 0.05}
                value={sliders[s.id] ?? s.rest}
                disabled={s.id === "eyes" && !!smile}
                onChange={(e) => setSlider(s.id, +e.target.value)}
              />
            </div>
          ))}
        <button
          type="button"
          className={`full${talking ? " active" : ""}`}
          data-action="engine-talk"
          aria-pressed={talking}
          onClick={() => void talk()}
        >
          {talking ? "말하는 중… 멈추기" : "말하기 (입 움직임 시험)"}
        </button>
        {motions.length > 0 && (
          <div className="candidate-pills" role="group" aria-label="동작">
            {motions.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`compact-pill${playing === m.id ? " active" : ""}`}
                data-motion={m.id}
                aria-pressed={playing === m.id}
                title="한 번 더 누르면 멈춰요"
                onClick={() => void playMotion(m.id)}
              >
                {m.name}
                {m.loop ? " (반복)" : ""}
              </button>
            ))}
          </div>
        )}
        {motion}
      </section>

      {(expressions.length > 0 || canSmile) && (
        <section>
          <div className="section-title">
            <h2>표정</h2>
          </div>
          <div className="candidate-pills">
            {expressions.map((id) => (
              <button
                key={id}
                type="button"
                className={`compact-pill${!smile && expression === id ? " active" : ""}`}
                onClick={() => void setExpression(id)}
              >
                {expressionLabel(id)}
              </button>
            ))}
            {canSmile &&
              SMILES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`compact-pill${smile === s.id ? " active" : ""}`}
                  data-smile={s.id}
                  aria-pressed={smile === s.id}
                  onClick={() => void toggleSmile(s.id)}
                >
                  {s.label}
                </button>
              ))}
          </div>
        </section>
      )}

      <section>
        <div className="section-title">
          <h2>다른 곳에서 쓰기</h2>
        </div>
        <PetButtons />
        {/* Work mode only; broadcasting never needs the studio. */}
        <button type="button" className="full" onClick={() => void engineOpenLink("studio")}>
          LangCore 스튜디오 열기
        </button>
        <p className="muted tiny engine-leak-warning">
          스튜디오에서 프라이버시 모드를 끄면 실제 카메라 화면이 보여요. 그 창은 OBS로 잡지 마세요.
        </p>
        <button type="button" className="full" data-action="engine-cast" onClick={() => requestMode("cast")}>
          방송하기 (웹캠 · OBS)
        </button>
        <button type="button" className="full" onClick={() => void stopEngine()}>
          엔진 끄기
        </button>
      </section>
    </>
  );
}
