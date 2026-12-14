/** What makes a pack unusable (errors) or visibly limited (warnings). Messages are shown to users. */
import type { Project } from "../types";

export interface EnginePackIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  partId?: string;
}

const error = (code: string, message: string): EnginePackIssue => ({ severity: "error", code, message });
const warning = (code: string, message: string, partId?: string): EnginePackIssue => ({
  severity: "warning",
  code,
  message,
  ...(partId ? { partId } : {}),
});

export function landmarkIssues(project: Pick<Project, "landmarks" | "landmarkProvenance">): EnginePackIssue[] {
  const lm = project.landmarks;
  const ids = ["eyeL", "eyeR", "mouth", "chin", "crown"] as const;
  if (!lm || ids.some((id) => !Number.isFinite(lm[id]?.x) || !Number.isFinite(lm[id]?.y)))
    return [error("no_landmarks", "얼굴 기준점이 없습니다. 눈·입·턱·정수리를 먼저 지정하세요.")];
  if (project.landmarkProvenance && ids.every((id) => project.landmarkProvenance![id] === "estimated"))
    return [warning("estimated_landmarks", "얼굴 기준점이 임시 위치입니다. 얼굴 분석 후 내보내야 고개와 눈이 제자리에서 움직입니다.")];
  return [];
}

export interface LayerFacts {
  /** Engine ids of the exported layers. */
  ids: ReadonlySet<string>;
  /** False when no part is a mouth: that is reported on its own, not as a missing interior. */
  hasMouth?: boolean;
  hasNeckOrBody: boolean;
}

export function layerIssues({ ids, hasNeckOrBody, hasMouth = true }: LayerFacts): EnginePackIssue[] {
  if (!ids.size) return [error("no_visible_parts", "내보낼 수 있는 파츠가 없습니다. 파츠를 만들거나 표시하세요.")];
  const issues: EnginePackIssue[] = [];
  if (!ids.has("face_base")) issues.push(error("no_face", "얼굴 파츠가 없습니다. 얼굴 파츠가 있어야 고개가 움직입니다."));
  const open = ["L", "R"].filter((s) => !ids.has(`eye_${s}_closed`));
  if (open.length)
    issues.push(
      warning("no_closed_eyes", `감은 눈 그림이 없습니다(${open.join(", ")}). 속눈썹을 내려서 눈을 감습니다.`),
    );
  if (hasMouth && !ids.has("mouth_cavity") && !ids.has("mouth_lip_open"))
    issues.push(warning("no_mouth_interior", "입안 그림이 없어 입이 벌어지지 않습니다. 입안 파츠나 벌린 입 모양을 추가하세요."));
  if (!hasNeckOrBody) issues.push(warning("no_neck_body", "목·몸통 파츠가 없어 머리와 몸이 떨어져 보일 수 있습니다."));
  return issues;
}

export function blendIssue(partId: string, name: string, mode: string): EnginePackIssue {
  return warning("unsupported_blend", `${name}: ${mode === "multiply" ? "곱하기" : "가산"} 합성은 엔진이 지원하지 않아 일반 합성으로 보입니다.`, partId);
}

export function unmappedIssue(partId: string, name: string): EnginePackIssue {
  return warning("unmapped_part", `${name}: 대응하는 엔진 파츠가 없어 머리 또는 몸을 따라 움직이기만 합니다.`, partId);
}

export function singleLayerEyeIssue(partId: string): EnginePackIssue {
  return warning("single_layer_eye", "눈이 한 장이라 깜빡임과 시선 이동이 제한됩니다. 흰자·홍채·눈꺼풀을 나누세요.", partId);
}

export function missingEyeWhiteIssue(sides: string[]): EnginePackIssue {
  return warning(
    "no_eye_white",
    `눈 흰자 파츠가 없습니다(${sides.join(", ")}). 눈 아래 얼굴색으로 눈 윤곽을 대신 만들었습니다. 감은 눈을 확인하고 흰자 파츠를 추가하세요.`,
  );
}

export function mouthInFaceIssue(): EnginePackIssue {
  return warning(
    "mouth_in_face",
    "입 파츠가 없습니다(입이 얼굴에 그려져 있음). 입은 움직이지 않습니다. 입을 별도 레이어로 분리하세요.",
  );
}

export function faceTurnIssue(): EnginePackIssue {
  return warning(
    "no_face_turn",
    "눈과 턱의 위치가 얼굴 모양이 아니어서 고개 입체 회전을 껐습니다. 얼굴 기준점을 다시 지정하세요.",
  );
}

export function softTurnIssue(reason: string): EnginePackIssue {
  return warning("soft_head_turn", reason);
}

export function noSmileDrawingIssue(fromLash: boolean): EnginePackIssue {
  const stand = fromLash ? "원래 속눈썹을 내려 감은 눈으로 보여 줍니다" : "감은 눈 그림을 씁니다";
  return warning(
    "no_smile_drawing",
    `눈웃음 그림이 없어, 웃을 때는 ${stand}. PSD에 숨긴 레이어 ‘눈웃음 L’, ‘눈웃음 R’을 그려 넣으면 그 그림을 씁니다.`,
  );
}

export function staticMouthIssue(): EnginePackIssue {
  return warning("static_mouth", "벌린 입 그림이 없어 다문 입을 고정으로 넣었습니다.");
}
