/**
 * B8-2: run Ming-Image layer decomposition on a user-run ComfyUI server and open the fused PSD in the
 * B1 mapping screen. Network and file access are injected (`MingRunnerDeps`) so the flow is testable.
 */
import { encodePngRgba, openPsdSession, type PsdSession } from "./layerProject";
import {
  alphaBox,
  fuseMingLayers,
  mergeHeadPass,
  MING_HEAD_PASS_FACE_PX,
  mingDuplicateLayers,
  mingHeadBox,
  type MingPass,
  type PixelBox,
  MING_GENERIC_PROMPT,
  mingPsdBytes,
  parseMingPrompt,
  type MingFuseResult,
  type RgbaImage,
} from "./ming";

export const MING_DEFAULT_SERVER = "http://127.0.0.1:8188";
export const MING_DEFAULT_SEED = 42;
export const MING_DEFAULT_STEPS = 12;
export const MING_DEFAULT_CFG = 2.0;
/** Working area (V3: 1024² keeps the 4-bit model under 12 GB). */
export const MING_WORKING_AREA = 1024 * 1024;

export const MING_INSTALL_GUIDE =
  "ComfyUI(Ming-Image 레이어 노드 포함 버전)를 직접 실행하고 models/diffusion_models·text_encoders·vae에 Ming-Image-0.2-Design-Layer 파일(양자화판 가능, 12GB GPU면 w4a8)을 넣은 뒤 서버 주소를 등록하세요. 앱은 모델을 포함하지 않습니다.";

export interface MingServerStatus {
  reachable: boolean;
  ready: boolean;
  serverUrl: string;
  missingNodes: string[];
  dit: string | null;
  textEncoder: string | null;
  vae: string | null;
  message: string;
}

export interface MingRunRequest {
  serverUrl: string;
  imagePngBase64: string;
  prompt: string;
  width: number;
  height: number;
  layers: number;
  seed: number;
  steps: number;
  cfg: number;
  dit: string;
  textEncoder: string;
  vae: string;
}

export interface MingRunResult {
  /** `layer_00` composite, then layers front to back (RGBA PNG, base64). */
  layersPngBase64: string[];
  elapsedSec: number;
  promptId: string;
}

/** Head-crop second pass: `auto` = when the face is under `MING_HEAD_PASS_FACE_PX` model pixels wide. */
export type MingHeadPass = "auto" | "on" | "off";

export interface MingSettings {
  serverUrl: string;
  seed: number;
  steps: number;
  headPass: MingHeadPass;
}

const KEY_URL = "flat2rig.ming.serverUrl";
const KEY_SEED = "flat2rig.ming.seed";
const KEY_STEPS = "flat2rig.ming.steps";
const KEY_HEAD = "flat2rig.ming.headPass";
const HEAD_PASSES: readonly MingHeadPass[] = ["auto", "on", "off"];
const headPassOf = (v: string | null): MingHeadPass =>
  HEAD_PASSES.includes(v as MingHeadPass) ? (v as MingHeadPass) : "auto";

function defaultStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

const intIn = (raw: string | null, lo: number, hi: number, dflt: number) => {
  const v = raw !== null && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isInteger(v) && v >= lo && v <= hi ? v : dflt;
};

export function loadMingSettings(
  storage: Storage | undefined = defaultStorage(),
): MingSettings {
  const d = {
    serverUrl: MING_DEFAULT_SERVER,
    seed: MING_DEFAULT_SEED,
    steps: MING_DEFAULT_STEPS,
    headPass: "auto" as MingHeadPass,
  };
  if (!storage) return d;
  try {
    return {
      serverUrl: (storage.getItem(KEY_URL) ?? "").trim() || MING_DEFAULT_SERVER,
      seed: intIn(storage.getItem(KEY_SEED), 0, 0xffffffff, MING_DEFAULT_SEED),
      steps: intIn(storage.getItem(KEY_STEPS), 1, 100, MING_DEFAULT_STEPS),
      headPass: headPassOf(storage.getItem(KEY_HEAD)),
    };
  } catch {
    return d;
  }
}

export function saveMingSettings(
  s: MingSettings,
  storage: Storage | undefined = defaultStorage(),
) {
  if (!storage) return;
  try {
    storage.setItem(KEY_URL, s.serverUrl.trim() || MING_DEFAULT_SERVER);
    storage.setItem(
      KEY_SEED,
      String(intIn(String(s.seed), 0, 0xffffffff, MING_DEFAULT_SEED)),
    );
    storage.setItem(
      KEY_STEPS,
      String(intIn(String(s.steps), 1, 100, MING_DEFAULT_STEPS)),
    );
    storage.setItem(KEY_HEAD, headPassOf(s.headPass));
  } catch {
    // Ignore storage errors.
  }
}

/** Model working size: the image aspect at about `area` pixels, multiples of 16 (`v3_ming_run.py`). */
export function mingWorkingSize(
  w: number,
  h: number,
  area = MING_WORKING_AREA,
  multiple = 16,
) {
  const scale = Math.sqrt(area / (w * h));
  return {
    width: Math.max(multiple, Math.round((w * scale) / multiple) * multiple),
    height: Math.max(multiple, Math.round((h * scale) / multiple) * multiple),
  };
}

/** Transparent pixels composited on white (the matte V3 used). */
export function onWhite(img: RgbaImage): Uint8ClampedArray {
  const out = new Uint8ClampedArray(img.width * img.height * 4);
  for (let i = 0; i < out.length; i += 4) {
    const a = img.data[i + 3] / 255;
    for (let c = 0; c < 3; c++)
      out[i + c] = Math.round(img.data[i + c] * a + 255 * (1 - a));
    out[i + 3] = 255;
  }
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export interface MingRunnerDeps {
  readFile: (path: string) => Promise<{ name: string; bytes: Uint8Array }>;
  /** Decodes PNG/JPEG/WebP bytes to straight RGBA. */
  decode: (bytes: Uint8Array) => Promise<RgbaImage>;
  decompose: (
    request: MingRunRequest,
    jobId?: number,
  ) => Promise<MingRunResult>;
}

export interface MingFlowResult {
  session: PsdSession;
  psdBytes: Uint8Array;
  fused: MingFuseResult;
  /** Full pass, then the head pass when it ran. */
  runs: MingRunResult[];
  workingSize: { width: number; height: number };
  /** Head crop on the original (when the head pass ran). */
  headBox: PixelBox | null;
  /** Why the head pass did or did not run. */
  headNote: string;
}

function crop(img: RgbaImage, b: PixelBox): RgbaImage {
  const data = new Uint8ClampedArray(b.width * b.height * 4);
  for (let y = 0; y < b.height; y++) {
    const from = ((b.y + y) * img.width + b.x) * 4;
    data.set(img.data.subarray(from, from + b.width * 4), y * b.width * 4);
  }
  return { width: b.width, height: b.height, data };
}

/**
 * Image path → ComfyUI run (full image, then optionally the head crop) → fused PSD → B1 session.
 * `onPass` is told which pass starts (the Rust progress only knows one run at a time).
 */
export async function runMingDecomposeFlow(
  deps: MingRunnerDeps,
  settings: MingSettings,
  status: Pick<MingServerStatus, "dit" | "textEncoder" | "vae">,
  imagePath: string,
  jobId?: number,
  prompt = MING_GENERIC_PROMPT,
  onPass?: (label: string) => void,
): Promise<MingFlowResult> {
  const { dit, textEncoder, vae } = status;
  if (!dit || !textEncoder || !vae)
    throw new Error(
      "ComfyUI에서 Ming 모델 파일을 찾지 못했습니다. 설정에서 서버를 확인하세요.",
    );
  const roles = parseMingPrompt(prompt);
  const tags = roles.map((r) => r.tag);
  const file = await deps.readFile(imagePath);
  const original = await deps.decode(file.bytes);
  const decompose = async (
    img: RgbaImage,
    size: { width: number; height: number },
  ) => {
    const png = encodePngRgba(onWhite(img), img.width, img.height);
    const run = await deps.decompose(
      {
        serverUrl: settings.serverUrl,
        imagePngBase64: toBase64(png),
        prompt,
        width: size.width,
        height: size.height,
        layers: roles.length,
        seed: settings.seed,
        steps: settings.steps,
        cfg: MING_DEFAULT_CFG,
        dit,
        textEncoder,
        vae,
      },
      jobId,
    );
    if (run.layersPngBase64.length !== roles.length + 1)
      throw new Error(
        `Ming 레이어 ${run.layersPngBase64.length - 1}장을 받았습니다(요청 ${roles.length}장).`,
      );
    const layers: RgbaImage[] = [];
    for (const b64 of run.layersPngBase64.slice(1))
      layers.push(await deps.decode(fromBase64(b64)));
    return { run, layers };
  };

  const size = mingWorkingSize(original.width, original.height);
  onPass?.(
    settings.headPass === "off" ? "전체 이미지 분해" : "1차: 전체 이미지 분해",
  );
  const full = await decompose(original, size);
  let pass: MingPass = { layers: full.layers, tags };
  const runs = [full.run];

  const faceIdx = tags.indexOf("face");
  const faceBox = faceIdx >= 0 ? alphaBox(full.layers[faceIdx]) : null;
  let headBox: PixelBox | null = null;
  let headNote: string;
  if (settings.headPass === "off") headNote = "머리 확대 실행 꺼짐";
  else if (!faceBox) headNote = "얼굴 레이어가 비어 머리 확대 실행을 건너뜀";
  else if (
    settings.headPass === "auto" &&
    faceBox.width >= MING_HEAD_PASS_FACE_PX
  )
    headNote = `얼굴 폭 ${faceBox.width}px(모델 기준)로 충분해 머리 확대 실행을 건너뜀`;
  else {
    headBox = mingHeadBox(
      faceBox,
      {
        width: full.layers[faceIdx].width,
        height: full.layers[faceIdx].height,
      },
      original.width,
      original.height,
    );
    onPass?.("2차: 머리 확대 분해");
    const head = await decompose(
      crop(original, headBox),
      mingWorkingSize(headBox.width, headBox.height),
    );
    runs.push(head.run);
    pass = mergeHeadPass(pass, { layers: head.layers, tags }, headBox);
    headNote = `머리 확대 실행: 원화 ${headBox.x},${headBox.y} ${headBox.width}×${headBox.height}에서 눈·눈썹·코·입 레이어를 가져옴`;
  }

  const fused = fuseMingLayers({
    original,
    layers: pass.layers,
    tags: pass.tags,
    boxes: pass.boxes,
  });
  const psdBytes = mingPsdBytes(fused, {
    run: {
      source: file.name,
      seed: settings.seed,
      steps: settings.steps,
      workingSize: [size.width, size.height],
      headBox,
      dit,
      promptIds: runs.map((r) => r.promptId),
      elapsedSec: runs.reduce((t, r) => t + r.elapsedSec, 0),
    },
  });
  const base = file.name.replace(/.[^.]+$/, "");
  const session = await openPsdSession(psdBytes, `${base}.ming.psd`);
  // PSD pixel layers are the non-empty fused layers in the same (bottom → top) order.
  const written = fused.layers.flatMap((l, i) =>
    l.width > 0 && l.height > 0 ? [i] : [],
  );
  const pathOf = new Map(
    written.map((i, k) => [i, session.psd.layers[k]?.path]),
  );
  for (const d of mingDuplicateLayers(fused)) {
    const pa = pathOf.get(d.a),
      pb = pathOf.get(d.b);
    if (!pa || !pb) continue;
    const msg = `${fused.layers[d.a].name}와 ${fused.layers[d.b].name} 레이어가 거의 같습니다(IoU ${d.iou.toFixed(2)}). 모델이 같은 내용을 다른 역할 칸에 넣었을 수 있으니 썸네일을 보고 하나를 제외하거나 역할을 고치세요.`;
    session.suggestion.warnings.push(
      { path: pa, kind: "role", message: msg },
      { path: pb, kind: "role", message: msg },
    );
  }
  return {
    session,
    psdBytes,
    fused,
    runs,
    workingSize: size,
    headBox,
    headNote,
  };
}
