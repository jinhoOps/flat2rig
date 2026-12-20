/** Pure state logic and message mapping for the engine screens. */
import type { EngineStatus } from "../engineHost";
import type { Project } from "../types";

/** The logo character the app carries (`tools/mascot`); chosen when nothing else was. */
export const CHLOE_ID = "f2r-chloe";
export const CHLOE_LABEL = "클로이 (기본 캐릭터)";

/**
 * The character to show: the saved one while it is still installed, else Chloe, else one of the
 * user's own (`f2r-`). Never one of the engine's built-in characters, and never a missing id, which
 * would leave the engine on its own default. `undefined` only when we have none.
 */
export function pickCharacter(packs: readonly { id: string }[], saved: string | null | undefined): string | undefined {
  if (saved && packs.some((p) => p.id === saved)) return saved;
  if (packs.some((p) => p.id === CHLOE_ID)) return CHLOE_ID;
  return packs.find((p) => p.id.startsWith("f2r-"))?.id;
}

export type SetupView =
  | "checking"
  | "node"
  | "install"
  | "installing"
  | "broken"
  | "external-broken"
  | "ready"
  | "running";

export function setupView(status: EngineStatus | null, installing: boolean): SetupView {
  if (installing) return "installing";
  if (!status) return "checking";
  if (status.state === "running") return "running";
  if (!status.node.supported || !status.npm.found) return "node";
  if (status.state === "incomplete") return status.managed ? "broken" : "external-broken";
  if (status.state === "installed") return "ready";
  return "install";
}

export function nodeProblem(status: EngineStatus): string {
  const need = "Node.js 24 LTS를 설치한 뒤 flat2rig를 다시 실행해 주세요.";
  if (!status.node.found) return `Node.js가 없습니다. ${need}`;
  if (!status.node.supported)
    return `Node.js ${status.node.version ?? ""}은 지원하지 않습니다. 22.18 이상이나 24 LTS가 필요합니다. ${need}`;
  return `Node.js 설치가 온전하지 않습니다(npm 없음). ${need}`;
}

export interface EngineError {
  /** The short reason, shown first. */
  summary: string;
  /** Log tail or the rest of the message, behind "자세히". */
  detail: string;
}

/** Splits a command error into a short reason and its log. */
export function explainError(error: unknown): EngineError {
  const text = (error instanceof Error ? error.message : String(error)).trim();
  const [first = "", ...rest] = text.split("\n");
  if (first.length <= 140) return { summary: first || "알 수 없는 오류입니다.", detail: rest.join("\n") };
  // A single long line (e.g. a request error): keep the sentence, move the tail away.
  const cut = first.indexOf(": ");
  return cut > 0 && cut <= 140
    ? { summary: first.slice(0, cut), detail: [first.slice(cut + 2), ...rest].join("\n") }
    : { summary: `${first.slice(0, 137)}…`, detail: text };
}

export function isCancelled(error: unknown): boolean {
  return String(error).includes("취소했습니다");
}

export type LiveStep = "check" | "build" | "write" | "start" | "stage";

export const LIVE_STEPS: readonly { id: LiveStep; label: string }[] = [
  { id: "check", label: "엔진 확인" },
  { id: "build", label: "캐릭터 만들기" },
  { id: "write", label: "캐릭터 저장" },
  { id: "start", label: "엔진 켜기" },
  { id: "stage", label: "무대 여는 중 (처음에는 30초 넘게 걸릴 수 있어요)" },
];

export function stepProgress(step: LiveStep): { fraction: number; label: string } {
  const index = LIVE_STEPS.findIndex((s) => s.id === step);
  return { fraction: index / LIVE_STEPS.length, label: LIVE_STEPS[index].label };
}

/** Everything of a project that ends up in its pack; unchanged references mean an unchanged pack. */
/** The relay's answer for a process that has exited, as opposed to one that is slow. */
export const isEngineGone = (error: unknown) => String(error).includes("실행 중이 아닙니다");

export function packSources(project: Project): unknown[] {
  return [
    project.name,
    project.width,
    project.height,
    project.source,
    project.parts,
    project.landmarks,
    project.landmarkProvenance,
    project.rigProfile,
    project.shapeAssets,
    project.shapePresets,
    project.engineExport,
  ];
}

export function sameSources(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

export type MotionMode = "auto" | "mouse" | "manual";

export const SLIDERS = [
  { id: "headX", label: "고개 좌우", params: ["ParamAngleX"], min: -30, max: 30, rest: 0 },
  { id: "headY", label: "고개 상하", params: ["ParamAngleY"], min: -30, max: 30, rest: 0 },
  { id: "headZ", label: "고개 기울임", params: ["ParamAngleZ"], min: -30, max: 30, rest: 0 },
  { id: "bodyX", label: "몸 좌우", params: ["ParamBodyAngleX"], min: -10, max: 10, rest: 0 },
  { id: "bodyZ", label: "몸 기울임", params: ["ParamBodyAngleZ"], min: -10, max: 10, rest: 0 },
  { id: "eyes", label: "눈 뜨기", params: ["ParamEyeLOpen", "ParamEyeROpen"], min: 0, max: 1, rest: 1 },
  { id: "mouth", label: "입 벌리기", params: ["ParamMouthOpenY"], min: 0, max: 1, rest: 0 },
] as const;

export type SliderId = (typeof SLIDERS)[number]["id"];
export type SliderValues = Partial<Record<SliderId, number>>;
/** Pointer position over the stage, each axis -1..1, +y down. */
export type Pointer = { x: number; y: number } | null;

/** Our own two faces: the engine's expressions never show the smiling eyes of these characters. */
export type Smile = "smile" | "laugh";
export const SMILES: readonly { id: Smile; label: string }[] = [
  { id: "smile", label: "눈웃음" },
  { id: "laugh", label: "크게 웃기" },
];

/** A face held over the movement mode; "back" opens the eyes again before the engine takes over. */
export interface Face {
  id: Smile | "back";
  blush: boolean;
  /** A laugh has been held since the engine last had the parameters. */
  laughed?: boolean;
}

/**
 * The eyes change in one request. The engine eases towards the value it is sent and only then limits
 * it to 1, so 3 passes the half-way blend of both eye drawings within a frame.
 */
const SHUT_SMILING = { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamEyeLSmile: 3, ParamEyeRSmile: 3 };
const OPEN_AGAIN = { ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeLSmile: 0, ParamEyeRSmile: 0 };

/**
 * A released parameter starts again from the last value the engine was sent, not from where it is
 * now, so whatever a laugh moved is sent back to rest before it is let go.
 */
function faceParams({ id, blush, laughed }: Face): Record<string, number> {
  const cheek = (value: number): Record<string, number> => (blush ? { ParamCheek: value } : {});
  // The mouth shape too: face tracking would otherwise pucker the open mouth into a small "o".
  const mouth = { ParamMouthOpenY: 1, ParamMouthForm: 0, ParamMouthFunnel: 0, ParamMouthPucker: 0 };
  if (id === "laugh") return { ...SHUT_SMILING, ...mouth, ParamAngleZ: -7, ...cheek(1) };
  const rest = laughed ? { ParamMouthOpenY: 0, ParamAngleZ: 0, ...cheek(0) } : {};
  return { ...(id === "smile" ? SHUT_SMILING : OPEN_AGAIN), ...rest };
}

const clamp = (v: number) => Math.max(-1, Math.min(1, v));

/**
 * The parameter overrides to hold in the engine; the engine replaces the whole set on every
 * request. `null` hands every parameter back to the engine's own idle motion and blinking.
 */
export function controlParams(
  mode: MotionMode,
  sliders: SliderValues,
  pointer: Pointer,
  face: Face | null = null,
): Record<string, number> | null {
  const params: Record<string, number> = {};
  if (mode === "mouse" && pointer) {
    const x = clamp(pointer.x),
      y = clamp(pointer.y);
    Object.assign(params, {
      ParamAngleX: Math.round(x * 30),
      ParamAngleY: Math.round(-y * 30),
      ParamEyeBallX: Math.round(x * 100) / 100,
      ParamEyeBallY: Math.round(-y * 100) / 100,
      ParamBodyAngleX: Math.round(x * 6),
    });
  }
  if (mode === "manual") {
    for (const slider of SLIDERS) {
      const value = sliders[slider.id];
      // Untouched sliders stay with the engine, so blinking and breathing keep going.
      if (value !== undefined) for (const id of slider.params) params[id] = value;
    }
  }
  if (face) Object.assign(params, faceParams(face));
  return Object.keys(params).length ? params : null;
}

/** Pointer offset from the stage centre, scaled so the edges are full turns. */
export function stagePointer(
  clientX: number,
  clientY: number,
  box: { left: number; top: number; width: number; height: number },
): Pointer {
  if (!box.width || !box.height) return null;
  return {
    x: clamp(((clientX - box.left) / box.width) * 2 - 1),
    y: clamp(((clientY - box.top) / box.height) * 2 - 1),
  };
}

/** Mouth shapes of a few vowels: how open, how wide (+) or narrow (-), how rounded. */
const SHAPES = {
  shut: [0, 0, 0],
  a: [1, 0.2, 0],
  i: [0.3, 1, 0],
  u: [0.35, -0.8, 1],
  e: [0.6, 0.7, 0],
  o: [0.8, -0.5, 0.8],
} as const;

/** Three made-up phrases with a breath between them, about five seconds in all. */
const PHRASES: (keyof typeof SHAPES)[][] = [
  ["a", "i", "o", "shut", "e", "a", "u"],
  ["o", "a", "shut", "i", "e", "o", "a", "i"],
  ["u", "e", "a", "shut", "o", "i", "a"],
];

/** A short mouth movement, sent as a performance so no audio is played. */
export function talkClip() {
  const keyframes: { t: number; params: Record<string, number> }[] = [];
  let t = 0;
  const add = (shape: keyof typeof SHAPES, gap: number) => {
    t = Math.round((t + gap) * 100) / 100;
    const [open, form, round] = SHAPES[shape];
    keyframes.push({ t, params: { ParamMouthOpenY: open, ParamMouthForm: form, ParamMouthPucker: round } });
  };
  add("shut", 0);
  for (const phrase of PHRASES) {
    for (const shape of phrase) add(shape, 0.18);
    add("shut", 0.2);
    add("shut", 0.22);
  }
  return { mode: "interrupt", target: "all", keyframes };
}

/** How long {@link talkClip} plays. */
export const talkSeconds = () => talkClip().keyframes.at(-1)!.t;

/** How long one round of a pack's motion plays: its clips one after the other. */
export const motionSeconds = (motion: { clips: { keyframes: { t: number }[] }[] }) =>
  motion.clips.reduce((sum, clip) => sum + (clip.keyframes.at(-1)?.t ?? 0), 0);

export type Keyframe = { t: number; ease?: string; params: Record<string, number> };
const EASES: Record<string, (u: number) => number> = {
  linear: (u) => u,
  easeIn: (u) => u * u,
  easeOut: (u) => 1 - (1 - u) * (1 - u),
  easeInOut: (u) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u)),
};
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Each parameter of a clip at `t` seconds: between the keyframes that name it, eased as the later one
 * says, and held at its first and last value outside them.
 */
export function keyframesAt(keyframes: Keyframe[], t: number): Record<string, number> {
  const out: Record<string, number> = {};
  const ids = new Set(keyframes.flatMap((k) => Object.keys(k.params)));
  for (const id of ids) {
    const points = keyframes.filter((k) => id in k.params);
    const next = points.findIndex((k) => k.t > t);
    if (next <= 0) {
      out[id] = round3((next === 0 ? points[0] : points.at(-1)!).params[id]);
      continue;
    }
    const a = points[next - 1],
      b = points[next];
    const u = (EASES[b.ease ?? "easeInOut"] ?? EASES.easeInOut)((t - a.t) / (b.t - a.t));
    out[id] = round3(a.params[id] + (b.params[id] - a.params[id]) * u);
  }
  return out;
}

/** The rest of a clip from `from` seconds on, starting at the values it has there. */
export function clipFrom(keyframes: Keyframe[], from: number): Keyframe[] {
  if (from <= 0) return keyframes;
  const later = keyframes.filter((k) => k.t > from + 0.001).map((k) => ({ ...k, t: round3(k.t - from) }));
  return [{ t: 0, params: keyframesAt(keyframes, from) }, ...later];
}

/**
 * Where a motion is `ms` after it started: the round, the clip, and seconds into each. Null once a
 * motion that does not repeat is over.
 */
export function motionPlace(motion: { loop: boolean; clips: { keyframes: { t: number }[] }[] }, ms: number) {
  const total = motionSeconds(motion);
  if (total <= 0) return null;
  const sec = Math.max(0, ms) / 1000;
  if (!motion.loop && sec >= total) return null;
  const round = motion.loop ? Math.floor(sec / total) : 0;
  const into = sec - round * total;
  let offset = 0;
  for (const [clip, c] of motion.clips.entries()) {
    const length = c.keyframes.at(-1)?.t ?? 0;
    if (into < offset + length || clip === motion.clips.length - 1) return { round, into, clip, t: into - offset };
    offset += length;
  }
  return null;
}

const EXPRESSION_LABELS: Record<string, string> = {
  default: "기본",
  happy: "입 벌려 웃기",
  focused: "집중",
  amused: "즐거움",
  sleepy: "졸림",
  shy: "수줍음",
  surprised: "놀람",
  smug: "우쭐",
};

export const expressionLabel = (id: string) => EXPRESSION_LABELS[id] ?? id;

/** `clients[].expressions` of the agent status, without duplicates. */
export function statusExpressions(status: Record<string, unknown>): string[] {
  const clients = Array.isArray(status.clients) ? status.clients : [];
  const all = clients.flatMap((c) => {
    const list = (c as { expressions?: unknown }).expressions;
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
  });
  return [...new Set(all)];
}

export function statusClientIds(status: Record<string, unknown>): string[] {
  const clients = Array.isArray(status.clients) ? status.clients : [];
  return clients.map((c) => String((c as { clientId?: unknown }).clientId));
}

/** `framed` pins the engine's own view to a plain fit, which {@link placeFrame} counts on. */
export const stageUrl = (baseUrl: string, framed = false, character?: string) =>
  `${baseUrl}/?obs=1&mode=manual${framed ? "&zoom=1&panX=0&panY=0" : ""}${character ? `&char=${encodeURIComponent(character)}` : ""}`;

/**
 * Runs `send` with the newest value only: at most one request at a time, spaced by `gapMs`.
 */
export function latestOnly<T>(send: (value: T) => Promise<unknown>, gapMs = 60) {
  let pending: { value: T } | null = null;
  let running = false;
  const pump = async () => {
    running = true;
    while (pending) {
      const { value } = pending;
      pending = null;
      try {
        await send(value);
      } catch {
        /* The stage watchdog reports a dead engine; a lost pose is not worth a message. */
      }
      await new Promise((resolve) => setTimeout(resolve, gapMs));
    }
    running = false;
  };
  return (value: T) => {
    pending = { value };
    if (!running) void pump();
  };
}
