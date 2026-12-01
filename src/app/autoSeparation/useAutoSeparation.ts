import { useState } from "react";
import type { PipelineStage, Project, TemplateStyleSelection } from "../../types";
import { countStyleOverrides } from "../labels";
import { mergePreservedParts, mergeStageParts, partPipelineStage } from "../../io";
import { loadImage, pixels } from "../../images";
import { proposeParts } from "../../native";
import { synthesizeShapeAssetsForProject } from "../../rig/shapes";
import type { TaskRunner } from "../useTaskRunner";
import type { ProjectStore } from "../useProjectStore";
import type { WorkspaceView } from "../useWorkspaceView";
import type { Models } from "../useModels";
import type { Prompts } from "../usePrompts";

/** Experimental and frozen: single-image separation settings and runs. */
export function useAutoSeparation(
  runner: TaskRunner,
  store: ProjectStore,
  view: WorkspaceView,
  models: Models,
  prompts: Prompts,
) {
  const { task, analysisJobSeq, notify } = runner;
  const { projectRef, commit } = store;
  const { setModal, tolerance, selected, setSelected, setTool, setTab, setLayersOpen, setAdvancedPreview } =
    view;
  const { modelPath } = models;
  const { setPromptResult } = prompts;
  const [detailMode, setDetailMode] = useState<"detail" | "parent">("detail");
  const [templateMode, setTemplateMode] = useState(true);
  const [hairSplit, setHairSplit] = useState(true);
  const [styleSelection, setStyleSelection] = useState<TemplateStyleSelection>({});
  const [styleMode, setStyleMode] = useState<"preserve" | "override">("preserve");
  const loadSettings = (p: Project) => {
    setDetailMode(p.detailMode ?? "detail");
    const selection = p.styleSelection ?? {};
    setStyleSelection(selection);
    setStyleMode(countStyleOverrides(selection) > 0 ? "override" : "preserve");
  };
  const generate = (
    overrideMode?: "detail" | "parent",
    overrideStyles?: TemplateStyleSelection,
    preserveApproved = false,
    stage: PipelineStage | "base_body" = "full",
  ) => {
    const p = projectRef.current;
    if (!p) return;
    const mode = overrideMode ?? detailMode;
    const rawStyles = overrideStyles ?? styleSelection;
    const effectiveMode =
      overrideStyles !== undefined
        ? countStyleOverrides(overrideStyles) > 0
          ? "override"
          : "preserve"
        : styleMode;
    const styles: TemplateStyleSelection =
      effectiveMode === "preserve" ? { proportionMode: rawStyles.proportionMode ?? "auto" } : rawStyles;
    const hybridStages = ["base_silhouette", "features_overlay", "clothes_overlay", "hair_overlay"] as const;
    const stageLabels: Record<PipelineStage | "base_body", string> = {
      base_silhouette: "1단계 · 실루엣 소체",
      features_overlay: "2단계 · 이목구비 적층",
      clothes_overlay: "3단계 · 의상·소품 적층",
      hair_overlay: "4단계 · 머리카락 적층",
      base_body: "소체+의상+이목구비",
      full: "전체 1→4단계",
    };
    const stageIdx = hybridStages.indexOf(stage as (typeof hybridStages)[number]);
    const stagesToRun: Array<PipelineStage | "base_body"> = [];
    if (stageIdx > 0) {
      for (let i = 0; i < stageIdx; i += 1) {
        const prereq = hybridStages[i];
        if (!p.parts.some((tp) => partPipelineStage(tp.id) === prereq)) {
          stagesToRun.push(prereq);
        }
      }
    }
    stagesToRun.push(stage);

    setModal(null);
    setPromptResult(null);
    const taskTitle =
      stagesToRun.length > 1 ? `1→${stageIdx + 1}단계 순차 실루엣 적층 중` : `${stageLabels[stage]} 생성 중`;
    void task(taskTitle, async (signal, report) => {
      const data = pixels(await loadImage(p.source), p.width, p.height);
      const faceCand = p.faceCandidates?.[p.selectedFaceId ?? 0];
      let workingParts = p.parts.slice();
      let totalPreserved = 0;
      let lastResult: Awaited<ReturnType<typeof proposeParts>> | null = null;
      for (const [stepIdx, stepStage] of stagesToRun.entries()) {
        report(stepIdx, stagesToRun.length, stageLabels[stepStage]);
        const jobId = ++analysisJobSeq.current;
        const result = await proposeParts(
          data,
          p.width,
          p.height,
          p.landmarks,
          tolerance,
          {
            points28: p.landmarks28,
            faceBbox: faceCand?.bbox ?? null,
            modelPath,
            detailMode: mode,
            hairSplit,
            templateMode: (templateMode || stepStage !== "full") && mode === "detail",
            pipelineStage: stepStage,
            styleOverrides: styles,
            jobId,
          },
          signal,
        );
        signal.throwIfAborted();
        const preserveStep = preserveApproved || stepStage !== stage;
        const merged =
          stepStage === "full"
            ? preserveStep
              ? mergePreservedParts(workingParts, result.parts)
              : { parts: result.parts, preservedCount: 0 }
            : mergeStageParts(workingParts, result.parts, stepStage, preserveStep);
        workingParts = merged.parts;
        totalPreserved += merged.preservedCount;
        lastResult = result;
      }
      if (!lastResult) return;
      const nextProportion =
        lastResult.styleMatch?.resolved.proportionMode === "sd"
          ? "sd"
          : lastResult.styleMatch?.resolved.proportionMode === "ld"
            ? "ld"
            : p.rigProfile.proportionMode;
      const nextProject = synthesizeShapeAssetsForProject(
        {
          ...p,
          parts: workingParts,
          provider: lastResult.provider,
          detailMode: mode,
          rigStage: stage,
          styleMatch: lastResult.styleMatch,
          styleSelection: styles,
          rigProfile: {
            ...p.rigProfile,
            proportionMode: nextProportion,
          },
          modelHash: lastResult.modelHashes.part_decoder ?? lastResult.modelHashes.background ?? p.modelHash,
          modelHashes: { ...p.modelHashes, ...lastResult.modelHashes },
          postprocessVersions: {
            ...p.postprocessVersions,
            parts: lastResult.postprocessVersion,
          },
        },
        data,
        !preserveApproved && (stage === "full" || stage === "base_silhouette"),
      );
      commit(nextProject);
      const preferredIds =
        stage === "base_silhouette"
          ? ["face", "body"]
          : stage === "features_overlay"
            ? ["face_detail", "eyeL_upper", "mouth_lower"]
            : stage === "clothes_overlay"
              ? ["clothes", "acc_glasses"]
              : ["hair_front", "face"];
      if (!workingParts.some((t) => t.id === selected) || stageIdx >= 0) {
        const preferred = preferredIds.find((pid) => workingParts.some((t) => t.id === pid));
        setSelected(preferred ?? workingParts[0]?.id ?? "face");
      }
      setTool("select");
      setTab("prepare");
      setLayersOpen(true);
      setAdvancedPreview(false);
      const overrideCount = countStyleOverrides(styles);
      const propLabel = lastResult.styleMatch?.resolved.proportionMode === "sd" ? "SD형" : "일반 LD";
      const stagePrefix =
        stage === "full"
          ? ""
          : stagesToRun.length > 1
            ? `[1→${stageIdx + 1}단계 자동 적층] `
            : `[${stageLabels[stage]}] `;
      notify(
        `${stagePrefix}${workingParts.length}개 파츠가 ${lastResult.styleMatch ? (overrideCount > 0 ? `명시적 스타일 변경(${overrideCount}개 부위 · ${propLabel})` : `원화 유지 + 가림 보완(${propLabel})`) : mode === "parent" ? "눈·입 통합 모드" : "세부 파츠 모드"}로 준비됐습니다.${totalPreserved ? ` (수정·확인 ${totalPreserved}개 보존)` : ""}`,
      );
    });
  };
  return {
    detailMode,
    setDetailMode,
    templateMode,
    setTemplateMode,
    hairSplit,
    setHairSplit,
    styleSelection,
    setStyleSelection,
    styleMode,
    setStyleMode,
    loadSettings,
    generate,
  };
}

export type AutoSeparation = ReturnType<typeof useAutoSeparation>;
