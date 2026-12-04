/**
 * B8: Ming-Image-0.2-Design-Layer (inclusionAI, MIT) output → a layered PSD the B1 mapping screen opens.
 *
 * The model returns RGBA layers at its working size (≤ 1024² buckets), front (prompt `Layer 1`) to back,
 * and generates what each layer looks like under the layers in front of it. The fused PSD keeps the
 * original artwork for every visible pixel and takes only the covered (hidden) pixels from the model:
 *
 * - each foreground pixel has one owner layer, the layer the model shows there (visible weight
 *   `a_p · Π_{q in front}(1 − a_q)`); where several layers share a pixel the one whose model colour is
 *   closest to the original wins; pixels the model left empty take the nearest owner;
 * - the owner gets the original colour and alpha (`mask`, never generated);
 * - layers behind the owner keep the model's pixels there (`fillMask`, generated) — only where the
 *   original is opaque (alpha ≥ `MING_OPAQUE_MIN`, snapped to 255 where something lies behind), so the
 *   rest composite equals the original;
 * - layers in front of the owner are empty there.
 *
 * Layer names are See-through tags (`front hair`, `irides`, …) so `suggestMapping` and the See-through
 * rules (L/R split, lash split, depth-order check) apply; the PSD XMP records the generator.
 *
 * Self-contained on purpose (only `ag-psd`): `tools/evaluation/v3_ming_fuse.mjs` imports it from Node.
 */
import { writePsdUint8Array, type Layer } from "ag-psd";

export interface RgbaImage {
  width: number;
  height: number;
  /** Straight (non-premultiplied) RGBA. */
  data: Uint8ClampedArray | Uint8Array;
}

/** Prompt role (lower case) → See-through tag; `null` = not a part (dropped). */
export const MING_ROLE_TAG: Record<string, string | null> = {
  "front hair": "front hair",
  "back hair": "back hair",
  eyelashes: "eyelash",
  eyelash: "eyelash",
  irides: "irides",
  iris: "irides",
  eyewhite: "eyewhite",
  eyewhites: "eyewhite",
  eyebrows: "eyebrow",
  eyebrow: "eyebrow",
  nose: "nose",
  mouth: "mouth",
  "head (source base)": "face",
  "face base": "face",
  ears: "ears",
  neck: "neck",
  topwear: "topwear",
  neckwear: "neckwear",
  bottomwear: "bottomwear",
  eyewear: "eyewear",
  headwear: "headwear",
  "hair clips": "headwear",
  earwear: "earwear",
  "arms, sleeves and hands": "handwear",
  "arms and hands": "handwear",
  "legs and footwear (both)": "legwear",
  tail: "tail",
  wings: "wings",
  objects: "objects",
  background: null,
};

export const MING_TOOL_ID = "ming-image-0.2-design-layer";
export const MING_LICENSE_NOTE =
  "외부 도구(Ming-Image-0.2-Design-Layer, MIT, 앱 미번들) 출력입니다. 가려진 영역은 모델이 생성한 그림입니다.";

/** Role-only prompt used by default (V3: about as good as a per-artwork description on large parts). */
export const MING_GENERIC_PROMPT = `Decompose this image into 11 layers with the following specifications:

Number of layers: 11
Layer 1: Front Hair. Front bangs and side locks of the character.
Layer 2: Eyelashes. Upper eyelid lines and eyelashes of both eyes.
Layer 3: Irides. Irises and pupils of both eyes with highlights.
Layer 4: Eyewhite. White sclera of both eyes.
Layer 5: Eyebrows. Both eyebrows.
Layer 6: Mouth. The mouth.
Layer 7: Head (Source Base). Face skin with ears and outline, without eyes, eyebrows, mouth and hair.
Layer 8: Neck. Neck skin.
Layer 9: Topwear. The upper body clothing.
Layer 10: Back Hair. Hair behind the head and shoulders.
Layer 11: Background. The background.`;

export interface MingRole {
  /** 1-based prompt layer number (1 = front-most). */
  layer: number;
  label: string;
  tag: string | null;
}

/** `Layer k: <Role>. <description>` lines → roles, front to back. Throws on an unknown role. */
export function parseMingPrompt(prompt: string): MingRole[] {
  const roles: MingRole[] = [];
  for (const raw of prompt.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^Layer\s+(\d+)\s*:\s*(.+)$/.exec(line);
    if (!m) continue;
    const label = m[2].split(".")[0].trim();
    const key = label.toLowerCase();
    if (!(key in MING_ROLE_TAG))
      throw new Error(`알 수 없는 Ming 레이어 역할: ${label}`);
    roles.push({ layer: Number(m[1]), label, tag: MING_ROLE_TAG[key] });
  }
  return roles;
}

/** Ming's RGBA VAE leaves a ≤ 3/255 haze over the whole frame (V3); alpha at or below this is empty. */
export const MING_ALPHA_FLOOR = 4;
/** A layer competes for a shared pixel only above this share of the pixel's visible weight. */
const SHARE_MIN = 0.05;
/** Colour match width (0..255 RGB distance) when several layers share a pixel. */
const COLOUR_SIGMA = 24;
/** Original alpha at or above this counts as opaque interior: layers behind may hold generated pixels
 * there, and the owner's alpha is snapped to 255 so they stay hidden at rest (some artwork is drawn at
 * 98–99% opacity, e.g. Rritteang). Below it (silhouette anti-aliasing) nothing is generated. */
export const MING_OPAQUE_MIN = 250;

export interface MingFuseInput {
  original: RgbaImage;
  /** Model layers front (prompt `Layer 1`) to back. */
  layers: RgbaImage[];
  /** Per layer: where it sits on the original (original pixels); absent = the whole image. Layers of
   * a head-crop pass cover only the crop. */
  boxes?: (MingLayerBox | undefined)[];
  /** See-through tag per layer (same order); `null` drops the layer. */
  tags: (string | null)[];
  /** Layer whose pixels estimate the backdrop of an opaque original (default: a `null`-tag layer
   * labelled background, else the last layer). Used to un-mix silhouette edges. */
  backgroundIndex?: number | null;
  /** Colour match width for shared pixels (0..255 RGB distance); `Infinity` = visible weight only. */
  colourSigma?: number;
}

export interface MingFusedLayer {
  name: string;
  /** Index into `MingFuseInput.layers`. */
  sourceIndex: number;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Straight RGBA crop. */
  rgba: Uint8ClampedArray;
  /** Pixels taken from the original (this layer owns them). */
  visiblePx: number;
  /** Covered pixels taken from the model. */
  generatedPx: number;
}

export interface MingFuseResult {
  width: number;
  height: number;
  /** Bottom → top (PSD order). */
  layers: MingFusedLayer[];
  /** Full-canvas straight composite of `layers` (equals the original foreground). */
  composite: Uint8ClampedArray;
  stats: {
    /** Original had no transparent pixel: foreground alpha comes from the model layers. */
    opaqueSource: boolean;
    foregroundPx: number;
    /** Shared pixels decided by colour match. */
    sharedPx: number;
    /** Foreground pixels the model left empty, given the nearest owner. */
    propagatedPx: number;
    /** Near-opaque owner pixels (alpha ≥ `MING_OPAQUE_MIN`, < 255) raised to 255 over generated pixels. */
    snappedPx: number;
  };
}

interface Sampler {
  /** Bilinear premultiplied sample of every kept layer at one output pixel: [r,g,b,a] × layers, 0..1. */
  sample(x: number, y: number, out: Float32Array): void;
}

/** Where a model layer sits on the original grid (original pixels). Default: the whole image. */
export interface MingLayerBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Axis {
  i0: Int32Array;
  i1: Int32Array;
  f: Float32Array;
  /** 0 = outside the layer's box. */
  inside: Uint8Array;
}

function axis(n: number, size: number, start: number, extent: number): Axis {
  const a: Axis = {
    i0: new Int32Array(n),
    i1: new Int32Array(n),
    f: new Float32Array(n),
    inside: new Uint8Array(n),
  };
  for (let x = 0; x < n; x++) {
    const c = x + 0.5 - start;
    if (c < 0 || c > extent) continue;
    a.inside[x] = 1;
    const u = Math.min(size - 1, Math.max(0, (c * size) / extent - 0.5));
    a.i0[x] = Math.floor(u);
    a.i1[x] = Math.min(size - 1, a.i0[x] + 1);
    a.f[x] = u - a.i0[x];
  }
  return a;
}

/** Bilinear sampling (pixel centres aligned) of model layers on the original grid; each layer has its
 * own size and box (a head-crop pass covers only part of the image). Outside its box a layer is empty. */
function makeSampler(
  layers: RgbaImage[],
  boxes: (MingLayerBox | undefined)[],
  W: number,
  H: number,
): Sampler {
  const geo = new Map<string, { ax: Axis; ay: Axis; w: number }>();
  const lg = layers.map((l, k) => {
    const b = boxes[k] ?? { x: 0, y: 0, width: W, height: H };
    const key = [l.width, l.height, b.x, b.y, b.width, b.height].join(",");
    let g = geo.get(key);
    if (!g) {
      g = {
        ax: axis(W, l.width, b.x, b.width),
        ay: axis(H, l.height, b.y, b.height),
        w: l.width,
      };
      geo.set(key, g);
    }
    return g;
  });
  const floor = MING_ALPHA_FLOOR;
  return {
    sample(x, y, out) {
      for (let k = 0; k < layers.length; k++) {
        const o = k * 4;
        const { ax, ay, w } = lg[k];
        if (!ax.inside[x] || !ay.inside[y]) {
          out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
          continue;
        }
        const fx = ax.f[x],
          fy = ay.f[y];
        const w00 = (1 - fx) * (1 - fy),
          w10 = fx * (1 - fy),
          w01 = (1 - fx) * fy,
          w11 = fx * fy;
        const i00 = (ay.i0[y] * w + ax.i0[x]) * 4,
          i10 = (ay.i0[y] * w + ax.i1[x]) * 4,
          i01 = (ay.i1[y] * w + ax.i0[x]) * 4,
          i11 = (ay.i1[y] * w + ax.i1[x]) * 4;
        const d = layers[k].data;
        const a00 = d[i00 + 3] > floor ? d[i00 + 3] : 0,
          a10 = d[i10 + 3] > floor ? d[i10 + 3] : 0,
          a01 = d[i01 + 3] > floor ? d[i01 + 3] : 0,
          a11 = d[i11 + 3] > floor ? d[i11 + 3] : 0;
        const p00 = w00 * a00,
          p10 = w10 * a10,
          p01 = w01 * a01,
          p11 = w11 * a11;
        out[o] =
          (p00 * d[i00] + p10 * d[i10] + p01 * d[i01] + p11 * d[i11]) / 65025;
        out[o + 1] =
          (p00 * d[i00 + 1] +
            p10 * d[i10 + 1] +
            p01 * d[i01 + 1] +
            p11 * d[i11 + 1]) /
          65025;
        out[o + 2] =
          (p00 * d[i00 + 2] +
            p10 * d[i10 + 2] +
            p01 * d[i01 + 2] +
            p11 * d[i11 + 2]) /
          65025;
        out[o + 3] = (p00 + p10 + p01 + p11) / 255;
      }
    },
  };
}

/** Fuses model layers with the original (see the module comment). */
export function fuseMingLayers(input: MingFuseInput): MingFuseResult {
  const { original, layers, tags } = input;
  if (layers.length !== tags.length)
    throw new Error("Ming 레이어 수와 역할 수가 다릅니다.");
  if (!layers.length) throw new Error("Ming 레이어가 없습니다.");
  const W = original.width,
    H = original.height,
    n = W * H;
  const O = original.data;
  // Kept layers front → back.
  const kept: number[] = [];
  tags.forEach((t, i) => {
    if (t) kept.push(i);
  });
  if (!kept.length) throw new Error("파츠로 쓸 Ming 레이어가 없습니다.");
  let bgIndex = input.backgroundIndex;
  if (bgIndex === undefined) {
    bgIndex = null;
    for (let i = tags.length - 1; i >= 0; i--)
      if (tags[i] === null) {
        bgIndex = i;
        break;
      }
  }
  let opaqueSource = true;
  for (let i = 3; i < O.length; i += 4)
    if (O[i] !== 255) {
      opaqueSource = false;
      break;
    }
  const sampled = [
    ...kept,
    ...(bgIndex !== null && opaqueSource ? [bgIndex] : []),
  ];
  const sampler = makeSampler(
    sampled.map((i) => layers[i]),
    sampled.map((i) => input.boxes?.[i]),
    W,
    H,
  );
  const K = kept.length;
  const sigma = input.colourSigma ?? COLOUR_SIGMA;
  const s = new Float32Array(sampled.length * 4);
  const vis = new Float32Array(K);

  // Pass 1: foreground alpha and owner (index into `kept`, −1 = none yet).
  const F = new Uint8Array(n);
  const owner = new Int8Array(n).fill(-1);
  const colour = new Uint8ClampedArray(n * 3);
  let foregroundPx = 0,
    sharedPx = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      sampler.sample(x, y, s);
      let T = 1,
        sum = 0;
      for (let k = 0; k < K; k++) {
        const a = s[k * 4 + 3];
        vis[k] = a * T;
        sum += vis[k];
        T *= 1 - a;
      }
      const f = opaqueSource ? Math.round((1 - T) * 255) : O[i * 4 + 3];
      F[i] = f;
      if (!f) continue;
      foregroundPx++;
      let r = O[i * 4],
        g = O[i * 4 + 1],
        b = O[i * 4 + 2];
      if (opaqueSource && f < 255) {
        // Un-mix the backdrop: O = F·C + (1 − F)·B.
        const fa = f / 255;
        let br = 255,
          bg = 255,
          bb = 255;
        if (bgIndex !== null) {
          const o = K * 4,
            ba = s[o + 3];
          if (ba > 0) {
            br = (s[o] / ba) * 255;
            bg = (s[o + 1] / ba) * 255;
            bb = (s[o + 2] / ba) * 255;
          }
        }
        r = (r - (1 - fa) * br) / fa;
        g = (g - (1 - fa) * bg) / fa;
        b = (b - (1 - fa) * bb) / fa;
      }
      colour[i * 3] = r;
      colour[i * 3 + 1] = g;
      colour[i * 3 + 2] = b;
      if (sum <= 1e-4) continue;
      let best = -1,
        bestScore = -1,
        candidates = 0;
      for (let k = 0; k < K; k++) {
        const share = vis[k] / sum;
        if (share < SHARE_MIN) continue;
        candidates++;
        const a = s[k * 4 + 3];
        const dr = (s[k * 4] / a) * 255 - colour[i * 3],
          dg = (s[k * 4 + 1] / a) * 255 - colour[i * 3 + 1],
          db = (s[k * 4 + 2] / a) * 255 - colour[i * 3 + 2];
        const score =
          share *
          Math.exp(-(dr * dr + dg * dg + db * db) / (2 * sigma * sigma));
        if (score > bestScore) {
          bestScore = score;
          best = k;
        }
      }
      if (candidates > 1) sharedPx++;
      owner[i] = best;
    }
  }

  // Pass 2: foreground pixels the model left empty take the nearest owner (4-neighbour BFS).
  let propagatedPx = 0;
  {
    const queue = new Int32Array(n);
    let head = 0,
      tail = 0;
    for (let i = 0; i < n; i++) if (owner[i] >= 0) queue[tail++] = i;
    while (head < tail) {
      const i = queue[head++];
      const x = i % W;
      const nb = [
        x > 0 ? i - 1 : -1,
        x < W - 1 ? i + 1 : -1,
        i >= W ? i - W : -1,
        i < n - W ? i + W : -1,
      ];
      for (const j of nb) {
        if (j < 0 || owner[j] >= 0 || !F[j]) continue;
        owner[j] = owner[i];
        propagatedPx++;
        queue[tail++] = j;
      }
    }
    // A foreground island no owned pixel reaches (the model saw nothing there): the back-most kept layer.
    for (let i = 0; i < n; i++)
      if (F[i] && owner[i] < 0) {
        owner[i] = K - 1;
        propagatedPx++;
      }
  }

  // Pass 3: layer pixels. Bounding boxes first (owned ∪ covered model pixels), then fill.
  const minX = new Int32Array(K).fill(W),
    minY = new Int32Array(K).fill(H),
    maxX = new Int32Array(K).fill(-1),
    maxY = new Int32Array(K).fill(-1);
  const grow = (k: number, x: number, y: number) => {
    if (x < minX[k]) minX[k] = x;
    if (x > maxX[k]) maxX[k] = x;
    if (y < minY[k]) minY[k] = y;
    if (y > maxY[k]) maxY[k] = y;
  };
  const alphaAt = (k: number) => Math.round(s[k * 4 + 3] * 255);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const o = owner[i];
      if (o < 0) continue;
      grow(o, x, y);
      if (F[i] < MING_OPAQUE_MIN) continue;
      sampler.sample(x, y, s);
      for (let k = o + 1; k < K; k++)
        if (alphaAt(k) > MING_ALPHA_FLOOR) grow(k, x, y);
    }
  const out: MingFusedLayer[] = kept.map((src, k) => {
    const width = Math.max(0, maxX[k] - minX[k] + 1),
      height = Math.max(0, maxY[k] - minY[k] + 1);
    return {
      name: tags[src]!,
      sourceIndex: src,
      left: width ? minX[k] : 0,
      top: height ? minY[k] : 0,
      width,
      height,
      rgba: new Uint8ClampedArray(width * height * 4),
      visiblePx: 0,
      generatedPx: 0,
    };
  });
  const composite = new Uint8ClampedArray(n * 4);
  let snappedPx = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const o = owner[i];
      if (o < 0) continue;
      const L = out[o];
      const j = ((y - L.top) * L.width + (x - L.left)) * 4;
      L.rgba[j] = colour[i * 3];
      L.rgba[j + 1] = colour[i * 3 + 1];
      L.rgba[j + 2] = colour[i * 3 + 2];
      L.visiblePx++;
      composite[i * 4] = colour[i * 3];
      composite[i * 4 + 1] = colour[i * 3 + 1];
      composite[i * 4 + 2] = colour[i * 3 + 2];
      let alpha = F[i];
      if (alpha >= MING_OPAQUE_MIN) {
        sampler.sample(x, y, s);
        for (let k = o + 1; k < K; k++) {
          const a = alphaAt(k);
          if (a <= MING_ALPHA_FLOOR) continue;
          const B = out[k];
          const q = ((y - B.top) * B.width + (x - B.left)) * 4;
          const af = s[k * 4 + 3];
          B.rgba[q] = (s[k * 4] / af) * 255;
          B.rgba[q + 1] = (s[k * 4 + 1] / af) * 255;
          B.rgba[q + 2] = (s[k * 4 + 2] / af) * 255;
          B.rgba[q + 3] = a;
          B.generatedPx++;
          if (alpha < 255) {
            alpha = 255;
            snappedPx++;
          }
        }
      }
      L.rgba[j + 3] = alpha;
      composite[i * 4 + 3] = alpha;
    }
  return {
    width: W,
    height: H,
    layers: out.reverse(),
    composite,
    stats: { opaqueSource, foregroundPx, sharedPx, propagatedPx, snappedPx },
  };
}

export interface MingPsdMeta {
  /** Free-form run description stored in the PSD XMP (seed, prompt, model files …). */
  run?: Record<string, unknown>;
}

const XMP_NS = "https://flat2rig.local/ns/1.0/";

function xmpEscape(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** XMP packet marking the PSD as Ming output (read back by `psdGenerator`). */
export function mingXmp(meta: MingPsdMeta = {}): string {
  const run = meta.run ? xmpEscape(JSON.stringify(meta.run)) : "";
  return (
    `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" xmlns:flat2rig="${XMP_NS}" flat2rig:generator="${MING_TOOL_ID}"` +
    (run ? ` flat2rig:run="${run}"` : "") +
    `/></rdf:RDF></x:xmpmeta>`
  );
}

/** Generator id recorded by `mingXmp` in a PSD's XMP, if any. */
export function psdGenerator(xmp: string | undefined): string | null {
  if (!xmp) return null;
  const m = /flat2rig:generator="([^"]+)"/.exec(xmp);
  return m ? m[1] : null;
}

/** Writes the fused layers as a PSD (layer names = See-through tags, bottom → top). */
export function mingPsdBytes(
  fused: MingFuseResult,
  meta: MingPsdMeta = {},
): Uint8Array {
  const children: Layer[] = fused.layers
    .filter((l) => l.width > 0 && l.height > 0)
    .map((l) => ({
      name: l.name,
      left: l.left,
      top: l.top,
      right: l.left + l.width,
      bottom: l.top + l.height,
      blendMode: "normal",
      imageData: {
        width: l.width,
        height: l.height,
        data: l.rgba,
      } as ImageData,
    }));
  return writePsdUint8Array(
    {
      width: fused.width,
      height: fused.height,
      imageData: {
        width: fused.width,
        height: fused.height,
        data: fused.composite,
      } as ImageData,
      children,
      imageResources: { xmpMetadata: mingXmp(meta) },
    },
    { noBackground: true, generateThumbnail: false },
  );
}

/** Known V3/B8 limitations shown in the mapping panel when a Ming PSD is opened. */
export const MING_LIMITATIONS: readonly {
  id: string;
  title: string;
  detail: string;
}[] = [
  {
    id: "role-order",
    title: "작은 파츠 순서 어긋남",
    detail:
      "모델이 프롬프트 순서대로 레이어를 내주지 않을 때가 있습니다(소매가 두 장, 흰자가 눈썹 칸 등). 레이어 썸네일을 보고 역할을 고쳐 주세요.",
  },
  {
    id: "small-face",
    title: "작은 얼굴의 눈",
    detail:
      "얼굴이 작으면 속눈썹이 홍채에 섞입니다. 머리 부분을 잘라 한 번 더 분해하면 나아집니다.",
  },
  {
    id: "mouth",
    title: "입 안 없음",
    detail:
      "입은 선 한 장이라 입 안·윗/아랫입술이 분리되지 않아 입 벌리기가 제한됩니다.",
  },
  {
    id: "resolution",
    title: "생성 해상도",
    detail:
      "모델은 1024² 안팎에서 그립니다. 보이는 픽셀은 원화 그대로지만, 가려진 영역은 확대한 그림이라 원화보다 흐립니다.",
  },
];

/** Tags taken from the head-crop pass (small face features); everything else stays from the full pass. */
export const MING_HEAD_TAKE: readonly string[] = [
  "eyelash",
  "irides",
  "eyewhite",
  "eyebrow",
  "nose",
  "mouth",
];
/** Auto head pass below this face width in model pixels (V3: Himikan's ~330 px face lost its lashes). */
export const MING_HEAD_PASS_FACE_PX = 400;

export type PixelBox = MingLayerBox;

/** Alpha > 50% bounding box of a model layer, in its own pixels (null when empty). */
export function alphaBox(img: RgbaImage, min = 128): PixelBox | null {
  let x0 = img.width,
    y0 = img.height,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++)
      if (img.data[(y * img.width + x) * 4 + 3] > min) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  return x1 < 0
    ? null
    : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** Head crop on the original from the full pass's face layer: the face box widened by a quarter of its
 * width on each side, 35% of its height above (bangs, brows) and 10% below (chin), clamped. */
export function mingHeadBox(
  face: PixelBox,
  working: { width: number; height: number },
  W: number,
  H: number,
): PixelBox {
  const sx = W / working.width,
    sy = H / working.height;
  const fx = face.x * sx,
    fy = face.y * sy,
    fw = face.width * sx,
    fh = face.height * sy;
  const x0 = Math.max(0, Math.floor(fx - 0.25 * fw)),
    x1 = Math.min(W, Math.ceil(fx + fw + 0.25 * fw)),
    y0 = Math.max(0, Math.floor(fy - 0.35 * fh)),
    y1 = Math.min(H, Math.ceil(fy + fh + 0.1 * fh));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export interface MingPass {
  layers: RgbaImage[];
  tags: (string | null)[];
  boxes?: (PixelBox | undefined)[];
}

/** Full pass with its small face layers replaced by the head pass's (kept at the crop's resolution).
 * The head layers take the slot of the first replaced layer, else go just in front of `face`. */
export function mergeHeadPass(
  full: MingPass,
  head: MingPass,
  box: PixelBox,
): MingPass {
  const take = new Set(MING_HEAD_TAKE);
  const fromHead: number[] = [];
  head.tags.forEach((t, i) => {
    if (t && take.has(t)) fromHead.push(i);
  });
  const replaced = new Set(fromHead.map((i) => head.tags[i]));
  const out: MingPass = { layers: [], tags: [], boxes: [] };
  let inserted = false;
  const insertHead = () => {
    for (const i of fromHead) {
      out.layers.push(head.layers[i]);
      out.tags.push(head.tags[i]);
      out.boxes!.push(box);
    }
    inserted = true;
  };
  full.tags.forEach((t, i) => {
    if (t && replaced.has(t)) {
      if (!inserted) insertHead();
      return;
    }
    if (!inserted && t === "face") insertHead();
    out.layers.push(full.layers[i]);
    out.tags.push(t);
    out.boxes!.push(full.boxes?.[i]);
  });
  if (!inserted) insertHead();
  return out;
}

export interface MingDuplicate {
  /** Indices into `MingFuseResult.layers` (bottom → top). */
  a: number;
  b: number;
  iou: number;
  /** Same-colour overlap over the smaller layer. */
  contained: number;
}

/** RGB distance under which two layers' pixels count as the same content. */
const SAME_COLOUR = 40;

/** Layer pairs whose pixels (visible + generated, alpha > 50%) mostly coincide with the same colour —
 * IoU ≥ `minIoU`, or the smaller lies ≥ `minContained` inside a layer at most twice its size
 * (an eye white under its iris overlaps but differs in colour). The model sometimes
 * repeats a layer in another role's slot (V3: a second eye white in the eyebrow slot). */
export function mingDuplicateLayers(
  fused: MingFuseResult,
  minIoU = 0.6,
  minContained = 0.8,
): MingDuplicate[] {
  const L = fused.layers;
  const count = (l: MingFusedLayer) => {
    let c = 0;
    for (let i = 3; i < l.rgba.length; i += 4) if (l.rgba[i] > 128) c++;
    return c;
  };
  const sizes = L.map(count);
  const out: MingDuplicate[] = [];
  for (let a = 0; a < L.length; a++)
    for (let b = a + 1; b < L.length; b++) {
      const A = L[a],
        B = L[b];
      if (!sizes[a] || !sizes[b]) continue;
      const x0 = Math.max(A.left, B.left),
        x1 = Math.min(A.left + A.width, B.left + B.width),
        y0 = Math.max(A.top, B.top),
        y1 = Math.min(A.top + A.height, B.top + B.height);
      let inter = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = ((y - A.top) * A.width + (x - A.left)) * 4,
            j = ((y - B.top) * B.width + (x - B.left)) * 4;
          if (A.rgba[i + 3] <= 128 || B.rgba[j + 3] <= 128) continue;
          const dr = A.rgba[i] - B.rgba[j],
            dg = A.rgba[i + 1] - B.rgba[j + 1],
            db = A.rgba[i + 2] - B.rgba[j + 2];
          if (dr * dr + dg * dg + db * db <= SAME_COLOUR * SAME_COLOUR) inter++;
        }
      const iou = inter / (sizes[a] + sizes[b] - inter);
      const contained = inter / Math.min(sizes[a], sizes[b]);
      // Containment counts only between layers of comparable size: a face base holds its pale eye
      // whites and mouth under the features, which is not a repeat.
      const ratio = Math.min(sizes[a], sizes[b]) / Math.max(sizes[a], sizes[b]);
      if (iou >= minIoU || (contained >= minContained && ratio >= 0.5))
        out.push({ a, b, iou, contained });
    }
  return out;
}
