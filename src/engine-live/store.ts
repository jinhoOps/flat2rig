/**
 * One shared state for the engine screens (setup dialog, live stage, play panel, pet window).
 * `engine_status` runs `node` and `npm`, so it is asked on demand only; a dead engine is noticed
 * with the cheap agent relay instead.
 */
import { useSyncExternalStore } from "react";
import * as host from "../engineHost";
import { base64, closePetWindow, listenTaskProgress } from "../native";
import type { Project } from "../types";
import type { EnginePackIssue } from "../engine-pack";
import { forgetFrameData, saveFrameData } from "./framing";
import {
  CHLOE_ID,
  controlParams,
  explainError,
  isCancelled,
  isEngineGone,
  latestOnly,
  packSources,
  pickCharacter,
  statusClientIds,
  statusExpressions,
  talkClip,
  talkSeconds,
  type EngineError,
  type LiveStep,
  type MotionMode,
  type Pointer,
  type SliderId,
  type SliderValues,
  type Smile,
  clipFrom,
  keyframesAt,
  motionPlace,
  motionSeconds,
} from "./logic";
import { nextOutfit, readWear, swingOf, switchItem, wearProps, writeWear, type PackWear, type WearChoice, type WearChoices, type WearSkill, type WearSwing } from "./wear";
import { armDrawing, armLimit, type ArmParts, type ArmPose } from "../cast/arms";
import { SKILL_TICK_MS, SWING_REST_MS, SWING_TICK_MS, skillClip, skillHeld, skillLength, skillMove, skillPlace, swingDegrees, swingHeld, swingLength, swingValue } from "../cast/swing";
import { steadyInterval } from "../cast/steadyTimer";

export const DIR_KEY = "flat2rig.engineDir";
export const CHARACTER_KEY = "flat2rig.engineCharacter";
/** Bumped after the engine restarts, so the other window reloads its stage. */
export const EPOCH_KEY = "flat2rig.engineEpoch";

const read = (key: string) => {
  try {
    return window.localStorage.getItem(key) || undefined;
  } catch {
    return undefined;
  }
};
const write = (key: string, value: string | undefined) => {
  try {
    if (value === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* per-viewer convenience only */
  }
};

export interface InstallJob {
  job: number;
  step: string;
  done: number;
  total: number;
  cancelling: boolean;
}

export interface LiveState {
  phase: "off" | "working" | "live" | "failed";
  step: LiveStep;
  error: EngineError | null;
  issues: EnginePackIssue[];
  baseUrl: string | null;
  /** Remounts the stage iframe. */
  stageKey: number;
  /** What the current project's pack was built from; null when showing a stored character. */
  builtFrom: unknown[] | null;
  /** The last build overwrote a character that was already there. */
  replaced: boolean;
}

export interface EngineState {
  status: host.EngineStatus | null;
  busy: "status" | "install" | "stop" | "uninstall" | "import" | "remove" | null;
  install: InstallJob | null;
  error: EngineError | null;
  notice: string | null;
  packs: host.EnginePackSummary[];
  character: string | undefined;
  live: LiveState;
  expressions: string[];
  expression: string;
  /** Our own smiling face, held over the movement mode. */
  smile: Smile | null;
  mode: MotionMode;
  sliders: SliderValues;
  /** The test mouth movement is playing. */
  talking: boolean;
  /** The id of the pack's motion that is playing. */
  motion: string | null;
  /** What each character has on, where the user changed it. */
  wear: WearChoices;
  /** The clothes' own move is being played. */
  skill: boolean;
}

const LIVE_OFF: LiveState = {
  phase: "off",
  step: "check",
  error: null,
  issues: [],
  baseUrl: null,
  stageKey: 0,
  builtFrom: null,
  replaced: false,
};

const initial = (): EngineState => ({
  status: null,
  busy: null,
  install: null,
  error: null,
  notice: null,
  packs: [],
  character: read(CHARACTER_KEY),
  live: LIVE_OFF,
  expressions: [],
  expression: "default",
  smile: null,
  mode: "auto",
  sliders: {},
  talking: false,
  motion: null,
  wear: readWear(),
  skill: false,
});

let state = initial();
const listeners = new Set<() => void>();
const set = (patch: Partial<EngineState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const setLive = (patch: Partial<LiveState>) => set({ live: { ...state.live, ...patch } });

export const getEngineState = () => state;
export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const useEngine = () => useSyncExternalStore(subscribe, getEngineState, getEngineState);
/** Tests only. */
export function resetEngineStore() {
  run++;
  clearTimeout(talkTimer);
  clearMotion();
  clearTimeout(wearTimer);
  wearTimer = undefined;
  worn = null;
  restored = {};
  blend = null;
  loadingUntil = 0;
  wearRun++;
  motionArms = false;
  dropFace();
  dropSwing();
  swungAt = 0;
  arms = null;
  stopResend();
  armPoses = REST_POSES;
  outKey = "";
  outHas = {};
  state = initial();
}

export const engineDir = () => read(DIR_KEY);
const bumpEpoch = () => write(EPOCH_KEY, String(Date.now()));

export async function refreshStatus(): Promise<host.EngineStatus | null> {
  try {
    const status = await host.engineStatus(engineDir());
    set({ status });
    if (status.state === "installed" || status.state === "running") await refreshPacks();
    else set({ packs: [] });
    return status;
  } catch (error) {
    set({ error: explainError(error) });
    return null;
  }
}

async function refreshPacks() {
  try {
    set({ packs: await host.engineListPacks(engineDir()) });
  } catch {
    set({ packs: [] });
  }
}

export async function installEngine() {
  if (state.install) return;
  const job = Date.now();
  set({ install: { job, step: "준비 중", done: 0, total: 100, cancelling: false }, error: null, notice: null });
  const unlisten = listenTaskProgress((ev) => {
    if (ev.job === job && state.install)
      set({ install: { ...state.install, step: ev.step, done: ev.done, total: ev.total } });
  });
  try {
    const status = await host.engineInstall({ acceptedLicense: true, jobId: job, installDir: engineDir() });
    set({ status, notice: "설치를 마쳤습니다." });
    await refreshPacks();
  } catch (error) {
    if (isCancelled(error)) set({ notice: "설치를 취소했습니다." });
    else set({ error: explainError(error) });
    set({ install: null });
    await refreshStatus();
  } finally {
    unlisten();
    set({ install: null });
  }
}

export function cancelInstall() {
  if (!state.install) return;
  set({ install: { ...state.install, cancelling: true } });
  void host.engineCancel(state.install.job);
}

/** Points the app at a folder the user installed themselves (`undefined` = the default one). */
export async function chooseEngineDir(dir: string | undefined) {
  if (dir === undefined) {
    write(DIR_KEY, undefined);
    set({ error: null, notice: null, status: null });
    await refreshStatus();
    return;
  }
  set({ busy: "status", error: null, notice: null });
  try {
    const status = await host.engineStatus(dir);
    if (status.state === "not_installed") {
      set({ error: { summary: "이 폴더에는 LangCore 엔진이 없습니다.", detail: dir } });
    } else {
      write(DIR_KEY, status.installDir);
      set({ status, notice: "이 폴더의 엔진을 사용합니다." });
      await refreshPacks();
    }
  } catch (error) {
    set({ error: explainError(error) });
  } finally {
    set({ busy: null });
  }
}

export async function stopEngine() {
  set({ busy: "stop", error: null });
  run++;
  clearMotion();
  setLive({ ...LIVE_OFF });
  try {
    // The pet shows the engine's page, so it would be left as a dead window.
    await closePetWindow();
    set({ status: await host.engineStop() });
    bumpEpoch();
  } catch (error) {
    set({ error: explainError(error) });
  } finally {
    set({ busy: null });
  }
}

export async function uninstallEngine() {
  const dir = state.status?.installDir;
  set({ busy: "uninstall", error: null, notice: null });
  run++;
  setLive({ ...LIVE_OFF });
  try {
    const status = await host.engineUninstall(dir);
    write(DIR_KEY, undefined);
    write(CHARACTER_KEY, undefined);
    set({ status, packs: [], character: undefined, notice: "엔진을 삭제했습니다." });
    bumpEpoch();
  } catch (error) {
    set({ error: explainError(error) });
    await refreshStatus();
  } finally {
    set({ busy: null });
  }
}

/** Resolves to the imported ids, or null when nothing was imported. */
export function importPackFolder(folder: string): Promise<string[] | null> {
  return importing(() => host.engineImportPacks(folder, engineDir()));
}

/** A pack found among files the page already holds (a folder opened as part sheets). */
export interface PackFiles {
  id: string;
  files: { path: string; file: Blob }[];
}

export function importPackFiles(packs: PackFiles[]): Promise<string[] | null> {
  return importing(async () => {
    for (const pack of packs) {
      const files = await Promise.all(
        pack.files.map(async ({ path, file }) => ({ path, base64: base64(new Uint8Array(await file.arrayBuffer())) })),
      );
      await host.engineInstallPack(pack.id, files, engineDir());
    }
    return packs.map((p) => p.id);
  });
}

async function importing(install: () => Promise<string[]>): Promise<string[] | null> {
  set({ busy: "import", error: null, notice: null });
  try {
    const ids = await install();
    // The imported art replaces a character of the same name, and with it what framing knew.
    ids.forEach(forgetFrameData);
    await refreshStatus();
    set({ notice: `캐릭터를 가져왔습니다: ${ids.join(", ")}` });
    bumpEpoch();
    if (state.live.phase !== "off") await showCharacter(ids[0]);
    else selectCharacter(ids[0]);
    return ids;
  } catch (error) {
    set({ error: explainError(error) });
    return null;
  } finally {
    set({ busy: null });
  }
}

/**
 * Deletes one of our packs from the engine folder; the PSD and the project are untouched. When it
 * was the chosen character, the first one left takes its place.
 */
export async function removeCharacter(id: string) {
  set({ busy: "remove", error: null, notice: null });
  try {
    const chosen = state.character === id;
    await host.engineRemovePack(id, engineDir());
    forgetFrameData(id);
    await refreshStatus();
    // The engine was restarted, so the other window reloads its stage.
    bumpEpoch();
    if (!chosen) return;
    const next = pickCharacter(state.packs.filter((p) => p.id !== id), undefined);
    if (!next) {
      write(CHARACTER_KEY, undefined);
      set({ character: undefined });
      if (state.live.phase !== "off") closeStage();
    } else if (state.live.phase !== "off") await showCharacter(next);
    else await castCharacter(next);
  } catch (error) {
    set({ error: explainError(error) });
  } finally {
    set({ busy: null });
  }
}

/** 「클로이 다시 넣기」: she is added again and becomes the chosen character. */
export async function restoreChloe() {
  set({ busy: "import", error: null, notice: null });
  try {
    await host.engineRestoreChloe(engineDir());
    forgetFrameData(CHLOE_ID);
    await refreshStatus();
    bumpEpoch();
    if (state.live.phase !== "off") await showCharacter(CHLOE_ID);
    else await castCharacter(CHLOE_ID);
  } catch (error) {
    set({ error: explainError(error) });
  } finally {
    set({ busy: null });
  }
}

/**
 * What the engine is told to show. A saved id whose pack is gone becomes Chloe (not the engine's own
 * default); with the list not read yet, the saved id is passed on as it is.
 */
export function shownCharacter(): string | undefined {
  return state.packs.length ? pickCharacter(state.packs, state.character) : state.character;
}

/**
 * Sets the character the engine gives a page as it opens. Its own default there is one of its
 * samples, and it wins over `char` in the address, so this goes out before a page can load.
 */
export async function presetCharacter(id: string | undefined = shownCharacter()) {
  if (!id) return;
  try {
    await host.engineBridge("iphone-control", { characterId: id });
  } catch {
    /* an engine without the bridge still gets the character from the agent call */
  }
}

export function selectCharacter(id: string) {
  write(CHARACTER_KEY, id);
  set({ character: id });
}

// ---- Live stage ----

/** Invalidates an older pipeline when a newer one starts or the stage closes. */
let run = 0;
/** Clients that were connected before the current stage iframe was mounted. */
let oldClients: string[] = [];
let connecting = 0;

export function closeStage() {
  run++;
  endTalk();
  dropFace();
  set({ smile: null, live: { ...LIVE_OFF, stageKey: state.live.stageKey }, sliders: {}, mode: "auto" });
}

async function connectedClients(): Promise<string[]> {
  try {
    return statusClientIds(await host.engineAgentStatus());
  } catch {
    return [];
  }
}

async function openStage(mine: number) {
  const status = await host.engineStart(engineDir());
  if (mine !== run) return;
  set({ status });
  // The list first: a saved character that is gone must not reach the engine.
  await refreshPacks();
  await presetCharacter();
  oldClients = await connectedClients();
  bumpEpoch();
  setLive({ step: "stage", baseUrl: status.baseUrl, stageKey: state.live.stageKey + 1 });
}

/**
 * Called once the stage iframe is mounted: waits for the engine page to connect, then selects the
 * character. The first load pre-bundles dependencies and can take well over 30 s.
 */
export async function connectStage(options: { timeoutMs?: number; pollMs?: number } = {}) {
  const mine = run;
  // A remounted stage starts a new wait; the older one steps aside.
  const attempt = ++connecting;
  const { timeoutMs = 180_000, pollMs = 1000 } = options;
  const deadline = Date.now() + timeoutMs;
  // The engine's server stalls while it bundles on the first load, so requests can time out:
  // only a stopped engine or the deadline ends the wait.
  let failure: unknown = "화면을 엔진에 연결하지 못했습니다. 다시 시도해 주세요.";
  while (mine === run && attempt === connecting) {
    try {
      const reply = await host.engineAgentStatus();
      if (statusClientIds(reply).some((id) => !oldClients.includes(id))) {
        const shown = shownCharacter();
        if (shown) await host.engineAgentState({ characterId: shown });
        await host.engineAgentState({ expression: "default", params: null });
        dropFace();
        await sendWear();
        // The character's expression list arrives a moment after the switch.
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        const after = await host.engineAgentStatus();
        if (mine !== run || attempt !== connecting) return;
        set({ expressions: statusExpressions(after), expression: "default", smile: null, sliders: {}, mode: "auto" });
        setLive({ phase: "live", error: null });
        return;
      }
    } catch (error) {
      if (mine !== run || attempt !== connecting) return;
      if (isEngineGone(error)) return fail(error);
      failure = error;
    }
    if (Date.now() > deadline) return fail(failure);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

function fail(error: unknown) {
  setLive({ phase: "failed", error: explainError(error) });
}

let missed = 0;

/** Notices an engine that was stopped from outside. A single slow answer is not one. */
export async function checkAlive() {
  if (state.live.phase !== "live") return;
  const mine = run;
  try {
    await host.engineAgentStatus();
    missed = 0;
  } catch (error) {
    if (mine !== run || (!isEngineGone(error) && ++missed < 3)) return;
    missed = 0;
    setLive({
      phase: "failed",
      baseUrl: null,
      error: { summary: "엔진이 꺼졌습니다.", detail: explainError(error).summary },
    });
    void refreshStatus();
  }
}

export type GoLiveResult = "live" | "setup" | "failed" | "stale";

async function ensureReady(mine: number): Promise<GoLiveResult | null> {
  const status = await host.engineStatus(engineDir());
  if (mine !== run) return "stale";
  set({ status });
  const ready = status.state === "running" || (status.state === "installed" && status.node.supported);
  if (!ready) {
    closeStage();
    return "setup";
  }
  return null;
}

/** Build a pack from the project, install it, start the engine and open the stage. */
export async function goLive(project: Project): Promise<GoLiveResult> {
  const mine = ++run;
  const sources = packSources(project);
  set({ error: null, notice: null });
  setLive({ phase: "working", step: "check", error: null, issues: [], builtFrom: null, replaced: false });
  try {
    const stopped = await ensureReady(mine);
    if (stopped) return stopped;
    setLive({ step: "build" });
    const { buildEnginePack } = await import("../engine-pack");
    const pack = await buildEnginePack(project);
    if (mine !== run) return "stale";
    setLive({ issues: pack.issues });
    if (!pack.files.length) {
      setLive({
        phase: "failed",
        baseUrl: null,
        error: { summary: "아직 캐릭터를 만들 수 없습니다. 아래 항목을 먼저 고쳐 주세요.", detail: "" },
      });
      return "failed";
    }
    setLive({ step: "write", baseUrl: null });
    const before = await host.engineListPacks(engineDir()).catch(() => []);
    await host.engineInstallPack(
      pack.packId,
      pack.files.map((f) => ({ path: f.path, base64: base64(f.bytes) })),
      engineDir(),
    );
    if (mine !== run) return "stale";
    const rig = pack.files.find((f) => f.path.endsWith("/rig.json"));
    if (rig) saveFrameData(pack.packId, new TextDecoder().decode(rig.bytes));
    selectCharacter(pack.packId);
    setLive({ step: "start", builtFrom: sources, replaced: before.some((p) => p.id === pack.packId) });
    await openStage(mine);
    return mine === run ? "live" : "stale";
  } catch (error) {
    if (mine !== run) return "stale";
    fail(error);
    return "failed";
  }
}

/** Shows a character that is already in the engine folder. */
export async function showCharacter(id: string): Promise<GoLiveResult> {
  const before = state.character;
  selectCharacter(id);
  if (state.live.phase === "live") {
    try {
      clearMotion();
      await closeArms();
      await undress(before);
      const dressing = sendWear();
      await presetCharacter(id);
      await host.engineAgentState({ characterId: id });
      await host.engineAgentState({ expression: "default", params: null });
      await dressing;
      dropFace();
      set({ expression: "default", smile: null, sliders: {} });
      setLive({ builtFrom: null, issues: [], replaced: false });
      return "live";
    } catch (error) {
      fail(error);
      return "failed";
    }
  }
  const mine = ++run;
  setLive({ phase: "working", step: "check", error: null, issues: [], builtFrom: null, replaced: false });
  try {
    const stopped = await ensureReady(mine);
    if (stopped) return stopped;
    setLive({ step: "start" });
    await openStage(mine);
    return mine === run ? "live" : "stale";
  } catch (error) {
    if (mine !== run) return "stale";
    fail(error);
    return "failed";
  }
}

// ---- Broadcast ----

/** The broadcast screen's character change: there is no stage in this window to drive. */
export async function castCharacter(id: string) {
  const before = state.character;
  selectCharacter(id);
  dropFace();
  set({ smile: null, expression: "default", sliders: {}, mode: "auto" });
  clearMotion();
  if (state.status?.state !== "running") return;
  await closeArms();
  await undress(before);
  // Already while she loads: she can be on screen before the next request is answered.
  const dressing = sendWear();
  await presetCharacter(id);
  await host.engineAgentState({ characterId: id });
  await host.engineAgentState({ expression: "default", params: null });
  await dressing;
}

/** Sends the character and face to a page that has just connected. */
export async function syncCast() {
  const shown = shownCharacter();
  await presetCharacter(shown);
  if (shown) await host.engineAgentState({ characterId: shown });
  const params = current();
  lastSent = JSON.stringify(params);
  await host.engineAgentState({ expression: state.expression, params });
  await sendWear();
}

// ---- Controls ----

/** Everything held has to be let go of once before the next values: only then does the engine ease back from it. */
let letGo = false;
const sendParams = latestOnly(async (params: Record<string, number> | null) => {
  if (letGo && params) await host.engineAgentState({ params: null });
  letGo = false;
  return host.engineAgentState({ params, ...skillTag() });
});
let lastSent = "null";

function hold(params: Record<string, number> | null) {
  const next = JSON.stringify(params);
  if (next === lastSent) return;
  lastSent = next;
  sendParams(params);
}

/** How long the eyes are held open after a smile, before the engine blinks them again. */
export const BACK_MS = 500;
let backTimer: ReturnType<typeof setTimeout> | undefined;
let opening = false;
let laughed = false;
let pointerAt: Pointer = null;

/** Forgets a held face without a request; what follows sends its own parameters. */
function dropFace() {
  clearTimeout(backTimer);
  opening = false;
  laughed = false;
  pointerAt = null;
  lastSent = "null";
}

/** Everything held at this moment: the movement mode's values with our face over them. */
function current() {
  const id = state.smile ?? (opening ? "back" : null);
  const blush = !!state.packs.find((p) => p.id === state.character)?.blush;
  const params = controlParams(state.mode, state.sliders, pointerAt, id && { id, blush, laughed });
  // A motion held frame by frame (see streamMotion) is under our face and the streamer's arms.
  const base = streamFrame ? { ...streamFrame, ...params } : params;
  // A skill moves the body over what is held; the arm it does not draw moves with it.
  return arms || skill ? { ...base, ...arms, ...skill?.body } : base;
}

/** A change of one step (0.14° on screen) is the pose model trembling, not an arm moving. */
const ARM_STEP = 0.015;
/** Rest and both limits are reached exactly. */
const trembling = (to: number, from: number) => {
  const max = armLimit(state.packs.find((p) => p.id === state.character)?.armMax);
  return to === from || (Math.abs(to - from) < ARM_STEP && to !== 0 && Math.abs(to) !== max);
};

/** The streamer's arms, over whatever else is held; null lets them go. */
let arms: Record<string, number> | null = null;

// ---- Arm drawings ----

/*
 * A character with more drawings of its arms (rest, open) has one of them switched on per arm. The
 * engine loses the switch when a page loads its character late (an OBS source) or the character
 * changes, so it is repeated while arms are followed. It keeps the switch across characters, so the
 * clasped arms are put back before another one is shown.
 */
export const PROPS_MS = 1500;
type Poses = [ArmPose, ArmPose];
const REST_POSES: Poses = ["rest", "rest"];
/** What each arm is doing now (see arms.ts). */
let armPoses: Poses = REST_POSES;
/** The drawings the engine was last told about, to see what it needs to be told. */
let outKey = "";
/** The parts of the character that message was for. */
let outHas: ArmParts = {};
let resend: ReturnType<typeof setInterval> | undefined;
/** One request after the other, so that an older switch never lands after a newer one. */
let propsSent: Promise<unknown> = Promise.resolve();

const partsOf = (): ArmParts => {
  const pack = state.packs.find((p) => p.id === state.character);
  return { rest: !!pack?.restArms, open: !!pack?.openArms, sleeves: !!pack?.sleeveParts };
};
const hasPoseParts = (has = partsOf()) => !!(has.rest || has.open);

/** Exactly one part of each arm is on: [arm_L, arm_R] by the drawing each pose gets, only for parts the pack has. */
function armProps(poses: Poses, has: ArmParts): Record<string, boolean> {
  const props: Record<string, boolean> = {};
  (["L", "R"] as const).forEach((side, i) => {
    const drawn = armDrawing(poses[i], has);
    props[`arm_${side}`] = drawn === "clasped";
    if (has.open) props[`arm_${side}_open`] = drawn === "open";
    if (has.rest) props[`arm_${side}_rest`] = drawn === "rest";
    // The sleeve of the hoodie at that side is lowered with the arm; a raised arm leaves it out.
    if (has.sleeves) props[`jacket_torso_sleeve_${side}`] = drawn !== "open";
  });
  return props;
}

function sendArmProps(poses: Poses = armPoses, has = partsOf()) {
  const props = armProps(poses, has);
  outKey = JSON.stringify(props);
  outHas = has;
  return sendProps(dressed(props));
}

function sendProps(props: Record<string, boolean>) {
  propsSent = propsSent
    .then(() => host.engineAgentState({ props, ...skillTag() }))
    // A stopped engine is noticed elsewhere, and the next repeat makes up for a lost one.
    .catch(() => {});
  return propsSent;
}

/** Puts the clasped arms back if other ones may be showing. */
const closeArms = () => {
  const clasped = JSON.stringify(armProps(["clasped", "clasped"], outHas));
  return outKey && outKey !== clasped ? sendArmProps(["clasped", "clasped"], outHas) : undefined;
};

// ---- Clothes and accessories ----

/*
 * The pack's own list of what can be switched (`flat2rig.wear`, see wear.ts), sent the same way as the arm
 * drawings and together with them: clothes with sleeves have arms of their own, so every message that
 * switches an arm carries the clothes' version of it. Repeated like them, for a page that loads late.
 */
let wearTimer: ReturnType<typeof setTimeout> | undefined;
/** The clothes the engine was last told about, to take them off before another character is shown. */
let worn: { wear: PackWear; has: ArmParts } | null = null;

/**
 * Parts an earlier character had switched, as its own pack has them. The engine keeps a hidden part hidden for the
 * next character, and after the camera window has closed it even puts that back when a character loads (a
 * face stayed away): so they go out with everything sent for the characters after it. One that the shown character
 * has too goes out as her own rig has it: hair that one pack hides under a wig is another's only hair.
 */
let restored: Record<string, boolean> = {};
/**
 * The engine fades from one character into the next, and a part switched off for the new one is gone from the
 * old one at once: an arm or the hair vanished for a moment. For this long, parts both have stay on under the
 * new one's clothes (which are drawn over them); what the old one has on is left alone.
 */
export const BLEND_MS = 1500;
let blend: { until: number; parts: Set<string> } | null = null;
const partIds = (id: string | undefined) => {
  const parts = state.packs.find((p) => p.id === id)?.parts;
  return parts?.length ? new Set(parts) : null;
};
/** Sent this often for a while after a change, so that a page still loading shows her whole at once. */
export const WEAR_SOON_MS = 300;
const WEAR_SOON_TIMES = 10;
/**
 * A character that has just loaded shows everything the pack has on, whatever was sent before. When that is
 * cannot be known, so after a change her clothes go out this often, one request at a time, for a moment.
 */
const WEAR_LOAD_MS = 25;
const WEAR_LOADING_MS = 1200;
let loadingUntil = 0;

const shownWear = () => state.packs.find((p) => p.id === state.character)?.wear;
/** Arm switches with the clothes over them. */
const dressed = (props: Record<string, boolean>, held = swing?.held ?? skill?.held) => {
  const wear = shownWear();
  const own = partIds(state.character);
  const hidden = state.packs.find((p) => p.id === state.character)?.hidden;
  const earlier = own
    ? Object.fromEntries(Object.keys(restored).filter((id) => own.has(id)).map((id) => [id, !hidden?.includes(id)]))
    : restored;
  const worn = wear ? wearProps(wear, state.wear[state.character ?? ""] ?? {}, props, held) : props;
  if (wear && blend && Date.now() < blend.until)
    for (const { swap } of [...wear.outfits, ...wear.items.map((i) => ({ swap: i.swapOff }))])
      for (const part of Object.keys(swap ?? {})) if (blend.parts.has(part) && props[part] !== false) worn[part] = true;
  return { ...earlier, ...worn };
};

/** The arm drawings showing now: the followed ones, else the clasped ones the engine starts with. */
const armsNow = (): Poses => (resend ? armPoses : ["clasped", "clasped"]);

/** Sends what the shown character has on, now and again for as long as she is live. */
let wearRun = 0;
async function sendWear() {
  clearTimeout(wearTimer);
  wearTimer = undefined;
  if (state.status?.state !== "running") return;
  const wear = shownWear();
  if (wear) worn = { wear, has: partsOf() };
  else if (!Object.keys(restored).length) return;
  let soon = WEAR_SOON_TIMES;
  const mine = ++wearRun;
  const wait = () => (Date.now() < loadingUntil ? WEAR_LOAD_MS : soon ? WEAR_SOON_MS : PROPS_MS);
  const again = async () => {
    wearTimer = undefined;
    if (state.status?.state !== "running") {
      restored = {};
      return;
    }
    const loading = Date.now() < loadingUntil;
    if (!motionArms && (soon || !(resend && hasPoseParts()))) await sendProps(dressed(armProps(armsNow(), partsOf())));
    if (mine !== wearRun) return;
    if (soon && !loading) soon--;
    wearTimer = setTimeout(again, wait());
  };
  wearTimer = setTimeout(again, wait());
  // The clips of a motion that switches arms carry the clothes themselves, so they are sent anew.
  if (motionArms) resumeMotion(null);
  else await sendProps(dressed(armProps(armsNow(), partsOf())));
}

/**
 * The engine keeps hidden parts hidden for the next character, so the pack's own state is put back: before she is
 * shown only for the parts she has as well, or the old one would be seen putting everything back on.
 */
async function undress(before: string | undefined) {
  wearRun++;
  if (before !== state.character) loadingUntil = Date.now() + WEAR_LOADING_MS;
  clearTimeout(wearTimer);
  wearTimer = undefined;
  const next = partIds(state.character);
  const last = partIds(before);
  blend = next && last && before !== state.character ? { until: Date.now() + BLEND_MS, parts: new Set([...next].filter((id) => last.has(id))) } : null;
  cutSwing();
  endSkill(false);
  if (!worn) return;
  const props = wearProps(worn.wear, {}, armProps(["clasped", "clasped"], worn.has));
  for (const item of worn.wear.items) for (const part of item.parts) props[part] = true;
  worn = null;
  restored = { ...restored, ...props };
  const now = next ? Object.fromEntries(Object.entries(props).filter(([id, on]) => on && next.has(id))) : props;
  if (Object.keys(now).length) await sendProps(now);
}

function setWear(change: (wear: PackWear, choice: WearChoice) => WearChoice) {
  const wear = shownWear();
  const id = state.character;
  if (!wear || !id) return;
  const next = { ...state.wear, [id]: change(wear, state.wear[id] ?? {}) };
  writeWear(next);
  set({ wear: next });
  // Taken off in the middle of a swing: there is nothing left to swing.
  if (!shownSwing()) cutSwing();
  if (!shownSkill()) endSkill(false);
  void sendWear();
}

/** Puts an accessory on, or takes it off. */
export function toggleItem(id: string) {
  setWear((wear, choice) => switchItem(wear, choice, id));
}

/** Changes the clothes; without an id, to the next ones on the list. */
export function chooseOutfit(id?: string) {
  setWear((wear, choice) => (wear.outfits.length ? { ...choice, outfit: id ?? nextOutfit(wear, choice).id } : choice));
}

// ---- Swinging ----

/*
 * Clothes with something to swing (WearSwing) do not follow the streamer's arms: when one is seen whole it is swung
 * once and carried again, and after a rest once more. A swing always goes to its end, whatever becomes of the arm.
 * The values go out like followed arms, over the face and any motion, so everything else keeps moving.
 */
const NO_ARMS = { ParamArmL: 0, ParamArmR: 0 };
let swing: { start: number; spec: WearSwing; held: string[]; then: (() => void) | null; timer: ReturnType<typeof setInterval> } | null = null;
/** When the last one ended. */
let swungAt = 0;

const shownCarried = () => swingOf(shownWear(), state.wear[state.character ?? ""] ?? {});
const shownSwing = () => {
  const spec = shownCarried();
  return spec?.skill ? undefined : spec;
};

function dropSwing() {
  clearInterval(swing?.timer);
  swing = null;
}

/** Ends the swing where it is; a camera that went off meanwhile lets go of the arms now. */
function cutSwing() {
  if (!swing) return;
  const { then } = swing;
  dropSwing();
  swungAt = Date.now();
  arms = { ...NO_ARMS };
  hold(current());
  then?.();
}

function swingTick() {
  if (!swing) return;
  const at = Date.now() - swing.start;
  const held = swingHeld(at, swing.spec.held);
  const over = at >= swingLength(swing.spec.turn);
  if (String(held) !== String(swing.held) || over) {
    swing.held = over ? [] : held;
    void sendProps(dressed(armProps(armsNow(), partsOf())));
  }
  if (over) return cutSwing();
  arms = { ParamArmL: 0, ParamArmR: swingValue(swingDegrees(at, swing.spec.turn)) };
  hold(current());
}

function startSwing(spec: WearSwing, then: (() => void) | null = null) {
  if (swing) return;
  swing = { start: Date.now(), spec, held: [], then, timer: setInterval(swingTick, SWING_TICK_MS) };
  swingTick();
}

function stopResend() {
  clearInterval(resend);
  resend = undefined;
  clearTimeout(closeAgain);
}

/*
 * When the camera window closes, the engine's other pages stop mirroring it and put back the arm drawings
 * they last mirrored, over the clasped ones just sent. They are sent once more after a moment, unless arms
 * are followed again or a motion has switched them meanwhile.
 */
let closeAgain: ReturnType<typeof setTimeout> | undefined;

// ---- A skill ----

/*
 * A move started by a key (WearSkill). Both arms stay as they are drawn while it is played, the one that moves
 * eased to where its drawing is not turned; what the camera says meanwhile is kept and taken up at the end.
 */
interface Skill {
  start: number;
  spec: WearSwing & { skill: WearSkill };
  held: string[];
  /** How the moving arm is drawn before it, and once known after it. */
  from: ArmPose;
  to: ArmPose | null;
  /** What the arms would do now; null while they are not followed. */
  arms: { values: { ParamArmL: number; ParamArmR: number }; poses: Poses } | null;
  /** The rest of the body at this moment (WearSkill.move). */
  body: Record<string, number>;
  /** The engine plays it as a performance, so that the eyes do not blink (see skillClip). */
  clip: boolean;
  stop: () => void;
}
let skill: Skill | null = null;
/** The page with the scene has to be told that it is over (see `stage/stage.js`). */
let skillOver = false;

/** Names a message after the place in the move, by which the page keeps time; `c`: a camera is followed (see `stage/stage.js`). */
function skillTag(): { requestId?: string } {
  if (skill) {
    const ms = Date.now() - skill.start;
    return { requestId: `f2r-skill:${Math.round(skillPlace(ms, skill.spec.skill))}:${ms}${skill.arms || faceFollowed ? ":c" : ""}` };
  }
  if (!skillOver) return {};
  skillOver = false;
  return { requestId: "f2r-skill:end" };
}

const shownSkill = () => {
  const spec = shownCarried();
  return spec?.skill ? (spec as Skill["spec"]) : undefined;
};
let faceFollowed = false;
/** The camera shows a face: its own turning and blinking go on during a skill. */
export const setFaceFollowed = (on: boolean) => {
  faceFollowed = on;
  if (on) dropClip();
};

/** Ends the performance of a skill; what is held for it goes on from there. */
function dropClip() {
  if (!skill?.clip) return;
  skill.clip = false;
  void host.engineAgentInterrupt({ target: "all" }).catch(() => {});
}

/** Performs the skill where the eyes are nobody's: no face followed, no smile held, no motion or voice playing. */
function performSkill(base: Record<string, number> | null) {
  if (!skill || faceFollowed || state.smile || opening || state.motion || state.talking) return;
  const keyframes = skillClip(skill.spec.skill, base ?? {});
  if (!keyframes) return;
  skill.clip = true;
  // Without it the move is still there, held step by step.
  void host.engineAgentPerform({ mode: "interrupt", target: "all", keyframes }).catch(() => {});
}

const drawnRight = (poses: Poses) => armDrawing(poses[1], partsOf());

function skillTick() {
  if (!skill) return;
  const { spec, start } = skill;
  const ms = Date.now() - start;
  if (ms >= skillLength(spec.skill)) return endSkill();
  const at = skillPlace(ms, spec.skill);
  // Decided once, a little before it matters, so that an arm moving at the end does not change the way back.
  if (at >= spec.skill.cuts[1]) skill.to ??= skill.arms ? drawnRight(skill.arms.poses) : "clasped";
  skill.body = skillMove(ms, spec.skill, faceFollowed);
  hold(current());
  const held = skillHeld(at, spec.held, spec.skill, skill.from, skill.to ?? "clasped");
  if (String(held) === String(skill.held)) return;
  skill.held = held;
  void sendProps(dressed(armProps(armsNow(), partsOf())));
}

/** Gives the arms back, at its end or in the middle of it; `send`: with their drawings, when nobody else does. */
function endSkill(send = true) {
  if (!skill) return;
  // Broken off: its performance would go on without it.
  if (Date.now() - skill.start < skillLength(skill.spec.skill)) dropClip();
  const { stop, arms: now, body } = skill;
  stop();
  skill = null;
  skillOver = true;
  set({ skill: false });
  // Not turned, as the last picture was: from here the engine eases on.
  arms = { ...NO_ARMS, ParamArmL: body.ParamArmL ?? arms?.ParamArmL ?? 0 };
  // From here into what the engine follows itself.
  letGo = Object.keys(body).length > 0;
  if (!now) armPoses = ["clasped", "clasped"];
  else armPoses = now.poses;
  outKey = JSON.stringify(armProps(armPoses, partsOf()));
  outHas = partsOf();
  if (send) void sendProps(dressed(armProps(armPoses, partsOf())));
  if (now) setArms(now.values, now.poses);
  else setArms(null);
}

/** Plays the clothes' own move, from the button or its key; nothing while it is played already or cannot be. */
export function playSkill() {
  const spec = shownSkill();
  if (!spec || skill || state.status?.state !== "running") return;
  const poses = armsNow();
  skill = {
    start: Date.now(),
    spec,
    held: [],
    from: drawnRight(poses),
    to: null,
    body: {},
    clip: false,
    arms: resend && arms ? { values: { ParamArmL: arms.ParamArmL, ParamArmR: arms.ParamArmR }, poses } : null,
    stop: steadyInterval(skillTick, SKILL_TICK_MS),
  };
  set({ skill: true });
  arms = { ParamArmL: arms?.ParamArmL ?? 0, ParamArmR: 0 };
  if (state.motion && !streamTimer) return streamMotion();
  performSkill(current());
  hold(current());
}

/** `held`: an arm is seen from elbow to wrist (see cast/swing.ts). */
export function setArms(values: { ParamArmL: number; ParamArmR: number } | null, poses: Poses = REST_POSES, held = false) {
  if (skill) {
    skill.arms = values && { values, poses };
    return;
  }
  if (!values && swing) {
    swing.then = () => setArms(null);
    return;
  }
  const swung = values && shownSwing();
  if (swung) {
    values = { ...NO_ARMS };
    poses = ["clasped", "clasped"];
  }
  if (!values) {
    const followed = !!resend;
    stopResend();
    armPoses = REST_POSES;
    const closing = closeArms();
    if (followed && hasPoseParts(outHas))
      closeAgain = setTimeout(() => {
        if (!resend && !motionArms) void sendArmProps(["clasped", "clasped"], outHas);
      }, PROPS_MS);
    // The motion goes on as a performance again, from where it is, the arms easing back from where they were.
    if (streamTimer) {
      const from = arms;
      stopStream();
      void Promise.resolve(closing).then(() => resumeMotion(from));
    }
  } else {
    resend ??= setInterval(() => {
      if (hasPoseParts()) void sendArmProps();
    }, PROPS_MS);
    armPoses = poses;
    // Until something is sent, the engine shows the clasped arms.
    const known = outKey || JSON.stringify(armProps(["clasped", "clasped"], partsOf()));
    if (hasPoseParts() && JSON.stringify(armProps(poses, partsOf())) !== known) void sendArmProps();
    if (state.motion && !streamTimer) {
      arms = { ...values };
      return streamMotion();
    }
  }
  if (swung) {
    if (swing) swing.then = null;
    else if (held && Date.now() - swungAt >= SWING_REST_MS) startSwing(swung);
    if (swing) return;
  }
  if (!values && !arms) return;
  if (values && arms && trembling(values.ParamArmL, arms.ParamArmL) && trembling(values.ParamArmR, arms.ParamArmR)) return;
  arms = values && { ...values };
  hold(current());
}

export function setMode(mode: MotionMode) {
  pointerAt = null;
  set({ mode, sliders: {} });
  lastSent = "";
  hold(current());
}

export function setSlider(id: SliderId, value: number) {
  set({ sliders: { ...state.sliders, [id]: value }, mode: "manual" });
  hold(current());
}

export function pointerMoved(pointer: Pointer) {
  if (state.mode !== "mouse" || state.live.phase !== "live") return;
  pointerAt = pointer;
  hold(current());
}

function smileOff() {
  if (!state.smile) return;
  set({ smile: null });
  opening = true;
  hold(current());
  clearTimeout(backTimer);
  backTimer = setTimeout(() => {
    opening = false;
    laughed = false;
    hold(current());
  }, BACK_MS);
}

/** Puts one of our smiles on, or takes it off when it is already on. */
export async function toggleSmile(smile: Smile) {
  if (state.smile === smile) return smileOff();
  clearTimeout(backTimer);
  opening = false;
  laughed ||= smile === "laugh";
  const engines = state.expression !== "default";
  set({ smile, expression: "default" });
  const params = current();
  if (!engines) return hold(params);
  // In one request, so that the engine's expression does not show under ours.
  lastSent = JSON.stringify(params);
  try {
    await host.engineAgentState({ expression: "default", params });
  } catch (error) {
    fail(error);
  }
}

export async function setExpression(expression: string) {
  smileOff();
  set({ expression });
  const params = current();
  lastSent = JSON.stringify(params);
  try {
    await host.engineAgentState({ expression, params });
  } catch (error) {
    fail(error);
  }
}

let talkTimer: ReturnType<typeof setTimeout> | undefined;

function endTalk() {
  clearTimeout(talkTimer);
  if (state.talking) set({ talking: false });
}

/** Plays the test mouth movement, or stops the one that is playing. */
export async function talk() {
  const stop = state.talking;
  endTalk();
  const moving = !!state.motion;
  clearMotion();
  try {
    // The talk clip replaces the motion; arms it left open go back, unless the streamer's arms are followed.
    if (moving && !arms) await closeArms();
    if (stop) {
      await host.engineAgentInterrupt({ target: "all" });
      return;
    }
    set({ talking: true });
    talkTimer = setTimeout(endTalk, talkSeconds() * 1000 + 300);
    await host.engineAgentPerform(talkClip());
  } catch (error) {
    endTalk();
    fail(error);
  }
}

// ---- Motions ----

/*
 * A pack's own movements (`flat2rig.motions`), played by the engine as performances: no camera and no
 * held parameters needed. A looping one has its next round queued shortly before the last one ends.
 *
 * The engine holds no parameter while it performs, so the streamer's arms could not move during one.
 * While arms are followed the motion is held frame by frame instead, the arms over it; when they no
 * longer are, it is performed again from where it is.
 */
/** How early the next round of a looping motion is queued, so that the engine never runs out. */
export const MOTION_LEAD_MS = 400;
let motionTimer: ReturnType<typeof setTimeout> | undefined;
/** Bumped whenever a motion stops, so that a round still being sent stops too. */
let motionRun = 0;
/** The playing motion switches arm drawings. */
let motionArms = false;
/** When round 0 of the playing motion began (ms, as Date.now); the rounds follow one another. */
let motionStart = 0;
/** How often a motion held frame by frame is sent. */
export const STREAM_MS = 40;
/** Left out of a held motion: the arms are the streamer's, and so are the eyes of a face being followed. */
const NOT_STREAMED = ["ParamArmL", "ParamArmR", "ParamEyeLOpen", "ParamEyeROpen"];
/** How long the arms take to go back to rest when a performance takes over from a held motion. */
export const ARMS_BACK_SEC = 0.35;
let streamTimer: ReturnType<typeof setInterval> | undefined;
let streamFrame: Record<string, number> | null = null;

const shownMotion = (id: string) =>
  state.packs.find((p) => p.id === state.character)?.motions?.find((m) => m.id === id);

function stopStream() {
  clearInterval(streamTimer);
  streamTimer = undefined;
  streamFrame = null;
}

/** Forgets the playing motion without a request. */
function clearMotion() {
  clearTimeout(motionTimer);
  motionTimer = undefined;
  motionRun++;
  // Which arm drawing it left on is not known, so closeArms puts the clasped ones back.
  if (motionArms) outKey = "motion";
  motionArms = false;
  missedSince = 0;
  const held = !!streamTimer;
  stopStream();
  if (state.motion) set({ motion: null });
  if (held) hold(current());
}

/**
 * The clips of one round as `/api/agent/perform` bodies, from `from` seconds into it; the first one
 * interrupts or queues. `armsFrom`: where the arms are, eased back to rest at the start.
 */
function motionBodies(motion: host.PackMotion, first: "interrupt" | "queue", from = 0, armsFrom: Record<string, number> | null = null) {
  const has = partsOf();
  const switching = hasPoseParts(has) && motion.clips.some((c) => c.arms);
  let offset = 0;
  const bodies = [];
  for (const clip of motion.clips) {
    const length = clip.keyframes.at(-1)?.t ?? 0;
    const into = from - offset;
    offset += length;
    if (into >= length) continue;
    let keyframes = clipFrom(clip.keyframes, into);
    if (armsFrom && !bodies.length) {
      const own = new Set(keyframes.flatMap((k) => Object.keys(k.params)));
      const free = Object.keys(armsFrom).filter((id) => !own.has(id));
      const at = (v: (id: string) => number) => Object.fromEntries(free.map((id) => [id, v(id)]));
      if (free.length && length - Math.max(0, into) > ARMS_BACK_SEC)
        keyframes = [
          { ...keyframes[0], params: { ...keyframes[0].params, ...at((id) => armsFrom[id]) } },
          { t: ARMS_BACK_SEC, params: at(() => 0) },
          ...keyframes.slice(1),
        ].sort((a, b) => a.t - b.t);
    }
    let poses: Poses = [clip.arms?.L ?? "clasped", clip.arms?.R ?? "clasped"];
    // Clothes with something to swing have no raised hand: playMotion swings it instead.
    if (shownSwing() && poses.includes("open")) {
      poses = ["clasped", "clasped"];
      keyframes = keyframes.map((k) => {
        const { ParamArmL: _l, ParamArmR: _r, ...params } = k.params;
        return { ...k, params };
      });
    }
    bodies.push({
      mode: bodies.length ? "queue" : first,
      target: "all",
      keyframes,
      ...(switching ? { props: dressed(armProps(poses, has)), arms: poses } : {}),
    });
  }
  return bodies;
}

/** Holds the playing motion frame by frame, with the arms over it (see the note above). */
function streamMotion() {
  const motion = state.motion ? shownMotion(state.motion) : undefined;
  if (!motion || streamTimer) return;
  // The performance stops; the engine eases from it into what is held.
  clearTimeout(motionTimer);
  motionTimer = undefined;
  motionRun++;
  if (motionArms) outKey = "motion";
  motionArms = false;
  void host.engineAgentInterrupt({ target: "all" }).catch(() => {});
  const tick = () => {
    const at = motionPlace(motion, Date.now() - motionStart);
    if (!at) {
      stopStream();
      set({ motion: null });
    } else {
      const frame = keyframesAt(motion.clips[at.clip].keyframes, at.t);
      for (const id of NOT_STREAMED) delete frame[id];
      streamFrame = frame;
    }
    hold(current());
  };
  streamTimer = setInterval(tick, STREAM_MS);
  tick();
}

/** Performs the playing motion again from where it is, after it was held frame by frame. */
function resumeMotion(armsFrom: Record<string, number> | null) {
  const motion = state.motion ? shownMotion(state.motion) : undefined;
  if (!motion || streamTimer) return;
  const at = motionPlace(motion, Date.now() - motionStart);
  if (!at) return set({ motion: null });
  const mine = motionRun;
  const start = motionStart + at.round * motionSeconds(motion) * 1000;
  void sendRound(motion, "interrupt", mine, start, at.into, armsFrom).catch((error) => {
    if (mine === motionRun) stopAfter(error);
  });
}

/** Sends one round. `start` is when the engine begins playing it (ms, as Date.now). */
async function sendRound(
  motion: host.PackMotion,
  first: "interrupt" | "queue",
  mine: number,
  start: number,
  from = 0,
  armsFrom: Record<string, number> | null = null,
) {
  const bodies = motionBodies(motion, first, from, armsFrom);
  for (const body of bodies) {
    if (mine !== motionRun) return;
    const { arms: _, ...sent } = body;
    await host.engineAgentPerform(sent);
    if (body.props) {
      motionArms = true;
      outHas = partsOf();
    }
  }
  if (mine !== motionRun) return;
  missedSince = 0;
  const last = bodies.at(-1)?.arms;
  if (last) outKey = JSON.stringify(armProps(last, outHas));
  const end = start + motionSeconds(motion) * 1000;
  if (motion.loop) {
    // Timed from when the round starts, not when it was sent, so the queue never grows.
    motionTimer = setTimeout(() => {
      void sendRound(motion, "queue", mine, end).catch((error) => {
        if (mine === motionRun) stopAfter(error);
      });
    }, Math.max(0, end - MOTION_LEAD_MS - Date.now()));
    return;
  }
  motionTimer = setTimeout(() => {
    if (mine !== motionRun) return;
    motionArms = false;
    set({ motion: null });
    if (!arms) void closeArms();
  }, Math.max(0, end - Date.now()));
}

/**
 * A moment with no page to perform on (one reloading, the camera window opening) is waited out: the
 * motion is sent again from where it is, for a while.
 */
export const MOTION_RETRY_MS = 1000;
export const MOTION_GIVE_UP_MS = 30_000;
/** When the engine first had no page for the playing motion; 0 while it has one. */
let missedSince = 0;

function stopAfter(error: unknown) {
  const now = Date.now();
  if (state.motion && String(error).includes("NO_CONNECTED_CLIENT") && now - (missedSince ||= now) < MOTION_GIVE_UP_MS) {
    const mine = motionRun;
    clearTimeout(motionTimer);
    motionTimer = setTimeout(() => {
      if (mine === motionRun) resumeMotion(null);
    }, MOTION_RETRY_MS);
    return;
  }
  clearMotion();
  fail(error);
}

/** Plays one of the shown character's motions, or stops it when it is the one playing. */
export async function playMotion(id: string) {
  if (state.motion === id) return stopMotion();
  const motion = shownMotion(id);
  if (!motion) return;
  clearMotion();
  endTalk();
  const mine = motionRun;
  set({ motion: id });
  motionStart = Date.now();
  const swung = shownSwing();
  if (swung && motion.clips.some((c) => Object.values(c.arms ?? {}).includes("open"))) {
    arms ??= { ...NO_ARMS };
    // Without a camera nobody else lets go of the arms afterwards.
    startSwing(swung, resend ? null : () => setArms(null));
  }
  if (arms) return streamMotion();
  try {
    await sendRound(motion, "interrupt", mine, motionStart);
  } catch (error) {
    if (mine === motionRun) stopAfter(error);
  }
}

/** Stops the playing motion; the engine eases back to whatever is held. */
export async function stopMotion() {
  if (!state.motion) return;
  clearMotion();
  try {
    await host.engineAgentInterrupt({ target: "all" });
    // Followed arms keep the drawings they were given.
    if (!arms) await closeArms();
  } catch (error) {
    fail(error);
  }
}
