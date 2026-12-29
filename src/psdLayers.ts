/**
 * B1: layered PSD as the app's primary input — parsing and layer → part mapping suggestions.
 *
 * Reads a PSD with `ag-psd` (works in the browser fallback and in the desktop webview), flattens the
 * group tree into a list of pixel layers in compositing order (bottom → top, the order ag-psd
 * returns `children` in) and proposes a flat2rig part for each layer from its name, its group names
 * and, for See-through output, its tag. Nothing here touches pixels beyond per-layer statistics;
 * building parts from a mapping is `layerParts.ts`.
 *
 * Rules that matter for the rig (AGENTS.md):
 * - L/R is character-relative (1절): character L = screen right (larger x). A layer's side comes from
 *   where its pixels are relative to the face midline, never from a `<`/`>`/左/右 token, because PSD
 *   authors use both screen- and character-relative names.
 * - Non-`normal` blend layers are never silently turned into `normal` (6절): they carry a warning and
 *   an explicit `blend` choice (`fold` = apply the blend inside its part, `normal`, or excluded).
 * - Hidden layers and guide layers are excluded by default but stay in the list.
 * - Anything the rules are not sure about stays unassigned (`target: null`) for the user to pick.
 */
import { readPsd, type Layer, type Psd } from "ag-psd";
import { psdGenerator } from "./ming";
import { inferPartRole, PART_DEFS, type PartRole } from "./types";
import {
  applySeeThroughAlphaFloor,
  correctSeeThroughDrawOrder,
  estimateSeeThroughMidline,
  isSeeThroughPsd,
  normSeeThroughTag,
  SEE_THROUGH_TAGS,
  type SeeThroughOrderPlan,
} from "./seethrough";

export { isSeeThroughPsd, SEE_THROUGH_TAGS };

export const PSD_LAYER_INPUT_VERSION = "psd-layers-v1";
/** Largest PSD the app reads (Rust `PASTED_PSD_MAX_BYTES` for pasted paths). */
export const MAX_PSD_BYTES = 300 * 1024 * 1024;

/** Blend modes the part builder can apply inside a part (W3C separable formulas). */
export const FOLDABLE_BLEND_MODES = ["multiply", "linear dodge", "screen"] as const;
export type FoldableBlendMode = (typeof FOLDABLE_BLEND_MODES)[number];

export interface PsdBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** One straight-alpha RGBA crop of a layer at PSD resolution, mask and opacity NOT applied. */
export interface PsdLayerPixels {
  left: number;
  top: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** Layer (user) mask, 0..255 grey, cropped to `maskBounds`; outside it `maskDefault` applies. */
  mask?: Uint8ClampedArray;
  maskBounds?: PsdBounds;
  maskDefault?: number;
}

export interface PsdLayerNode {
  /** Unique slash path of group names and the layer name, e.g. `/모델/눈</눈흰자<` (a `#2` suffix
   * disambiguates same-named siblings). */
  path: string;
  name: string;
  parentPath: string | null;
  depth: number;
  isGroup: boolean;
  /** Index among pixel layers, bottom → top (−1 for groups). */
  order: number;
  hidden: boolean;
  /** Hidden itself or through a hidden ancestor group. */
  effectiveHidden: boolean;
  /** Own opacity × fill opacity, 0..1. */
  opacity: number;
  /** Own opacity times every ancestor group's opacity. */
  effectiveOpacity: number;
  blendMode: string;
  /** The first non-pass-through, non-normal ancestor group blend mode (applied to the layer's
   * handling because the part builder composites layers individually). */
  groupBlendMode?: string;
  clipping: boolean;
  /** Clipping base: nearest non-clipped pixel layer below in the same group. */
  clipBase: string | null;
  bounds: PsdBounds;
  hasMask: boolean;
  /** Name looks like a guide / sketch / reference layer (own name or a group name). */
  guide: boolean;
  /** Pixel statistics (pixel layers only): alpha-weighted centroid and mass at PSD resolution. */
  alphaSum: number;
  centroidX: number;
  centroidY: number;
}

export interface ParsedPsd {
  name: string;
  width: number;
  height: number;
  /** Groups and layers in tree pre-order (parents before children, siblings bottom → top). */
  nodes: PsdLayerNode[];
  /** Pixel layers bottom → top (subset of `nodes`). */
  layers: PsdLayerNode[];
  pixels: Map<string, PsdLayerPixels>;
  /** Looks like See-through output (every top-level layer name is a See-through tag). */
  seeThrough: boolean;
  /** External generator recorded in the PSD XMP (`MING_TOOL_ID` for B8 Ming output), if any. */
  generator?: string;
  bitsPerChannel: number;
}

const PATH_SEP = "/";

function toU8(data: ArrayLike<number> & { length: number }, bits: number): Uint8ClampedArray {
  if (data instanceof Uint8ClampedArray) return data;
  const out = new Uint8ClampedArray(data.length);
  const scale = bits === 16 ? 1 / 257 : bits === 32 ? 255 : 1;
  for (let i = 0; i < data.length; i++) out[i] = Math.round(data[i] * scale);
  return out;
}

function layerBounds(l: Layer): PsdBounds {
  return { left: l.left ?? 0, top: l.top ?? 0, right: l.right ?? 0, bottom: l.bottom ?? 0 };
}

/** Parses PSD bytes. Throws on unreadable files or PSDs without pixel layers. */
export function parsePsd(bytes: Uint8Array, name = "layers.psd"): ParsedPsd {
  if (bytes.length > MAX_PSD_BYTES) throw new Error("PSD 최대 크기는 300MB입니다.");
  let psd: Psd;
  try {
    psd = readPsd(bytes, {
      useImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true,
      skipLinkedFilesData: true,
    });
  } catch (e) {
    throw new Error(
      `PSD를 읽을 수 없습니다: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const bits = psd.bitsPerChannel ?? 8;
  const seeThrough = isSeeThroughPsd((psd.children ?? []).map((l) => l.name ?? ""));
  const generator = psdGenerator(psd.imageResources?.xmpMetadata);
  const nodes: PsdLayerNode[] = [];
  const pixels = new Map<string, PsdLayerPixels>();
  const layers: PsdLayerNode[] = [];
  const undecoded: string[] = [];
  const walk = (
    children: Layer[] | undefined,
    parent: PsdLayerNode | null,
    ancestorHidden: boolean,
    ancestorOpacity: number,
    ancestorGuide: boolean,
    ancestorBlend: string | undefined,
  ) => {
    const used = new Map<string, number>();
    let lastBase: string | null = null;
    for (const l of children ?? []) {
      const rawName = (l.name ?? "").trim() || "(이름 없음)";
      const n = (used.get(rawName) ?? 0) + 1;
      used.set(rawName, n);
      const unique = n === 1 ? rawName : `${rawName}#${n}`;
      const path = `${parent ? parent.path : ""}${PATH_SEP}${unique.replace(/\//g, "∕")}`;
      const isGroup = Array.isArray(l.children);
      const hidden = Boolean(l.hidden);
      const opacity = (l.opacity ?? 1) * (l.fillOpacity ?? 1);
      const blendMode = l.blendMode ?? (isGroup ? "pass through" : "normal");
      const guide = ancestorGuide || isGuideName(rawName);
      const node: PsdLayerNode = {
        path,
        name: rawName,
        parentPath: parent?.path ?? null,
        depth: parent ? parent.depth + 1 : 0,
        isGroup,
        order: -1,
        hidden,
        effectiveHidden: ancestorHidden || hidden,
        opacity,
        effectiveOpacity: ancestorOpacity * opacity,
        blendMode,
        ...(ancestorBlend ? { groupBlendMode: ancestorBlend } : {}),
        clipping: !isGroup && Boolean(l.clipping),
        clipBase: null,
        bounds: layerBounds(l),
        hasMask: Boolean(l.mask?.imageData) && !l.mask?.disabled,
        guide,
        alphaSum: 0,
        centroidX: 0,
        centroidY: 0,
      };
      nodes.push(node);
      if (isGroup) {
        const groupBlend =
          blendMode !== "pass through" && blendMode !== "normal" ? blendMode : undefined;
        walk(
          l.children,
          node,
          node.effectiveHidden,
          node.effectiveOpacity,
          guide,
          ancestorBlend ?? groupBlend,
        );
        lastBase = null;
        continue;
      }
      if (node.clipping) node.clipBase = lastBase;
      else lastBase = path;
      node.order = layers.length;
      layers.push(node);
      const img = l.imageData;
      if (img && img.width > 0 && img.height > 0) {
        let px: PsdLayerPixels = {
          left: node.bounds.left,
          top: node.bounds.top,
          width: img.width,
          height: img.height,
          rgba: toU8(img.data as ArrayLike<number> & { length: number }, bits),
        };
        if (seeThrough) px = applySeeThroughAlphaFloor(px);
        const m = l.mask;
        if (m?.imageData && !m.disabled) {
          px.mask = extractMaskChannel(toU8(m.imageData.data as ArrayLike<number> & { length: number }, bits));
          px.maskBounds = {
            left: m.left ?? 0,
            top: m.top ?? 0,
            right: m.right ?? 0,
            bottom: m.bottom ?? 0,
          };
          px.maskDefault = m.defaultColor ?? 0;
        } else if (m && !m.disabled && !m.imageData) {
          // A mask record without pixels is all `defaultColor`.
          px.mask = new Uint8ClampedArray(0);
          px.maskBounds = { left: 0, top: 0, right: 0, bottom: 0 };
          px.maskDefault = m.defaultColor ?? 0;
        }
        pixels.set(path, px);
        const stats = alphaStats(px);
        node.alphaSum = stats.sum;
        node.centroidX = stats.cx;
        node.centroidY = stats.cy;
      } else if (
        node.bounds.right > node.bounds.left &&
        node.bounds.bottom > node.bounds.top &&
        !l.text &&
        !l.placedLayer
      ) {
        undecoded.push(path);
      }
    }
  };
  walk(psd.children, null, false, 1, false, undefined);
  if (!layers.length) throw new Error("PSD에 이미지 레이어가 없습니다.");
  if (undecoded.length)
    throw new Error(
      `PSD 레이어 ${undecoded.length}개의 픽셀을 읽지 못했습니다(예: ${undecoded[0]}). 지원하지 않는 압축·색상 모드일 수 있습니다.`,
    );
  return {
    name: name.replace(/\.[^.]+$/, ""),
    width: psd.width,
    height: psd.height,
    nodes,
    layers,
    pixels,
    seeThrough,
    ...(generator ? { generator } : {}),
    bitsPerChannel: bits,
  };
}

function extractMaskChannel(rgba: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4];
  return out;
}

/** Layer mask value (0..255) at PSD pixel (x, y). */
export function maskAt(px: PsdLayerPixels, x: number, y: number): number {
  if (!px.mask || !px.maskBounds) return 255;
  const b = px.maskBounds;
  const mw = b.right - b.left;
  if (x < b.left || y < b.top || x >= b.right || y >= b.bottom || mw <= 0)
    return px.maskDefault ?? 0;
  return px.mask[(y - b.top) * mw + (x - b.left)];
}

function alphaStats(px: PsdLayerPixels) {
  let sum = 0,
    sx = 0,
    sy = 0;
  for (let y = 0; y < px.height; y++) {
    for (let x = 0; x < px.width; x++) {
      let a = px.rgba[(y * px.width + x) * 4 + 3];
      if (!a) continue;
      if (px.mask) a = (a * maskAt(px, px.left + x, px.top + y)) / 255;
      sum += a;
      sx += a * (px.left + x + 0.5);
      sy += a * (px.top + y + 0.5);
    }
  }
  return { sum: sum / 255, cx: sum ? sx / sum : 0, cy: sum ? sy / sum : 0 };
}

// ---------------------------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------------------------

/** How a mapped non-`normal` layer is composited. `fold` applies its blend mode against the part's
 * layers below it (only for `FOLDABLE_BLEND_MODES`); `normal` composites it as `normal` (stated in
 * the UI and the report, never silent). */
export type LayerBlendHandling = "fold" | "normal";

export type MappingSource = "name" | "group" | "seethrough" | "manual" | "none";

export interface LayerMapping {
  path: string;
  /** Part id, a `{S}` template (`eye{S}_iris`) meaning "split this layer into character L/R by
   * connected components around the face midline", or null (unassigned). */
  target: string | null;
  include: boolean;
  /** Set only for layers whose blend mode (own or group) is not `normal`. */
  blend?: LayerBlendHandling;
  source: MappingSource;
  /** See-through `eyelash`: split into `eye{S}_upper` and `eye{S}_lower` around each eye centre. */
  lashSplit?: boolean;
  /** Why the layer is excluded / unassigned / what rule matched (UI and report). */
  note?: string;
}

export interface MappingWarning {
  path: string;
  kind: "blend" | "clip-base-hidden" | "draw-order" | "split" | "variant" | "role";
  message: string;
}

export interface MappingSuggestion {
  mappings: LayerMapping[];
  /** Face midline x at PSD resolution used for L/R (null = canvas centre fallback). */
  midlineX: number;
  midlineSource: "face" | "iris" | "eyewhite" | "composite" | "canvas";
  warnings: MappingWarning[];
  /** Proposed See-through depth-order correction plan (when `psd.seeThrough`). */
  seeThroughOrder?: SeeThroughOrderPlan;
}

const DEFAULT_IDS: readonly string[] = PART_DEFS.map((d) => d[0]);

/**
 * Layers named with a live-engine part id (`back_hair`, `hair_side_L`, `mouth_pout`, `arm_L` …) or with
 * the names of flat2rig's character recipe. Whole names only; sides still come from the pixels.
 */
const EXACT_RULES: readonly (readonly [RegExp, string])[] = [
  [/^back_hair$/, "hair_back"],
  [/^(back_hair_low|뒷머리 아래)$/, "hair_back_low"],
  [/^body_inner$/, "neck"],
  [/^jacket_torso$/, "clothes"],
  [/^(arm_[LR]|팔 [LR])$/, "arm_{S}"],
  [/^(collar_front|카라)$/, "clothes_collar_front"],
  [/^collar_back$/, "collar_back"],
  [/^neck_shadow$/, "neck_shadow"],
  [/^(ear_[LR]|귀 [LR])$/, "ear_{S}"],
  [/^face_base$/, "face"],
  [/^face_detail$/, "face_detail"],
  [/^nose$/, "nose"],
  [/^blush$/, "blush"],
  [/^ahoge$/, "ahoge"],
  [/^eye_[LR]_sclera$/, "eye{S}_white"],
  [/^eye_[LR]_iris$/, "eye{S}_iris"],
  [/^(eye_[LR]_highlight_main|눈동자 하이라이트 [LR])$/, "eye{S}_highlight_main"],
  [/^eye_[LR]_highlight_sub$/, "eye{S}_highlight_sub"],
  [/^eye_[LR]_starry$/, "eye{S}_starry"],
  [/^(eye_[LR]_crease|쌍꺼풀 [LR])$/, "eye{S}_crease"],
  [/^eye_[LR]_lashes_lower$/, "eye{S}_lower"],
  [/^eye_[LR]_lashes_upper$/, "eye{S}_upper"],
  [/^eye_[LR]_closed$/, "eye{S}_closed"],
  [/^brow_[LR]$/, "brow{S}"],
  [/^mouth_cavity$/, "mouth_inner"],
  [/^mouth_tongue$/, "mouth_tongue"],
  [/^mouth_teeth$/, "mouth_teeth"],
  [/^mouth_lip_open$/, "mouth_lip_open"],
  [/^mouth_closed$/, "mouth_all"],
  [/^mouth_pout$/, "mouth_pout"],
  [/^hair_side_[LR]$/, "hair_side_{S}"],
  [/^hair_bangs$/, "hair_front"],
  [/^(headdress_back|후드 안쪽)$/, "hat_back"],
  [/^headdress_main$/, "hat"],
  [/^glasses$/, "acc_glasses"],
];

/** A drawing made for the smile itself; it wins over a closed-eye drawing in the same slot. */
export const SMILE_NAME_RE = /^(눈 ?웃음 ?[LR]?|eye_[LR]_smile)$/;

/** Names that are an expression drawing whether the artist left the layer shown or hidden. */
const EXPRESSION_RULES: readonly (readonly [RegExp, string])[] = [
  [/^(눈 감음|감은 눈) ?[LR]?$/, "eye{S}_closed"],
  [SMILE_NAME_RE, "eye{S}_closed"],
  [/^(눈 ?반짝|반짝이? ?눈(동자)?) ?[LR]?$/, "eye{S}_starry"],
];

/** The same, for names that only mean this when the layer is hidden (an alternate state). */
const HIDDEN_STATE_RULES: readonly (readonly [RegExp, string])[] = [
  [/^입 ?속$/, "mouth_inner"],
  [/^혀$/, "mouth_tongue"],
  [/^이$/, "mouth_teeth"],
  [/^아랫 ?입술$/, "mouth_lip_open"],
  [/^오므린 ?입$/, "mouth_pout"],
];

const STATE_TARGET_RE = /^(eye(\{S\}|[LR])_(closed|starry)|mouth_(inner|tongue|teeth|lip_open|pout))$/;

function isExpressionName(name: string): boolean {
  return EXPRESSION_RULES.some(([re]) => re.test(name.trim()));
}

/**
 * A layer kept for the live engine only (hidden, or named as an expression drawing): it is not in the
 * resting picture and never becomes a part of the app's rig.
 */
export function isStateLayer(node: Pick<PsdLayerNode, "effectiveHidden" | "name">, target: string | null): boolean {
  return (node.effectiveHidden || isExpressionName(node.name)) && !!target && STATE_TARGET_RE.test(target);
}

function exactRule(node: PsdLayerNode): string | null {
  const name = node.name.trim();
  const rules = [...EXPRESSION_RULES, ...(node.effectiveHidden ? HIDDEN_STATE_RULES : []), ...EXACT_RULES];
  return rules.find(([re]) => re.test(name))?.[1] ?? null;
}

const GUIDE_RE =
  /가이드|guide|ガイド|下書き|下描き|ラフ|밑그림|스케치|sketch|参考|참고|레퍼런스|reference|^ref\b|メモ|메모|memo|아타리|アタリ/i;

export function isGuideName(name: string): boolean {
  return GUIDE_RE.test(name);
}

type Rule = {
  re: RegExp;
  /** Part id, `{S}` template, or null for "recognised but ambiguous" (stays unassigned). */
  target: string | null;
  note?: string;
};

/**
 * Name rules, first match wins. Order matters: eyelash before eyebrow (속눈썹 ⊃ 눈썹, まつげ),
 * lower lid before upper, glasses before eye, earrings / necklaces before ear / neck.
 * Korean single-syllable words (코, 목, 귀, 입, 손) only match as a whole word.
 */
const WORD = (w: string) => `(?:^|[^가-힣])${w}(?:$|[^가-힣])`;
const NAME_RULES: readonly Rule[] = [
  // Ambiguous on purpose (Himikan truth leaves these out; the user decides).
  { re: /쌍커풀|쌍꺼풀|二重|double ?eyelid|crease/i, target: null, note: "쌍꺼풀 선: 얼굴/눈꺼풀 중 선택 필요" },
  { re: /가리개|cover(?!ed)|隠し/i, target: null, note: "가리개 레이어: 용도 확인 필요" },
  // Accessories that contain body-part words.
  { re: /안경|眼鏡|メガネ|めがね|glasses|eyewear|goggles?|고글/i, target: "acc_glasses" },
  // Hanging earrings swing; studs and headphones stay on the ear.
  { re: /귀걸이|イヤリング|earring/i, target: "acc_earring_{S}" },
  { re: /피어싱|ピアス|earwear|piercing/i, target: "acc_earwear" },
  { re: /어깨끈|스트랩|ストラップ|\bstraps?\b/i, target: "strap" },
  { re: /목걸이|ネックレス|necklace|choker|초커/i, target: "acc_necklace" },
  { re: /모자|帽子|ぼうし|베레|beret|headwear|\bhat\b|\bcap\b|후드|フード|\bhood/i, target: "hat" },
  { re: /머리핀|헤어핀|ヘアピン|hairpin|hair ?clip|髪飾り|머리장식|머리띠|カチューシャ|headband/i, target: "acc_hairpin" },
  // Eyes.
  { re: /흰자|白目|eye ?white|eyewhite|sclera|눈알/i, target: "eye{S}_white" },
  { re: /눈동자|홍채|동공|瞳|虹彩|黒目|目玉|ひとみ|iris|irides|pupil/i, target: "eye{S}_iris" },
  { re: /눈언더|눈 ?아래|아랫 ?눈꺼풀|아래 ?속눈썹|下まつ毛|下まつげ|下睫毛|下まぶた|lower ?(?:eye)?(?:lash|lid)|eye ?under/i, target: "eye{S}_lower" },
  { re: /속눈썹|눈꺼풀|눈꼬리|아이라인|まつ毛|まつげ|睫毛|まぶた|瞼|上まぶた|アイライン|eyelash|eyelid|\blash|upper ?lid|eye ?line/i, target: "eye{S}_upper" },
  { re: /눈썹|眉|まゆ|brow/i, target: "brow{S}" },
  // Mouth.
  { re: /윗입술|上唇|口上|うわくちびる|upper ?lip/i, target: "mouth_upper" },
  { re: /아랫입술|下唇|口下|したくちびる|lower ?lip/i, target: "mouth_lower" },
  { re: /입안|입 ?속|口内|口の中|口差分.*開き|口腔|혀|舌|tongue|윗니|아랫니|이빨|치아|歯|teeth|tooth|inner ?mouth|mouth ?inner/i, target: "mouth_inner" },
  { re: new RegExp(`${WORD("입")}|^口$|^くち$|^mouth$`, "i"), target: "mouth_all", note: "입 전체 한 장" },
  // Face.
  { re: new RegExp(`${WORD("코")}|鼻|はな|\\bnose`, "i"), target: "face_detail" },
  { re: /홍조|볼터치|頬|ほお|チーク|照れ|blush|cheek/i, target: "face" },
  { re: new RegExp(`${WORD("귀")}|耳|みみ|\\bears?\\b`, "i"), target: "face" },
  { re: /얼굴|顔|かお|\bface\b|윤곽|輪郭/i, target: "face" },
  // Hair.
  { re: /앞머리|前髪|まえがみ|front ?hair|bangs?\b|fringe|더듬이|アホ毛|あほ毛|ahoge|아호게/i, target: "hair_front" },
  { re: /옆머리|横髪|よこがみ|サイド|もみあげ|生え際|side ?hair|sidelocks?|触覚/i, target: "hair_side_{S}" },
  { re: /뒷머리|後ろ髪|後髪|うしろがみ|back ?hair|ポニー|テール|포니|ponytail|트윈테일|ツインテ|twin ?tail|おさげ|땋은/i, target: "hair_back" },
  // Neck / body / clothes.
  { re: /리본|ribbon|リボン|넥타이|ネクタイ|necktie|neckwear|스카프|スカーフ|scarf|neckerchief|インナー|타이$/i, target: "clothes_inner" },
  { re: new RegExp(`${WORD("목")}|首|くび|\\bneck\\b`, "i"), target: "neck" },
  { re: /피부|맨살|素肌|脚|足|\bskin\b|bare ?body/i, target: "body" },
  { re: new RegExp(`${WORD("손")}|${WORD("팔")}|手袋|手|腕|\\bhands?\\b|\\barms?\\b|handwear|glove|장갑`, "i"), target: "hands" },
  { re: /치마|스커트|スカート|skirt|바지|ズボン|pants|trousers|bottomwear/i, target: "clothes_bottom" },
  { re: /옷|의상|몸통|상의|셔츠|服|衣装|制服|スーツ|シャツ|上着|胴|肩|카라|칼라|collar|襟|えり|topwear|clothes|clothing|shirt|jacket|coat|uniform|dress|소매|袖|sleeve|torso|body/i, target: "clothes" },
];

/** Generic names that only make sense with their group (highlight, shadow, line, colour, base). */
const GENERIC_RE =
  /^(?:하이라이트|ハイライト|highlight|hl|그림자|影|かげ|shadow|선화?|線画?|line ?art|lines?|색|채색|塗り|color|colour|베이스|base|기본|광택|reflection)(?:$|[\s_\-\d<>#.()])/i;
const EYE_CONTEXT_HIGHLIGHT_RE = /하이라이트|ハイライト|highlight|\bhl\b|(?<![a-z])hi(?![a-z])|반사|光/i;
const EYE_CONTEXT_RE = /(?:^|[^가-힣])눈(?!썹)|目|瞳|\beyes?\b/i;

function stripSide(name: string) {
  return name.replace(/[<>]/g, " ").trim();
}

function matchRule(name: string): Rule | null {
  const n = stripSide(name);
  for (const r of NAME_RULES) if (r.re.test(n)) return r;
  return null;
}

function hairNumber(id: string, groupIndex: number) {
  return groupIndex <= 1 ? id : `${id}_${groupIndex}`;
}

/** Character side of a point at PSD x (AGENTS.md 1절: L = screen right). */
export function sideOf(x: number, midlineX: number): "L" | "R" {
  return x > midlineX ? "L" : "R";
}

/** Fraction of a layer's alpha mass on each side of the midline (PSD resolution). */
export function sideMass(psd: ParsedPsd, path: string, midlineX: number) {
  const px = psd.pixels.get(path);
  let left = 0,
    right = 0;
  if (!px) return { L: 0, R: 0 };
  for (let y = 0; y < px.height; y++) {
    for (let x = 0; x < px.width; x++) {
      const a = px.rgba[(y * px.width + x) * 4 + 3];
      if (!a) continue;
      if (px.left + x + 0.5 > midlineX) left += a;
      else right += a;
    }
  }
  const t = left + right || 1;
  return { L: left / t, R: right / t };
}

/** Below this share of alpha mass on the minor side, a layer belongs to one side. */
export const SPLIT_MINOR_SHARE = 0.15;

function resolveSide(
  psd: ParsedPsd,
  node: PsdLayerNode,
  template: string,
  midlineX: number,
): { target: string; split: boolean } {
  if (!template.includes("{S}")) return { target: template, split: false };
  const m = sideMass(psd, node.path, midlineX);
  if (Math.min(m.L, m.R) > SPLIT_MINOR_SHARE) return { target: template, split: true };
  return { target: template.replace("{S}", m.L >= m.R ? "L" : "R"), split: false };
}

/** Target for a layer the user assigned `target` to: a `{S}` template resolves to the side holding
 * the layer's pixels, and stays a split template only when the layer really spans both sides. */
export function resolveLayerTarget(psd: ParsedPsd, path: string, target: string | null, midlineX: number) {
  if (!target) return null;
  const node = psd.layers.find((n) => n.path === path);
  if (!node) return target;
  return resolveSide(psd, node, target, midlineX).target;
}

function estimateMidline(
  psd: ParsedPsd,
  classes: Map<string, string | null>,
): { x: number; source: MappingSuggestion["midlineSource"] } {
  if (psd.seeThrough) return estimateSeeThroughMidline(psd, classes);
  const usable = (n: PsdLayerNode) => !n.effectiveHidden && !n.guide && n.alphaSum > 0;
  const faces = psd.layers.filter(
    (n) => usable(n) && classes.get(n.path) === "face" && !/귀|耳|ear/i.test(n.name),
  );
  if (faces.length) {
    const best = faces.reduce((a, b) => (b.alphaSum > a.alphaSum ? b : a));
    return { x: best.centroidX, source: "face" };
  }
  const irises = psd.layers.filter(
    (n) => usable(n) && (classes.get(n.path) ?? "").includes("_iris"),
  );
  if (irises.length) {
    let s = 0,
      sx = 0;
    for (const n of irises) {
      s += n.alphaSum;
      sx += n.alphaSum * n.centroidX;
    }
    if (s > 0) return { x: sx / s, source: "iris" };
  }
  const all = psd.layers.filter(usable);
  let s = 0,
    sx = 0;
  for (const n of all) {
    s += n.alphaSum;
    sx += n.alphaSum * n.centroidX;
  }
  if (s > 0) return { x: sx / s, source: "composite" };
  return { x: psd.width / 2, source: "canvas" };
}

/** Effective blend mode of a pixel layer for handling (own, else the group's non-normal one). */
export function effectiveBlend(node: PsdLayerNode): string {
  if (node.blendMode !== "normal" && node.blendMode !== "pass through") return node.blendMode;
  return node.groupBlendMode ?? "normal";
}

export function isFoldable(mode: string): mode is FoldableBlendMode {
  return (FOLDABLE_BLEND_MODES as readonly string[]).includes(mode);
}

/**
 * Proposes a mapping for every pixel layer. Suggestions come from (in order) the See-through tag
 * table, the layer's own name, then its nearest group whose name matches a rule (for generic
 * layer names such as "선", "影", "highlight"). Hair layers of the same class in different groups
 * get numbered ids (`hair_back`, `hair_back_2`, …) so they can move independently; within one
 * group they merge into one part.
 */
export function suggestMapping(psd: ParsedPsd): MappingSuggestion {
  const byPath = new Map(psd.nodes.map((n) => [n.path, n]));
  const classes = new Map<string, string | null>();
  const sources = new Map<string, MappingSource>();
  const notes = new Map<string, string>();
  const groupOf = new Map<string, string | null>();
  for (const node of psd.layers) {
    let target: string | null = null;
    let source: MappingSource = "none";
    let note: string | undefined;
    let matchedGroup: string | null = null;
    const tag = normSeeThroughTag(node.name);
    const exact = exactRule(node);
    if (exact) {
      target = exact;
      source = "name";
      matchedGroup = node.parentPath;
    } else if (psd.seeThrough && tag in SEE_THROUGH_TAGS) {
      target = SEE_THROUGH_TAGS[tag];
      source = "seethrough";
      if (tag === "eyelash") note = "속눈썹: 좌우 + 위/아래 눈꺼풀 자동 분리";
    } else {
      const own = matchRule(node.name);
      const generic = GENERIC_RE.test(stripSide(node.name));
      if (own && !generic) {
        target = own.target;
        note = own.note;
        source = own.target ? "name" : "none";
        matchedGroup = node.parentPath;
      } else {
        // Eye highlight: "눈 하이라이트", or "highlight" inside an eye group.
        const ancestors: PsdLayerNode[] = [];
        for (let p = node.parentPath; p; p = byPath.get(p)?.parentPath ?? null) {
          const g = byPath.get(p);
          if (g) ancestors.push(g);
        }
        const eyeCtx =
          EYE_CONTEXT_RE.test(node.name) || ancestors.some((g) => EYE_CONTEXT_RE.test(g.name));
        if (EYE_CONTEXT_HIGHLIGHT_RE.test(node.name) && eyeCtx) {
          target = "eye{S}_iris";
          source = "name";
          note = "눈 하이라이트 → 홍채";
        } else {
          for (const g of ancestors) {
            const r = matchRule(g.name);
            if (r) {
              target = r.target;
              note = r.note;
              source = r.target ? "group" : "none";
              matchedGroup = g.path;
              break;
            }
          }
          if (!target && own) {
            target = own.target;
            note = own.note;
            source = own.target ? "name" : "none";
          }
        }
      }
    }
    classes.set(node.path, target);
    sources.set(node.path, source);
    if (note) notes.set(node.path, note);
    groupOf.set(node.path, matchedGroup ?? node.parentPath);
  }
  const mid = estimateMidline(psd, classes);
  // Hair numbering: same hair class in a different group gets the next number.
  const hairGroups = new Map<string, string[]>();
  const mappings: LayerMapping[] = [];
  const warnings: MappingWarning[] = [];
  for (const node of psd.layers) {
    let target = classes.get(node.path) ?? null;
    const source = sources.get(node.path) ?? "none";
    let note = notes.get(node.path);
    let include = true;
    // A guide layer is not artwork: no part suggestion even when its group name matches a rule.
    if (node.guide) target = null;
    if (node.alphaSum <= 0) {
      include = false;
      note = "빈 레이어";
    } else if (!node.guide && exactRule(node) && isStateLayer(node, target)) {
      note = `${node.effectiveHidden ? "숨김 상태" : "표정"} 레이어 · 라이브 팩의 눈웃음·감은 눈·반짝 눈·벌린 입에 사용`;
    } else if (node.effectiveHidden) {
      include = false;
      note = node.guide ? "숨김 · 가이드 레이어" : "숨김 레이어";
    } else if (node.guide) {
      include = false;
      note = "가이드 레이어";
    }
    if (target) {
      const r = resolveSide(psd, node, target, mid.x);
      target = r.target;
      if (r.split)
        warnings.push({
          path: node.path,
          kind: "split",
          message: `${node.name}: 좌우가 한 레이어 → 연결 요소로 L/R 분리 제안`,
        });
    }
    if (target && /^hair_(front|back|side_[LR])$/.test(target) && source !== "seethrough") {
      const key = target;
      const g = groupOf.get(node.path) ?? "";
      const list = hairGroups.get(key) ?? [];
      if (include && !list.includes(g)) list.push(g);
      hairGroups.set(key, list);
      const idx = list.indexOf(g) + 1;
      if (idx > 0) target = hairNumber(target, idx);
    }
    const m: LayerMapping = { path: node.path, target, include, source };
    if (source === "seethrough" && normSeeThroughTag(node.name) === "eyelash" && target === "eye{S}_upper") {
      m.lashSplit = true;
    }
    if (note) m.note = note;
    const blend = effectiveBlend(node);
    if (blend !== "normal") {
      m.blend = isFoldable(blend) ? "fold" : "normal";
      if (!isFoldable(blend)) {
        m.include = false;
        m.note = `${blend} 블렌드: 파츠 안에서 재현 불가 → 기본 제외`;
      }
      if (include)
        warnings.push({
          path: node.path,
          kind: "blend",
          message: isFoldable(blend)
            ? `${node.name}: ${blend} 블렌드 — 파츠 안에서 아래 레이어에 ${blend}로 접어 넣습니다(리그 출력은 normal 한 장).`
            : `${node.name}: ${blend} 블렌드 — 그대로 재현할 수 없어 기본 제외. 포함하면 normal로 합성됩니다.`,
        });
    }
    if (node.clipping && node.clipBase) {
      const base = byPath.get(node.clipBase);
      // Art clipped onto a layer that is not in the resting picture has nothing to show on.
      const gone = base && (base.effectiveHidden ? "숨김" : isExpressionName(base.name) ? "표정 레이어" : "");
      if (base && gone && !node.effectiveHidden && !isStateLayer(node, m.target)) {
        m.include = false;
        m.note = `클리핑 기준 레이어가 ${gone}`;
        warnings.push({
          path: node.path,
          kind: "clip-base-hidden",
          message: `${node.name}: 클리핑 기준(${base.name})이 ${gone === "숨김" ? "숨김이라" : "표정 레이어라"} 제외`,
        });
      }
    }
    if (!m.target && m.include) m.note = m.note ?? "미지정: 파츠를 골라 주세요";
    mappings.push(m);
  }
  warnings.push(...detectVariantGroups(psd, mappings));
  warnings.push(...drawOrderWarnings(psd, mappings));
  const seeThroughOrder = psd.seeThrough
    ? correctSeeThroughDrawOrder(rawPartOrder(psd, mappings))
    : undefined;
  return {
    mappings,
    midlineX: mid.x,
    midlineSource: mid.source,
    warnings,
    ...(seeThroughOrder ? { seeThroughOrder } : {}),
  };
}

const VARIANT_ELIGIBLE_ROLES = new Set<PartRole>([
  "hands",
  "clothes",
  "accessory",
  "hat",
  "body",
]);

interface ParsedVariantToken {
  stem: string;
  stemKey: string;
  variant: string;
  side: string;
  kind: "alpha" | "num";
}

function parseVariantToken(name: string, allowDigit: boolean): ParsedVariantToken | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  let body = trimmed;
  let side = "";
  const sepSide = /(?:[_\-\s]+([LR])|[_\-\s]*(左|右|[<>]))$/.exec(trimmed);
  if (sepSide) {
    side = sepSide[1] ?? sepSide[2] ?? "";
    body = trimmed.slice(0, sepSide.index).trim();
  } else {
    const attachedSide = /(?<=[^A-Z_\-\s])([LR])$/.exec(trimmed);
    if (attachedSide) {
      side = attachedSide[1];
      body = trimmed.slice(0, attachedSide.index).trim();
    }
  }
  if (!body) return null;

  // Exclude L and R from letter variants so L/R limbs/eyes are never flagged as variants.
  let rawStem: string | null = null;
  let variant: string | null = null;
  let kind: "alpha" | "num" | null = null;

  const sepAlpha = /^(.+?)[_\-\s]+([A-KM-QS-Z])$/.exec(body);
  if (sepAlpha) {
    rawStem = sepAlpha[1];
    variant = sepAlpha[2];
    kind = "alpha";
  } else {
    const attAlpha = /^(.*?[^A-Z_\-\s])([A-KM-QS-Z])$/.exec(body);
    if (attAlpha) {
      rawStem = attAlpha[1];
      variant = attAlpha[2];
      kind = "alpha";
    } else if (allowDigit) {
      const sepNum = /^(.+?)[_\-\s]+([1-9])$/.exec(body);
      if (sepNum) {
        rawStem = sepNum[1];
        variant = sepNum[2];
        kind = "num";
      } else {
        const attNum = /^(.*?[^\d_\-\s])([1-9])$/.exec(body);
        if (attNum) {
          rawStem = attNum[1];
          variant = attNum[2];
          kind = "num";
        }
      }
    }
  }
  if (!rawStem || !variant || !kind) return null;

  const stripped = rawStem.replace(/\s*[（(][^）)]*[）)]\s*$/, "").trim();
  const stem = stripped.length > 0 ? stripped : rawStem.trim();
  if (!stem) return null;
  return {
    stem,
    stemKey: stem.replace(/\s+/g, " ").toLowerCase(),
    variant,
    side,
    kind,
  };
}

/**
 * Detects alternate variant sibling folders (e.g. `腕A`/`腕B`, `Arm 1`/`Arm 2`) and flat sibling
 * letter-variant layers (e.g. `手A_R`/`手B_R`/`手（振り）B_R`), keeping the first variant
 * included and excluding 2nd+ variants by default while guarding against L/R pairs.
 */
export function detectVariantGroups(psd: ParsedPsd, mappings: LayerMapping[]): MappingWarning[] {
  const mapByPath = new Map(mappings.map((m) => [m.path, m]));
  const warnings: MappingWarning[] = [];
  const excludedGroups = new Set<string>();
  const hasExcludedAncestor = (path: string) => {
    for (const g of excludedGroups) {
      if (path.startsWith(`${g}/`)) return true;
    }
    return false;
  };

  // Pass 1: sibling variant folders (`isGroup === true`), shallowest depth first.
  const groupsByParent = new Map<string | null, PsdLayerNode[]>();
  const sortedGroups = psd.nodes
    .filter((n) => n.isGroup && !n.effectiveHidden && !n.guide)
    .sort((a, b) => a.depth - b.depth);
  for (const g of sortedGroups) {
    const list = groupsByParent.get(g.parentPath) ?? [];
    list.push(g);
    groupsByParent.set(g.parentPath, list);
  }

  for (const siblings of groupsByParent.values()) {
    interface GroupCandidate {
      group: PsdLayerNode;
      parsed: ParsedVariantToken;
      descLayers: PsdLayerNode[];
      targets: Set<string>;
      primaryTarget: string;
    }
    const buckets = new Map<string, GroupCandidate[]>();
    for (const group of siblings) {
      if (hasExcludedAncestor(group.path)) continue;
      const parsed = parseVariantToken(group.name, true);
      if (!parsed) continue;
      const prefix = `${group.path}/`;
      const descLayers = psd.layers.filter((l) => {
        if (!l.path.startsWith(prefix) || l.effectiveHidden || l.guide) return false;
        const m = mapByPath.get(l.path);
        return Boolean(m?.include && m.target);
      });
      if (!descLayers.length) continue;

      const targetAlpha = new Map<string, number>();
      let allEligible = true;
      for (const l of descLayers) {
        const t = mapByPath.get(l.path)!.target!;
        for (const concrete of expandTarget(t)) {
          if (!VARIANT_ELIGIBLE_ROLES.has(inferPartRole(concrete))) {
            allEligible = false;
            break;
          }
          targetAlpha.set(concrete, (targetAlpha.get(concrete) ?? 0) + l.alphaSum);
        }
        if (!allEligible) break;
      }
      if (!allEligible || targetAlpha.size === 0) continue;

      let primaryTarget = "";
      let bestAlpha = -1;
      for (const [t, a] of targetAlpha) {
        if (a > bestAlpha) {
          bestAlpha = a;
          primaryTarget = t;
        }
      }
      const key = `${parsed.stemKey}\0${parsed.side}\0${parsed.kind}`;
      const list = buckets.get(key) ?? [];
      list.push({
        group,
        parsed,
        descLayers,
        targets: new Set(targetAlpha.keys()),
        primaryTarget,
      });
      buckets.set(key, list);
    }

    for (const cands of buckets.values()) {
      // Partition into connected clusters that share at least one mapped target.
      const visited = new Array<boolean>(cands.length).fill(false);
      for (let i = 0; i < cands.length; i++) {
        if (visited[i]) continue;
        const cluster: GroupCandidate[] = [cands[i]];
        const clusterTargets = new Set(cands[i].targets);
        visited[i] = true;
        let expanded = true;
        while (expanded) {
          expanded = false;
          for (let j = 0; j < cands.length; j++) {
            if (visited[j]) continue;
            if ([...cands[j].targets].some((t) => clusterTargets.has(t))) {
              visited[j] = true;
              cluster.push(cands[j]);
              for (const t of cands[j].targets) clusterTargets.add(t);
              expanded = true;
            }
          }
        }
        const variants = [...new Set(cluster.map((c) => c.parsed.variant))].sort((a, b) =>
          a.localeCompare(b, "en", { numeric: true }),
        );
        if (variants.length < 2) continue;
        const keepVariant = variants[0];
        const kept = cluster.find((c) => c.parsed.variant === keepVariant)!;
        for (const c of cluster) {
          if (c.parsed.variant === keepVariant) continue;
          excludedGroups.add(c.group.path);
          for (const l of c.descLayers) {
            const m = mapByPath.get(l.path)!;
            m.include = false;
            m.note = `대체 변형 그룹(${c.group.name}) — 기본 제외(필요 시 체크)`;
          }
          warnings.push({
            path: c.group.path,
            kind: "variant",
            message: `${c.group.name}: 대체 변형 그룹(${kept.group.name} 유지) — 기본 제외(필요 시 체크)`,
          });
        }
      }
    }
  }

  // Pass 2: flat sibling letter-variant pixel layers (digit suffixes excluded to protect numbered parts).
  const layersByParent = new Map<string | null, PsdLayerNode[]>();
  for (const node of psd.layers) {
    if (node.effectiveHidden || node.guide || hasExcludedAncestor(node.path)) continue;
    const m = mapByPath.get(node.path);
    if (!m?.include || !m.target) continue;
    const list = layersByParent.get(node.parentPath) ?? [];
    list.push(node);
    layersByParent.set(node.parentPath, list);
  }

  for (const siblings of layersByParent.values()) {
    interface LayerCandidate {
      node: PsdLayerNode;
      mapping: LayerMapping;
      parsed: ParsedVariantToken;
    }
    const buckets = new Map<string, LayerCandidate[]>();
    for (const node of siblings) {
      const m = mapByPath.get(node.path)!;
      if (!m.target) continue;
      const concrete = expandTarget(m.target);
      if (!concrete.every((id) => VARIANT_ELIGIBLE_ROLES.has(inferPartRole(id)))) continue;
      const parsed = parseVariantToken(node.name, false);
      if (!parsed) continue;
      const key = `${parsed.stemKey}\0${parsed.side}\0${m.target}`;
      const list = buckets.get(key) ?? [];
      list.push({ node, mapping: m, parsed });
      buckets.set(key, list);
    }

    for (const list of buckets.values()) {
      const variants = [...new Set(list.map((c) => c.parsed.variant))].sort((a, b) =>
        a.localeCompare(b, "en", { numeric: true }),
      );
      if (variants.length < 2) continue;
      const keepVariant = variants[0];
      const kept = list.find((c) => c.parsed.variant === keepVariant)!;
      for (const c of list) {
        if (c.parsed.variant === keepVariant) continue;
        c.mapping.include = false;
        c.mapping.note = `대체 변형 그룹(${c.node.name}) — 기본 제외(필요 시 체크)`;
        warnings.push({
          path: c.node.path,
          kind: "variant",
          message: `${c.node.name}: 대체 변형(${kept.node.name} 유지) — 기본 제외(필요 시 체크)`,
        });
      }
    }
  }

  return warnings;
}

/** Bottom → top part order implied by `mappings` (without building pixels). */
export function rawPartOrder(psd: ParsedPsd, mappings: readonly LayerMapping[]): string[] {
  const pos = new Map<string, number>();
  psd.layers.forEach((n, i) => {
    const m = mappings[i];
    if (!m?.include || !m.target) return;
    for (const id of expandTarget(m.target)) {
      pos.set(id, Math.max(pos.get(id) ?? -1, n.order));
    }
  });
  return [...pos.entries()]
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .map(([id]) => id);
}

/** Face features drawn below the face, or an eye white above its iris (See-through depth order
 * defects, V2 report). The PSD order is kept; the user is told. */
function drawOrderWarnings(psd: ParsedPsd, mappings: LayerMapping[]): MappingWarning[] {
  const out: MappingWarning[] = [];
  const pos = new Map<string, number>();
  let faceOrder = -1;
  let faceBestAlpha = -1;
  psd.layers.forEach((n, i) => {
    const m = mappings[i];
    if (!m.include || !m.target || isStateLayer(n, m.target)) return;
    for (const id of expandTarget(m.target)) {
      pos.set(id, Math.max(pos.get(id) ?? -1, n.order));
      if (id === "face" && n.alphaSum > faceBestAlpha) {
        faceBestAlpha = n.alphaSum;
        faceOrder = n.order;
      }
    }
  });
  if (faceOrder >= 0) {
    for (const [id, o] of pos) {
      if (o < faceOrder && /^(eye|brow|mouth|acc_glasses|face_detail)/.test(id))
        out.push({
          path: id,
          kind: "draw-order",
          message: `${id}가 얼굴보다 아래에 있어 가려질 수 있습니다(PSD 순서 유지).`,
        });
    }
  }
  for (const s of ["L", "R"]) {
    const w = pos.get(`eye${s}_white`),
      i = pos.get(`eye${s}_iris`);
    if (w !== undefined && i !== undefined && w > i)
      out.push({
        path: `eye${s}_white`,
        kind: "draw-order",
        message: `eye${s}_white가 홍채 위에 있습니다(PSD 순서 유지).`,
      });
  }
  return out;
}

/** Concrete part ids a mapping target produces (`{S}` → both sides). */
export function expandTarget(target: string): string[] {
  return target.includes("{S}") ? [target.replace("{S}", "L"), target.replace("{S}", "R")] : [target];
}

/** Part ids offered in the mapping UI: the 18 defaults, then extras. */
export function mappingTargetOptions(extra: readonly string[] = []): string[] {
  const base = [
    ...DEFAULT_IDS,
    "hair_side_L",
    "hair_side_R",
    "face_detail",
    "clothes_inner",
    "hat",
    "acc_glasses",
    "hands",
    "mouth_all",
    // Finer layers the live engine can use (closed eyes, mouth pieces, small details)
    "eyeL_highlight_main",
    "eyeR_highlight_main",
    "eyeL_highlight_sub",
    "eyeR_highlight_sub",
    "eyeL_starry",
    "eyeR_starry",
    "eyeL_closed",
    "eyeR_closed",
    "eyeL_crease",
    "eyeR_crease",
    "mouth_tongue",
    "mouth_teeth",
    "mouth_closed",
    "mouth_pout",
    "mouth_lip_open",
    "arm_L",
    "arm_R",
    "hair_back_low",
    "hat_back",
    "clothes_collar_front",
    "ear_L",
    "ear_R",
    "nose",
    "blush",
    "neck_shadow",
    "collar_back",
    "ahoge",
    "skirt",
    "ribbon",
    "strap",
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [...base, ...extra]) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Default part ids with no included layer (shown as "없음", never auto-synthesized). */
export function missingDefaultParts(mappings: readonly LayerMapping[]): string[] {
  const have = new Set<string>();
  for (const m of mappings) if (m.include && m.target) for (const id of expandTarget(m.target)) have.add(id);
  if (have.has("mouth_all")) for (const id of ["mouth_inner", "mouth_lower", "mouth_upper"]) have.add(id);
  // Clothes, sleeves or an inner body layer are the body; saying it is missing would be wrong.
  if (
    [...have].some((id) => /^(clothes(_inner)?|arm_[LR])$/.test(id)) ||
    mappings.some((m) => m.include && /(^|\/)body_inner$/.test(m.path))
  )
    have.add("body");
  return DEFAULT_IDS.filter((id) => !have.has(id));
}
