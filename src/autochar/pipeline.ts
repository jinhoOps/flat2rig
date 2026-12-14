/** One front picture → a finished character: parts, a project for the pack exporter, a PSD and a check. */
import type { Project } from "../types";
import { assemble, type Assembly } from "./assemble";
import { drawLayers, type DrawingResult } from "./draw";
import { prepareFigure, splitHead, type Prepared } from "./prepare";
import { buildProject, psdBytes } from "./project";
import type { DrawingName } from "./prompts";
import type { Raster } from "./raster";
import { CHECK_TURN, restDifference, selfCheck, tears, turnSigns, type RestDifference, type Finding } from "./selfcheck";
import { TURN } from "./pack";
import type { AutoDeps } from "./types";

export interface Character {
  prepared: Prepared;
  drawings: DrawingResult;
  assembly: Assembly;
  project: Project;
  psd: Uint8Array;
  findings: Finding[];
  /** How far the assembled rest pose is from the master. */
  rest: RestDifference;
  /** Head turn strength the exported pack is capped at. */
  turn: number;
}

export interface Progress {
  figure?: (image: Raster) => void;
  split?: (tag: string, image: Raster) => void;
  drawing?: (name: DrawingName, image: Raster) => void;
}

export async function buildCharacter(given: AutoDeps, input: Raster, name: string, progress: Progress = {}): Promise<Character> {
  const deps = retrying(given);
  deps.log?.("1/4 인물 따내기와 얼굴 찾기");
  const found = await prepareFigure(deps, input);
  progress.figure?.(found.figure);
  deps.log?.("2/4 보이는 파츠 나누기");
  const split = await splitHead(deps, found.figure, found.crops.head);
  for (const [tag, image] of split) progress.split?.(tag, image);
  const prepared: Prepared = { ...found, split };
  deps.log?.("3/4 가려진 곳까지 통째로 그리기");
  const drawings = await drawLayers(deps, prepared, progress.drawing);
  deps.log?.("4/4 조립과 점검");
  const { body, bare } = drawings.images;
  if (!body || !bare) throw new Error("필요한 그림을 만들지 못했습니다.");
  const ok = (n: DrawingName) => (drawings.choices[n]?.faults.length ? undefined : drawings.images[n]);
  const assembly = assemble({
    figure: prepared.figure,
    face: prepared.face,
    split,
    drawings: { body, bare, rear: ok("rear"), torso: ok("torso"), arms: ok("arms"), closed: drawings.images.closed },
  });
  for (const [drawing, choice] of Object.entries(drawings.choices))
    if (choice.faults.length) assembly.notes.push(`${DRAWING_NAMES[drawing as DrawingName]}: ${choice.faults.join(", ")}. 다른 후보를 골라야 합니다.`);
  const { width, height } = prepared.figure;
  const rest = restDifference(assembly.layers, prepared.figure, prepared.face);
  const findings = selfCheck(assembly.layers, prepared.face, assembly.notes);
  const worst = rest.worst && rest.worst.area > 0.02 ? `, 가장 다른 곳은 ${rest.worst.place}` : "";
  findings.push({ level: rest.mean > 1 ? "warning" : "ok", text: `정지 화면과 원본의 평균 색 차이 ${rest.mean}${worst}`, value: rest.mean });
  const torn = [CHECK_TURN, -CHECK_TURN].some((turn) => tears(turnSigns(assembly.layers, prepared.face, turn)));
  if (torn) findings.push({ level: "warning", text: "틈이 보일 수 있어 고개를 약하게 돌리도록 저장합니다." });
  const project = buildProject(name, prepared.face, assembly.layers, width, height);
  if (torn) project.engineExport = { ...project.engineExport, headTurn: "soft" };
  return {
    turn: torn ? TURN.soft : TURN.full,
    rest,
    prepared,
    drawings,
    assembly,
    project,
    psd: psdBytes(assembly.layers, width, height),
    findings,
  };
}

/**
 * A local model run can fail once for want of memory while ComfyUI swaps models; one more try is
 * normal. Cancelling is not retried.
 */
export function retrying(deps: AutoDeps): AutoDeps {
  const twice = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (/취소|CANCELLED/.test(String(error))) throw error;
      deps.log?.(`모델 실행이 실패해 한 번 더 시도합니다: ${String(error)}`);
      return run();
    }
  };
  return {
    ...deps,
    split: (picture, prompt, size) => twice(() => deps.split(picture, prompt, size)),
    draw: (request) => twice(() => deps.draw(request)),
  };
}

export const DRAWING_NAMES: Record<DrawingName, string> = {
  body: "민머리 몸",
  torso: "팔 없는 몸통",
  arms: "팔",
  rear: "뒷머리",
  bare: "맨 얼굴",
  closed: "감은 눈",
};

/** The first two steps alone. */
export async function prepareOnly(given: AutoDeps, input: Raster): Promise<Prepared> {
  const deps = retrying(given);
  const found = await prepareFigure(deps, input);
  return { ...found, split: await splitHead(deps, found.figure, found.crops.head) };
}
