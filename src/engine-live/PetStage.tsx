/** The transparent desktop pet window: the engine stage of the chosen character, or an offer to
 *  start the engine. */
import { useCallback, useEffect, useState } from "react";
import { Lock, Maximize2, Move, X } from "lucide-react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import * as host from "../engineHost";
import { closePetWindow, openPetWindow, setPetPassthrough } from "../native";
import { CHLOE_ID, explainError, isEngineGone, pickCharacter, statusClientIds, type EngineError } from "./logic";
import { defaultFraming, FRAMINGS, framingKey, readFrameData, readFraming, writeFraming } from "./framing";
import EngineView from "./EngineView";
import { CHARACTER_KEY, engineDir, EPOCH_KEY } from "./store";
import { PET_LOCK_KEY, PET_SIZES } from "./pet";
import ErrorNote from "./ErrorNote";
import "./engine-live.css";

type Phase =
  | { id: "checking" }
  | { id: "off"; installed: boolean; error?: EngineError }
  | { id: "starting" }
  | { id: "on"; baseUrl: string; key: number };

const HEARTBEAT_MS = 4000;

const stored = (key: string) => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** Sends the chosen character once this window's stage has connected. */
async function selectWhenConnected(alive: () => boolean) {
  const before = new Set<string>();
  for (let i = 0; i < 180 && alive(); i++) {
    // A slow answer while the engine bundles is not a reason to give up.
    const ids = await host.engineAgentStatus().then(statusClientIds, () => null);
    if (ids && i === 0) ids.forEach((id) => before.add(id));
    else if (ids && (ids.some((id) => !before.has(id)) || (i > 30 && ids.length))) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const saved = stored(CHARACTER_KEY);
  // A saved id whose pack is gone must not leave the engine on its own default character.
  const packs = await host.engineListPacks(engineDir()).catch(() => []);
  const character = packs.length ? pickCharacter(packs, saved) : saved;
  if (alive() && character) await host.engineAgentState({ characterId: character });
}

export default function PetStage() {
  const [phase, setPhase] = useState<Phase>({ id: "checking" });
  const [locked, setLocked] = useState(stored(PET_LOCK_KEY) === "1");
  const [menu, setMenu] = useState(false);
  const [character, setCharacter] = useState(() => stored(CHARACTER_KEY));
  const [chosen, setChosen] = useState(() => readFraming("pet"));
  const data = readFrameData(character);
  const framing = chosen ?? (data ? defaultFraming(data, "pet") : "full");

  const check = useCallback(async () => {
    try {
      const status = await host.engineStatus(engineDir());
      setPhase(
        status.state === "running" && status.baseUrl
          ? { id: "on", baseUrl: status.baseUrl, key: Date.now() }
          : { id: "off", installed: status.state === "installed" },
      );
    } catch (error) {
      setPhase({ id: "off", installed: false, error: explainError(error) });
    }
  }, []);

  const start = async () => {
    setPhase({ id: "starting" });
    try {
      const packs = await host.engineListPacks(engineDir()).catch(() => []);
      const wanted = pickCharacter(packs, stored(CHARACTER_KEY));
      const status = await host.engineStart(engineDir());
      // The engine's own default would otherwise win over the page's `char`.
      if (wanted) await host.engineBridge("iphone-control", { characterId: wanted }).catch(() => {});
      if (status.baseUrl) setPhase({ id: "on", baseUrl: status.baseUrl, key: Date.now() });
    } catch (error) {
      setPhase({ id: "off", installed: true, error: explainError(error) });
    }
  };

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    document.body.style.overflow = "hidden";
    void setPetPassthrough(stored(PET_LOCK_KEY) === "1");
    void check();
    const onStorage = (e: StorageEvent) => {
      // The main window restarted the engine or changed the character.
      if (e.key === EPOCH_KEY) setTimeout(() => void check(), 500);
      if (e.key === PET_LOCK_KEY) setLocked(e.newValue === "1");
      if (e.key === CHARACTER_KEY) setCharacter(e.newValue);
      if (e.key === framingKey("pet")) setChosen(readFraming("pet"));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [check]);

  const key = phase.id === "on" ? phase.key : 0;
  useEffect(() => {
    if (!key) return;
    let alive = true;
    void selectWhenConnected(() => alive).catch(() => {});
    return () => {
      alive = false;
    };
  }, [key]);

  // Notice a stopped engine, and one started from the main window.
  useEffect(() => {
    if (phase.id !== "on" && phase.id !== "off") return;
    const timer = window.setInterval(() => {
      void host
        .engineAgentStatus()
        .then(() => {
          if (phase.id === "off") void check();
        })
        .catch((error) => {
          if (phase.id === "on" && isEngineGone(error)) setPhase({ id: "off", installed: true });
        });
    }, HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [phase.id, check]);

  const drag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    setMenu(false);
    void getCurrentWebviewWindow().startDragging().catch(() => {});
  };
  const openMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setMenu(true);
  };
  const lock = () => {
    window.localStorage.setItem(PET_LOCK_KEY, "1");
    setLocked(true);
    setMenu(false);
    void setPetPassthrough(true);
  };

  return (
    <div className={`engine-pet${locked ? " is-locked" : ""}`} data-phase={phase.id} onContextMenu={openMenu}>
      {phase.id === "on" && (
        <>
          <EngineView key={phase.key} title="데스크톱 펫" baseUrl={phase.baseUrl} data={data} framing={framing} character={character ?? CHLOE_ID} />
          <div className="engine-pet-drag" onPointerDown={drag} />
        </>
      )}
      {(phase.id === "off" || phase.id === "starting" || phase.id === "checking") && (
        <div className="engine-pet-card" onPointerDown={drag}>
          {phase.id === "checking" && <p>확인하는 중…</p>}
          {phase.id === "starting" && <p>엔진을 켜는 중…</p>}
          {phase.id === "off" && (
            <>
              {phase.error && <ErrorNote error={phase.error} />}
              <p>엔진이 꺼져 있어요.</p>
              {phase.installed ? (
                <button type="button" className="primary" onPointerDown={(e) => e.stopPropagation()} onClick={() => void start()}>
                  엔진 켜기
                </button>
              ) : (
                <p className="muted tiny">flat2rig 창의 엔진 설정에서 설치해 주세요.</p>
              )}
            </>
          )}
        </div>
      )}
      {!locked && (
        <div className="engine-pet-bar">
          <button type="button" title="창 이동 (드래그)" aria-label="창 이동" onPointerDown={drag}>
            <Move size={14} />
          </button>
          <button type="button" title="크기" aria-label="크기" onClick={() => setMenu((v) => !v)}>
            <Maximize2 size={14} />
          </button>
          <button type="button" title="클릭 통과 켜기 (해제는 flat2rig 창에서)" aria-label="클릭 통과 켜기" onClick={lock}>
            <Lock size={14} />
          </button>
          <button type="button" title="펫 창 닫기" aria-label="펫 창 닫기" onClick={() => void closePetWindow()}>
            <X size={14} />
          </button>
        </div>
      )}
      {menu && !locked && (
        <div className="engine-pet-menu" role="menu">
          {data &&
            FRAMINGS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="menuitemradio"
                aria-checked={framing === f.id}
                onClick={() => {
                  setMenu(false);
                  writeFraming("pet", f.id);
                  setChosen(f.id);
                }}
              >
                {framing === f.id ? "✓ " : ""}
                {f.label}
              </button>
            ))}
          {data && <hr />}
          {PET_SIZES.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(false);
                void openPetWindow(s.width, s.height);
              }}
            >
              {s.label}
            </button>
          ))}
          <button type="button" role="menuitem" onClick={lock}>
            클릭 통과 (해제는 flat2rig 창에서)
          </button>
          <button type="button" role="menuitem" onClick={() => void closePetWindow()}>
            닫기
          </button>
        </div>
      )}
    </div>
  );
}
