/**
 * 방송하기: character, engine, face tracking, faces and the OBS address. It draws nothing of the
 * character itself; the view in the middle is the OBS page.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Copy, Keyboard, Play, Square } from "lucide-react";
import * as host from "../engineHost";
import { castCharacter, chooseOutfit, engineDir, playMotion, playSkill, presetCharacter, refreshStatus, stopEngine, syncCast, toggleItem, useEngine } from "../engine-live/store";
import { defaultFraming, FRAMINGS, readFrameData, readFraming, saveFrameData, writeFraming, type Framing } from "../engine-live/framing";
import { explainError, pickCharacter, statusClientIds, type EngineError } from "../engine-live/logic";
import { itemFits, itemOn, outfitOf, swingOf } from "../engine-live/wear";
import ErrorNote from "../engine-live/ErrorNote";
import EngineModal from "../engine-live/EngineModal";
import { CharacterGroups, packDate, packName, RemoveCharacter, versionLabel } from "../engine-live/characters";
import ModeSwitch from "../app/ModeSwitch";
import { useWindowAway } from "../windowAway";
import { requestMode } from "../app/mode";
import { desktop, getAppVersion } from "../native";
import { fireFace, fireHotkey } from "./faces";
import { holdHotkeys, releaseHotkeys } from "./hotkeys";
import { closeTracker, onTray } from "./api";
import {
  acceleratorFromKey,
  assignHotkey,
  defaultHotkeys,
  ENGINE_PORT,
  FACES,
  hotkeyText,
  ITEM_SLOTS,
  MOTION_SLOTS,
  OBS_SIZES,
  obsUrl,
  obsView,
  OUTFIT_SLOT,
  SKILL_SLOT,
  previewUrl,
  readHotkeys,
  readSettings,
  writeHotkeys,
  writeSettings,
  type CastSettings,
  type HotkeyId,
} from "./logic";
import GuideDialog, { guideDismissed } from "./GuideDialog";
import TrackingPanel from "./TrackingPanel";
import "../engine-live/engine-live.css";
import "./cast.css";

const POLL_MS = 1500;

export default function CastScreen() {
  const { status, packs, character, expression, smile, motion, wear: worn, skill: playing, busy, error: engineError } = useEngine();
  const [settings, setSettings] = useState(readSettings);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<EngineError | null>(null);
  const [avatars, setAvatars] = useState<Record<string, string>>({});
  const [framed, setFramed] = useState(0);
  const [chosen, setChosen] = useState(() => readFraming("cast"));
  const [obsPages, setObsPages] = useState(0);
  const [keys, setKeys] = useState(readHotkeys);
  const [failed, setFailed] = useState<HotkeyId[]>([]);
  const [editing, setEditing] = useState<HotkeyId | null>(null);
  const [copied, setCopied] = useState(false);
  const [guide, setGuide] = useState(false);
  const [setup, setSetup] = useState(false);
  const [inTray, setInTray] = useState(false);
  const [appVersion, setAppVersion] = useState("");
  const running = status?.state === "running" && !!status.baseUrl;
  // With nothing chosen yet, the app's own character comes before any other.
  const current = pickCharacter(packs, character);

  const save = (patch: Partial<CastSettings>) =>
    setSettings((old) => {
      const next = { ...old, ...patch };
      writeSettings(next);
      return next;
    });
  const report = (e: unknown) => setError(explainError(e));

  useEffect(() => {
    // Small in a corner of the bar, so that a screenshot says which build it came from.
    if (desktop) void getAppVersion().then(setAppVersion);
    void refreshStatus();
    return () => void releaseHotkeys();
  }, []);

  useEffect(() => {
    if (current && current !== character) void castCharacter(current).catch(() => {});
  }, [current, character]);

  // Avatars and the framing boxes of every installed pack; both work with the engine off.
  const ids = packs
    .filter((p) => p.id.startsWith("f2r-") || settings.showSamples || p.id === current)
    .map((p) => p.id)
    .join();
  useEffect(() => {
    let alive = true;
    void (async () => {
      for (const id of ids ? ids.split(",") : []) {
        const preview = await host.enginePackPreview(id, engineDir()).catch(() => null);
        if (!alive || !preview) continue;
        if (preview.rig) saveFrameData(id, preview.rig);
        if (preview.avatar) setAvatars((old) => ({ ...old, [id]: `data:image/png;base64,${preview.avatar}` }));
        setFramed((n) => n + 1);
      }
    })();
    return () => {
      alive = false;
    };
  }, [ids]);

  // A minimized window still gets animation frames; an undisplayed frame of another origin gets none. The
  // preview stays loaded (and counted as a page of the engine), and OBS has its own.
  const away = useWindowAway();

  // Nothing is drawn for a window in the tray; OBS has its own page.
  useEffect(() => {
    if (!isTauri()) return;
    const listening = onTray((action) => {
      if (action === "hidden" || action === "shown") setInTray(action === "hidden");
    });
    return () => void listening.then((off) => off());
  }, []);

  const clients = useRef<string[]>([]);
  useEffect(() => {
    if (!running) {
      clients.current = [];
      setObsPages(0);
      return;
    }
    let alive = true;
    const poll = async () => {
      try {
        const now = statusClientIds(await host.engineAgentStatus());
        // A page that just connected (the camera window, OBS) does not know the choice yet.
        if (now.some((id) => !clients.current.includes(id))) await syncCast();
        clients.current = now;
        const obs = await host.engineBridge("obs-status");
        if (alive) setObsPages(Number(obs.obsCount) || 0);
      } catch {
        // Stopped from outside (the tray, the editor): ask what is true now.
        if (alive) await refreshStatus();
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [running]);

  const startEngine = async () => {
    setError(null);
    setStarting(true);
    try {
      await host.engineStart(engineDir());
      // Before the status says "running" and the page is mounted.
      await presetCharacter(current);
      await refreshStatus();
    } catch (e) {
      report(e);
    } finally {
      setStarting(false);
    }
  };

  // ---- Hotkeys ----
  const shownPack = packs.find((p) => p.id === current);
  const hasSkill = !!swingOf(shownPack?.wear, worn[current ?? ""] ?? {})?.skill;
  useEffect(() => {
    // Released while a key is being chosen, so that the key reaches this window.
    if (editing) void releaseHotkeys();
    // The key of a move is left to other programs while the clothes have none.
    else void holdHotkeys(hasSkill ? keys : { ...keys, skill: "" }, fireHotkey).then(setFailed);
  }, [keys, editing, hasSkill]);
  useEffect(() => {
    if (!editing) return;
    const press = (e: KeyboardEvent) => {
      e.preventDefault();
      const accelerator = e.code === "Escape" ? null : acceleratorFromKey(e);
      if (e.code === "Backspace" || accelerator) {
        const next = assignHotkey(keys, editing, accelerator ?? "");
        writeHotkeys(next);
        setKeys(next);
      }
      if (e.code === "Escape" || e.code === "Backspace" || accelerator) setEditing(null);
    };
    window.addEventListener("keydown", press, true);
    return () => window.removeEventListener("keydown", press, true);
  }, [editing, keys]);

  // ---- OBS ----
  const data = useMemo(() => readFrameData(current), [current, framed]);
  const framing: Framing = chosen ?? (data ? defaultFraming(data, "cast") : "full");
  const size = OBS_SIZES[framing];
  const url = status?.baseUrl && current ? obsUrl(status.baseUrl, current, data ? obsView(data, framing, size) : null) : "";
  const copy = async () => {
    await navigator.clipboard.writeText(url);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  // The character shown here is an OBS page as well.
  const viewing = running && settings.showCharacter && !inTray;
  const obsConnected = obsPages - (viewing ? 1 : 0) > 0;

  const installed = status?.state === "installed" || running;
  const shown = packs.find((p) => p.id === current);
  const hasSmile = !!packs.find((p) => p.id === current)?.smile;
  const faces = FACES.filter((f) => hasSmile || (f.id !== "smile" && f.id !== "laugh"));
  const motions = shown?.motions ?? [];
  const wear = shown?.wear;
  const choice = worn[shown?.id ?? ""] ?? {};
  const skillItem = wear?.items.find((i) => i.id === outfitOf(wear, choice)?.swing?.item);
  const keyButton = (id: HotkeyId) => (
    <button
      type="button"
      className={`cast-key${failed.includes(id) ? " is-failed" : ""}`}
      data-key={id}
      title="단축키 바꾸기"
      onClick={() => setEditing(editing === id ? null : id)}
    >
      {editing === id ? "키 입력…" : hotkeyText(keys[id])}
    </button>
  );

  return (
    <div className="cast">
      <header className="cast-bar">
        <ModeSwitch mode="cast" />
        <span className="cast-appver" data-version={appVersion}>
          {appVersion && `flat2rig v${appVersion}`}
        </span>
        <span className={`cast-dot${running ? " is-on" : ""}`}>{running ? "엔진 켜짐" : "엔진 꺼짐"}</span>
        {running ? (
          <button type="button" data-action="cast-engine-stop" disabled={busy === "stop"} onClick={() => void closeTracker().then(stopEngine)}>
            <Square size={14} /> 끄기
          </button>
        ) : (
          <button type="button" className="primary" data-action="cast-engine-start" disabled={starting || !installed} onClick={() => void startEngine()}>
            <Play size={14} /> {starting ? "켜는 중…" : "엔진 켜기"}
          </button>
        )}
        {status && !installed && (
          <button type="button" onClick={() => setSetup(true)}>
            엔진 설정
          </button>
        )}
      </header>
      {(error ?? engineError) && (
        <div className="cast-error" role="alert">
          <ErrorNote error={(error ?? engineError)!} />
        </div>
      )}

      <div className="cast-body">
        <section className="cast-card cast-characters" aria-label="캐릭터">
          <CharacterGroups
            packs={packs}
            samples={{ show: settings.showSamples, set: (showSamples) => save({ showSamples }) }}
            render={(p, ours) => {
              const label = versionLabel(p, packs);
              return (
                <div key={p.id} className="cast-character">
                  <button
                    type="button"
                    className={`cast-pick${p.id === current ? " active" : ""}`}
                    aria-pressed={p.id === current}
                    title={[p.id, packDate(p.modified)].filter(Boolean).join(" · ")}
                    onClick={() => void castCharacter(p.id).catch(report)}
                  >
                    {avatars[p.id] ? <img src={avatars[p.id]} alt="" /> : <span className="cast-noavatar" />}
                    <span className="cast-name">{packName(p)}</span>
                    {label && <span className="cast-version">{label}</span>}
                  </button>
                  {ours && <RemoveCharacter pack={p} label={label} iconOnly />}
                </div>
              );
            }}
            renderGroup={(versions) => {
              const p = versions.find((v) => v.id === current) ?? versions[0];
              const label = versionLabel(p, packs);
              return (
                <div key={versions[0].id} className="cast-character">
                  <button
                    type="button"
                    className={`cast-pick${p.id === current ? " active" : ""}`}
                    aria-pressed={p.id === current}
                    title={[p.id, packDate(p.modified)].filter(Boolean).join(" · ")}
                    onClick={() => void castCharacter(p.id).catch(report)}
                  >
                    {avatars[p.id] ? <img src={avatars[p.id]} alt="" /> : <span className="cast-noavatar" />}
                    <span className="cast-name">{packName(p)}</span>
                  </button>
                  {versions.length > 1 && (
                    <div className="cast-versions" role="group" aria-label={`${packName(p)} 버전`}>
                      {versions.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          className={v.id === p.id ? "active" : ""}
                          aria-pressed={v.id === p.id}
                          title={[v.id, packDate(v.modified)].filter(Boolean).join(" · ")}
                          onClick={() => void castCharacter(v.id).catch(report)}
                        >
                          {versionLabel(v, packs)}
                        </button>
                      ))}
                    </div>
                  )}
                  <RemoveCharacter pack={p} label={label} iconOnly />
                </div>
              );
            }}
          />
          {!packs.some((p) => p.id.startsWith("f2r-")) && (
            <button type="button" onClick={() => requestMode("work")}>
              만들기에서 캐릭터 만들기
            </button>
          )}
        </section>

        <section className="cast-card cast-stage" aria-label="방송 화면">
          <div className="seg" role="group" aria-label="화면 구도">
            {data &&
              FRAMINGS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={framing === f.id ? "active" : ""}
                  onClick={() => {
                    writeFraming("cast", f.id);
                    setChosen(f.id);
                  }}
                >
                  {f.label}
                </button>
              ))}
          </div>
          <div className="cast-view-area">
            <div className={`cast-view${away ? " is-resting" : ""}`} style={{ aspectRatio: `${size.width} / ${size.height}` }}>
              {/* No `allow="camera"`: this page cannot open a camera even if it tried. */}
              {viewing && url && (
                <iframe key={url} title="방송 화면" src={previewUrl(url)} style={{ colorScheme: "light" }} />
              )}
            </div>
          </div>
          <label className="engine-consent">
            <input type="checkbox" checked={settings.showCharacter} onChange={(e) => save({ showCharacter: e.target.checked })} />
            캐릭터 보기
          </label>
          {running && !settings.saverHintSeen && (
            <div className="cast-hint" role="note">
              <p className="tiny">
                캐릭터 보기를 끄면 CPU를 아낄 수 있어요. OBS 화면은 그대로예요.
                <br />
                한 대로 게임과 방송을 같이 한다면 「카메라 30fps로 줄이기」도 켤 수 있어요.
              </p>
              <button type="button" className="cast-reset" data-action="cast-hint-close" onClick={() => save({ saverHintSeen: true })}>
                닫기
              </button>
            </div>
          )}
        </section>

        <div className="cast-side">
          <TrackingPanel
            running={running}
            character={current}
            fixedArms={shown?.arms === false}
            openArms={shown?.openArms}
            restArms={shown?.restArms}
            armDeg={shown?.armPoseDeg}
            armMax={shown?.armMax}
            settings={settings}
            save={save}
            onError={report}
          />

          <section className="cast-card" aria-label="표정">
            <div className="cast-faces">
              {faces.map((f) => {
                const on = f.id === "smile" || f.id === "laugh" ? smile === f.id : !smile && expression === f.id;
                return (
                  <div key={f.id} className="cast-face">
                    <button type="button" data-face={f.id} className={on ? "active" : ""} disabled={!running} onClick={() => fireFace(f.id)}>
                      {f.label}
                    </button>
                    {keyButton(f.id)}
                  </div>
                );
              })}
            </div>
            {editing && <p className="tiny">새 키를 누르세요. Esc 취소 · Backspace 지우기</p>}
            {failed.length > 0 && (
              <p className="tiny cast-warn" role="alert">
                {failed.map((id) => hotkeyText(keys[id])).join(", ")}: 다른 프로그램이 쓰고 있어 등록하지 못했어요. 다른 키를 골라 주세요.
              </p>
            )}
            <button
              type="button"
              className="cast-reset"
              onClick={() => {
                const next = defaultHotkeys();
                writeHotkeys(next);
                setKeys(next);
              }}
            >
              <Keyboard size={13} /> 기본 키로
            </button>
          </section>

          {wear && (
            <section className="cast-card" aria-label="옷과 장신구">
              <p className="tiny">방송 중에 바로 바뀌어요. 고른 옷은 다음에 켤 때도 그대로예요.</p>
              {wear.outfits.length > 1 && (
                <div className="cast-face">
                  <div className="seg" role="group" aria-label="옷">
                    {wear.outfits.map((o) => {
                      const on = o === outfitOf(wear, choice);
                      return (
                        <button key={o.id} type="button" data-outfit={o.id} className={on ? "active" : ""} aria-pressed={on} onClick={() => chooseOutfit(o.id)}>
                          {o.name}
                        </button>
                      );
                    })}
                  </div>
                  {keyButton(OUTFIT_SLOT.id)}
                </div>
              )}
              <div className="cast-faces">
                {wear.items.map((item, i) => {
                  const slot = ITEM_SLOTS[i]?.id;
                  const on = itemOn(item, choice);
                  if (!itemFits(item, outfitOf(wear, choice))) return null;
                  return (
                    <div key={item.id} className="cast-face">
                      <button type="button" data-item={item.id} className={on ? "active" : ""} aria-pressed={on} onClick={() => toggleItem(item.id)}>
                        {item.name}
                      </button>
                      {slot && keyButton(slot)}
                    </div>
                  );
                })}
              </div>
              {outfitOf(wear, choice)?.swing?.skill && (
                <div className="cast-face">
                  <button
                    type="button"
                    data-action="cast-skill"
                    disabled={!running || !hasSkill || playing}
                    title={hasSkill ? undefined : `「${skillItem?.name}」 켜면 할 수 있어요`}
                    onClick={playSkill}
                  >
                    {skillItem?.name} 궁극기{playing ? " 하는 중…" : ""}
                  </button>
                  {keyButton(SKILL_SLOT.id)}
                </div>
              )}
            </section>
          )}

          {motions.length > 0 && (
            <section className="cast-card" aria-label="동작">
              <p className="tiny">카메라 없이 움직여 봐요. 한 번 더 누르면 멈춰요.</p>
              <div className="cast-faces">
                {motions.map((m, i) => {
                  const slot = MOTION_SLOTS[i]?.id;
                  return (
                    <div key={m.id} className="cast-face">
                      <button
                        type="button"
                        data-motion={m.id}
                        className={motion === m.id ? "active" : ""}
                        aria-pressed={motion === m.id}
                        disabled={!running}
                        onClick={() => void playMotion(m.id)}
                      >
                        {m.name}
                        {m.loop ? " (반복)" : ""}
                      </button>
                      {slot && keyButton(slot)}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          <section className="cast-card" aria-label="OBS">
            <button
              type="button"
              className="primary"
              data-action="cast-obs"
              disabled={!url || !running}
              onClick={() => {
                void copy();
                if (!guideDismissed("obs")) setGuide(true);
              }}
            >
              <Copy size={14} /> {copied ? "주소를 복사했어요" : "OBS에 추가"}
            </button>
            {url && running && <input aria-label="OBS 주소" readOnly value={url} onFocus={(e) => e.target.select()} />}
            <p className="tiny">
              브라우저 소스 {size.width} × {size.height}
              {obsConnected && <span className="cast-dot is-on"> OBS 연결됨</span>}
            </p>
            {running && status?.port !== ENGINE_PORT && (
              <p className="tiny cast-warn">포트가 {status?.port}로 바뀌었어요. OBS 주소를 다시 넣어 주세요.</p>
            )}
            <button type="button" className="cast-reset" onClick={() => setGuide(true)}>
              넣는 방법
            </button>
          </section>
        </div>
      </div>

      {guide && (
        <GuideDialog id="obs" title="OBS에 넣기" onClose={() => setGuide(false)}>
          <ol className="cast-steps">
            <li>소스 + → 브라우저</li>
            <li>URL에 복사한 주소 붙여넣기</li>
            <li>
              너비 {size.width}, 높이 {size.height}
            </li>
            <li>배경은 투명해요. 페이지 권한은 그대로 두세요.</li>
            <li>카메라는 flat2rig가 켜요. OBS에는 캐릭터만 나와요.</li>
          </ol>
        </GuideDialog>
      )}
      {setup && (
        <div className="guide-scrim">
          <div className="guide guide-wide" role="dialog" aria-modal="true" aria-label="엔진 설정">
            <EngineModal
              onShowStage={() => setSetup(false)}
              samples={{ show: settings.showSamples, set: (showSamples) => save({ showSamples }) }}
            />
            <div className="guide-foot">
              <span />
              <button
                type="button"
                onClick={() => {
                  setSetup(false);
                  void refreshStatus();
                }}
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
