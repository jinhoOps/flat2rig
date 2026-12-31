/** Pure logic of the broadcast screen: faces and their hotkeys, the OBS address, saved choices. */
import type { FrameData, Framing } from "../engine-live/framing";

export const FACES = [
  { id: "smile", label: "눈웃음" },
  { id: "laugh", label: "크게 웃기" },
  { id: "happy", label: "입 벌려 웃기" },
  { id: "focused", label: "집중" },
  { id: "amused", label: "즐거움" },
  { id: "sleepy", label: "졸림" },
  { id: "shy", label: "수줍음" },
  { id: "surprised", label: "놀람" },
  { id: "smug", label: "우쭐" },
  { id: "clear", label: "표정 지우기" },
] as const;
export type FaceId = (typeof FACES)[number]["id"];

/** The shown character's first and second motions (`flat2rig.motions`), whatever they are. */
export const MOTION_SLOTS = [
  { id: "motion1", label: "동작 1" },
  { id: "motion2", label: "동작 2" },
] as const;
export type MotionSlot = (typeof MOTION_SLOTS)[number]["id"];

/** The shown character's first accessories (`flat2rig.wear`), and the next set of clothes. */
export const ITEM_SLOTS = [
  { id: "item1", label: "장신구 1" },
  { id: "item2", label: "장신구 2" },
  { id: "item3", label: "장신구 3" },
  { id: "item4", label: "장신구 4" },
  { id: "item5", label: "장신구 5" },
  { id: "item6", label: "장신구 6" },
] as const;
export const OUTFIT_SLOT = { id: "outfit", label: "옷 갈아입기" } as const;
export type WearSlot = (typeof ITEM_SLOTS)[number]["id"] | typeof OUTFIT_SLOT.id;

/** The move that goes with the shown clothes (a sword drawn, used and put back). */
export const SKILL_SLOT = { id: "skill", label: "궁극기" } as const;

// ---- Hotkeys ----

/** Everything a global hotkey can do: a face, one of the character's motions, or something to put on. */
export const HOTKEY_ACTIONS = [...FACES, ...MOTION_SLOTS, ...ITEM_SLOTS, OUTFIT_SLOT, SKILL_SLOT];
export type HotkeyId = FaceId | MotionSlot | WearSlot | typeof SKILL_SLOT.id;
/** Accelerators in the global-shortcut plugin's spelling; "" means no key. */
export type Hotkeys = Record<HotkeyId, string>;
export const HOTKEY_KEY = "flat2rig.castHotkeys";

/** Alt+Shift+Q W E R T Y U for the first seven faces and I for clear: Ctrl+letter/digit clashes with too many apps. */
const DEFAULT_CODES = ["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU"];

export function defaultHotkeys(): Hotkeys {
  const keys = Object.fromEntries(
    FACES.map((f, i) => [f.id, i < DEFAULT_CODES.length ? `Alt+Shift+${DEFAULT_CODES[i]}` : ""]),
  ) as Hotkeys;
  keys.clear = "Alt+Shift+KeyI";
  // The next two letters on the row.
  keys.motion1 = "Alt+Shift+KeyO";
  keys.motion2 = "Alt+Shift+KeyP";
  // The row below: the next clothes on G, accessories on D F H J K L (A and S are often taken by other apps).
  ["KeyD", "KeyF", "KeyH", "KeyJ", "KeyK", "KeyL"].forEach((code, i) => (keys[ITEM_SLOTS[i].id] = `Alt+Shift+${code}`));
  keys.outfit = "Alt+Shift+KeyG";
  // One hand, in the middle of something else; only taken while there is a move to play.
  keys.skill = "Alt+KeyV";
  return keys;
}

/** The defaults before the Alt+Shift keys: Ctrl+1..7 and Ctrl+0 for clear. */
function legacyDefault(id: HotkeyId): string {
  if (id === "clear") return "Control+Digit0";
  const i = FACES.findIndex((f) => f.id === id);
  return i >= 0 && i < DEFAULT_CODES.length ? `Control+Digit${i + 1}` : "";
}

/** Marks a saved record that already went through the move to the Alt+Shift defaults. */
const HOTKEY_VERSION = 2;

export function readHotkeys(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): Hotkeys {
  const keys = defaultHotkeys();
  try {
    const saved = JSON.parse(storage?.getItem(HOTKEY_KEY) ?? "{}") as Record<string, unknown>;
    const migrate = saved.v !== HOTKEY_VERSION;
    const fromDefault = new Set<HotkeyId>(); // slots that follow a default, not the user's own choice
    for (const { id } of HOTKEY_ACTIONS) {
      if (typeof saved[id] !== "string") {
        fromDefault.add(id);
        continue;
      }
      if (migrate && saved[id] === legacyDefault(id) && saved[id] !== "") {
        fromDefault.add(id); // an untouched old default becomes the new one
        continue;
      }
      keys[id] = saved[id] as string;
    }
    // The user's own key beats a default: the default slot stays empty rather than doubling up.
    const own = new Set(HOTKEY_ACTIONS.filter((f) => !fromDefault.has(f.id)).map((f) => keys[f.id]));
    for (const id of fromDefault) if (keys[id] && own.has(keys[id])) keys[id] = "";
  } catch {
    /* the defaults */
  }
  return keys;
}

export function writeHotkeys(keys: Hotkeys, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(HOTKEY_KEY, JSON.stringify({ ...keys, v: HOTKEY_VERSION }));
  } catch {
    /* kept for this run only */
  }
}

/** One key has one face: whoever had it loses it. */
export function assignHotkey(keys: Hotkeys, id: HotkeyId, accelerator: string): Hotkeys {
  const next = { ...keys };
  if (accelerator) for (const f of HOTKEY_ACTIONS) if (next[f.id] === accelerator) next[f.id] = "";
  next[id] = accelerator;
  return next;
}

interface KeyPress {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const TYPING =
  /^(Key[A-Z]|Digit\d|Numpad\w+|Minus|Equal|BracketLeft|BracketRight|Semicolon|Quote|Comma|Period|Slash|Backslash|Backquote|Insert|Delete|Home|End|PageUp|PageDown|Arrow\w+|Space)$/;

/**
 * The accelerator of a key press, or null while only modifiers are down and for keys that would be
 * taken away from typing: a letter or digit needs Ctrl, Alt or the Windows key.
 */
export function acceleratorFromKey(e: KeyPress): string | null {
  const functionKey = /^F([1-9]|1\d|2[0-4])$/.test(e.code);
  if (!functionKey && !(TYPING.test(e.code) && (e.ctrlKey || e.altKey || e.metaKey))) return null;
  return [e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super", e.code]
    .filter(Boolean)
    .join("+");
}

export const hotkeyText = (accelerator: string) =>
  accelerator
    ? accelerator.replace("Control", "Ctrl").replace("Super", "Win").replace("Digit", "").replace("Key", "").replace("Numpad", "Num ")
    : "없음";

// ---- OBS ----

export const OBS_SIZES: Record<Framing, { width: number; height: number }> = {
  full: { width: 720, height: 1080 },
  upper: { width: 960, height: 1080 },
  face: { width: 720, height: 720 },
};

export interface ObsView {
  zoom: number;
  panX: number;
  panY: number;
}

const FILL = 0.95;

/**
 * The engine's `zoom`/`panX`/`panY` that show one framing in a source of this shape. Its page fits
 * the rig canvas into the view, scales by `zoom`, then moves by `pan` in clip space (±1, +y up).
 */
export function obsView(data: FrameData, framing: Framing, size: { width: number; height: number }): ObsView {
  const box = data[framing];
  const model = data.width / data.height;
  const view = size.width / size.height;
  const sx = view > model ? model / view : 1;
  const sy = view > model ? 1 : view / model;
  const boxW = (box.x1 - box.x0) / data.width;
  const boxH = (box.y1 - box.y0) / data.height;
  const zoom = FILL * Math.min(1 / (boxW * sx), 1 / (boxH * sy));
  const panX = -((box.x0 + box.x1) / data.width - 1) * sx * zoom;
  let panY = ((box.y0 + box.y1) / data.height - 1) * sy * zoom;
  // Art cut off by its canvas sits on the bottom edge instead of floating with a straight cut.
  if (framing === "full" && data.cut && boxH * sy * zoom < 1) panY = -1 + ((box.y1 / data.height) * 2 - 1) * sy * zoom;
  const round = (v: number) => Math.round(v * 1000) / 1000 || 0;
  return { zoom: round(zoom), panX: round(panX), panY: round(panY) };
}

/**
 * The transparent Browser Source. A given view is locked, so nothing else can move it. It never
 * asks for a webcam (no `source=webcam`): only tracking values reach it.
 */
export function obsUrl(baseUrl: string, characterId: string | undefined, view: ObsView | null): string {
  const params = new URLSearchParams({ obs: "1" });
  if (characterId) params.set("char", characterId);
  if (view) {
    params.set("lockView", "1");
    params.set("zoom", view.zoom.toFixed(3));
    params.set("panX", view.panX.toFixed(3));
    params.set("panY", view.panY.toFixed(3));
  }
  return `${baseUrl}/?${params}`;
}

/** The app's own preview of that page, marked so that `preview_cap.js` draws it at 30 fps. */
export const previewUrl = (url: string) => `${url}&f2rPreview=1`;

/** The engine's first choice of port; another one changes the address OBS has to open. */
export const ENGINE_PORT = 17431;

// ---- Saved choices ----

export interface CastSettings {
  tracking: "webcam" | "iphone";
  /** Device labels; "" is the system default. */
  camera: string;
  mic: string;
  lipSync: boolean;
  /** The character's arms follow the streamer's (webcam only). */
  arms: boolean;
  iphoneIp: string;
  /** Draw the character on the broadcast screen. */
  showCharacter: boolean;
  /** List the engine's own sample characters (hidden unless one of them is the chosen one). */
  showSamples: boolean;
  /** The camera window tracks at 30 fps, for one PC that also runs the game. */
  limitCamera: boolean;
  /** The note about saving CPU was closed. */
  saverHintSeen: boolean;
}

export const SETTINGS_KEY = "flat2rig.cast";
const DEFAULTS: CastSettings = { tracking: "webcam", camera: "", mic: "", lipSync: false, arms: false, iphoneIp: "", showCharacter: true, showSamples: false, limitCamera: false, saverHintSeen: false };

export function readSettings(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): CastSettings {
  try {
    const saved = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? "{}") as Partial<CastSettings>;
    return { ...DEFAULTS, ...saved };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writeSettings(settings: CastSettings, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* kept for this run only */
  }
}

/** What the camera window reports: numbers and names only, never a picture. */
export interface TrackerReport {
  camera: "off" | "starting" | "on" | "error";
  error?: string;
  face?: boolean;
  fps?: number;
  /** Landmark positions, 0..1 of the camera frame, for the dot diagram. */
  points?: [number, number][];
  mic?: boolean;
  device?: string;
  cameras?: string[];
  mics?: string[];
  /** Arm points (see arms.ts). A report with these carries nothing about the camera itself. */
  pose?: [number, number, number][];
  aspect?: number;
  poseError?: boolean;
}

export function trackingText(report: TrackerReport): string {
  if (report.camera === "off") return "꺼짐";
  if (report.camera === "starting") return "카메라 여는 중…";
  if (report.camera === "error") return cameraErrorText(report.error);
  if (report.face === undefined) return "카메라 선택됨";
  return report.face ? `얼굴 찾음 · ${report.fps ?? 0}fps` : "얼굴 못 찾음";
}

export function cameraErrorText(error: string | undefined): string {
  if (error === "NotFoundError" || error === "OverconstrainedError") return "카메라를 찾지 못했어요.";
  if (error === "NotReadableError" || error === "AbortError") return "다른 프로그램이 카메라를 쓰고 있어요.";
  if (error === "NotAllowedError" || error === "SecurityError")
    return "카메라 권한이 막혀 있어요. Windows 설정 → 개인 정보 → 카메라를 확인하세요.";
  return `카메라를 켜지 못했어요. ${error ?? ""}`;
}

const POSE_NAME = { rest: "차렷", clasped: "모음", open: "활짝" } as const;
/** What the arms are doing, [the character's left, right], as the status line says it: the way the picture is seen (the right arm is on the left), one word when both are the same. */
export function armPoseText([left, right]: readonly ["rest" | "clasped" | "open", "rest" | "clasped" | "open"]): string {
  return left === right ? POSE_NAME[left] : `${POSE_NAME[right]}/${POSE_NAME[left]}`;
}
