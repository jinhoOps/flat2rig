import { loadImage, pixels } from "../images";
import { synthesizeShapeAssetsForProject } from "../rig/shapes";
import { selectExpressionPreset } from "../rig/state";
import { REST } from "../types";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";

/** Expression stepping and neutral pose on the stage. */
export function useRigStage(runner: TaskRunner, store: ProjectStore, view: WorkspaceView) {
  const { task, notify } = runner;
  const { projectRef, projectTextures, commit, project, commitRig } = store;
  const { setParameters, setPlaying } = view;
  const regenerateShapeAssets = () => {
    const cur = projectRef.current;
    if (!cur || !cur.parts.length) return;
    void task("눈 · 입 대체 모양 파츠 생성 중", async (signal) => {
      const img = projectTextures.sourceImage ?? (await loadImage(cur.source));
      signal.throwIfAborted();
      const data = pixels(img, cur.width, cur.height);
      const next = synthesizeShapeAssetsForProject(cur, data, true);
      commit(next);
      notify("눈 · 입 대체 모양 파츠를 다시 생성했습니다.");
    });
  };
  const expressionIndex = Math.max(
    0,
    project?.expressions.findIndex((e) => e.id === project.activeExpressionId) ?? 0,
  );
  const stepExpression = (delta: 1 | -1) => {
    if (!project?.expressions.length) return;
    const n = project.expressions.length;
    const exp = project.expressions[(expressionIndex + delta + n) % n];
    commitRig(selectExpressionPreset(project, exp.id), `표정 '${exp.name}' 전환`);
    if (exp.id === "neutral") setParameters({ ...(project.rigProfile?.neutralParameters ?? REST) });
  };
  const resetToNeutral = () => {
    if (!project) return;
    setPlaying(false);
    setParameters({ ...(project.rigProfile?.neutralParameters ?? REST) });
    commitRig(
      selectExpressionPreset(project, project.expressions[0]?.id ?? "neutral"),
      "기본 상태로 복귀했습니다.",
    );
  };
  return { regenerateShapeAssets, expressionIndex, stepExpression, resetToNeutral };
}

export type RigStage = ReturnType<typeof useRigStage>;
