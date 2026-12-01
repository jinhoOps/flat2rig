import {
  type FillLines,
  type FillRegion,
  type FillSynth,
  type PartProvenance,
  type TemplateStyleSelection,
} from "../types";

export const ROLE_LABELS: Record<string, string> = {
  face_detector: "얼굴 검출 (YOLOv3)",
  landmark_28: "28점 랜드마크 (HRNetV2)",
  background: "배경 분리 (U2NetP)",
  part_encoder: "파츠 인코더 (MobileSAM)",
  part_decoder: "파츠 디코더 (MobileSAM)",
};

export function partProvenanceLabel(p?: PartProvenance): string {
  if (p === "model") return "모델";
  if (p === "prompted") return "프롬프트";
  if (p === "manual") return "수동";
  return "기하";
}

export function diagnosticLabel(d: string): string {
  if (d === "empty") return "공백";
  if (d === "lr_swapped") return "좌우반전";
  if (d === "low_confidence") return "저신뢰";
  if (d.startsWith("fragmented")) return "파편화";
  if (d.startsWith("background_leak")) return "배경누출";
  return d;
}

export const TEMPLATE_FEATURE_KEYS: readonly (keyof TemplateStyleSelection)[] = [
  "faceStyle",
  "hairFrontStyle",
  "hairSideStyle",
  "hairBackStyle",
  "eyeStyle",
  "mouthStyle",
  "clothesStyle",
];

export function countStyleOverrides(sel?: TemplateStyleSelection): number {
  if (!sel) return 0;
  return TEMPLATE_FEATURE_KEYS.filter((k) => sel[k] && sel[k] !== "auto").length;
}

export type AppTab = "prepare" | "expressions" | "adjust" | "play" | "advanced";

/** T9: region type label (absent = unclassified, e.g. browser diffusion draft or pre-T9 project). */
export function fillRegionLabel(r?: FillRegion): string {
  switch (r) {
    case "flat_cel":
      return "평면/셀";
    case "line":
      return "선화";
    case "texture":
      return "질감";
    case "semantic":
      return "구조(의미)";
    default:
      return "미분류";
  }
}

/** T15: hidden line layer label (absent = unknown, saved before T15). */
export function fillLinesLabel(l?: FillLines): string {
  switch (l) {
    case "extended":
      return "선화 연장(획·숨은 윤곽선, 노출 깊이 안)";
    case "none":
      return "선화 없음(색 레이어만)";
    default:
      return "알 수 없음(T15 이전 결과)";
  }
}

/** T9: hidden-colour synthesis label; the browser fallback is a lower-quality diffusion draft. */
export function fillSynthLabel(s?: FillSynth): string {
  switch (s) {
    case "palette_levelset":
      return "팔레트 레벨셋(셀 경계 연장)";
    case "local_field":
      return "내측 시드 국소 필드";
    case "class_field":
      return "부위 공용 국소 필드";
    case "procedural":
      return "부위 전용 합성(눈·입·눈썹)";
    case "diffusion":
      return "확산 초안(브라우저/저품질, 유형 미분류)";
    case "none":
      return "숨은 영역 없음";
    default:
      return "알 수 없음(T9 이전 결과)";
  }
}
