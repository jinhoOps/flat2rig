import { useState } from "react";
import { refinePartPrompt, type RefinePromptResult } from "../native";
import { isHairPart, type Part, type Project, type PromptPoint } from "../types";
import { isHairStageLayer } from "../io";
import { cleanSubtractedSiblingMask } from "../engine";
import { loadImage, pixels } from "../images";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";
import type { PartList } from "./usePartList";
import { partLabel } from "../types";

/** Puts a prompted mask on its part and takes the same pixels away from competing parts. */
function applyPromptMaskToParts(
  parts: Part[],
  targetId: string,
  width: number,
  height: number,
  mask: Uint8Array,
  iouScore: number,
  diagnostics: string[],
  subtractHair: boolean,
  nextPrompts?: PromptPoint[],
): Part[] {
  const targetPart = parts.find((t) => t.id === targetId);
  const shouldSubtractHair = subtractHair && !!targetPart && isHairPart(targetPart);
  const targetIsHairStage = !!targetPart && isHairStageLayer(targetPart.id);
  return parts.map((t) => {
    if (t.id === targetId) {
      let nextFill = t.fillMask;
      if (t.fillMask) {
        nextFill = t.fillMask.slice();
        for (let i = 0; i < nextFill.length; i++) {
          if (mask[i] > 0) nextFill[i] = 0;
        }
      }
      return {
        ...t,
        mask,
        ...(nextFill ? { fillMask: nextFill } : {}),
        provenance: "prompted",
        status: "draft",
        ...(nextPrompts ? { prompts: nextPrompts } : {}),
        confidence: iouScore,
        diagnostics,
      };
    }
    if (shouldSubtractHair && isHairPart(t) && t.status !== "approved") {
      const cleaned = cleanSubtractedSiblingMask(t.mask, mask, width, height);
      return cleaned.changed ? { ...t, mask: cleaned.mask } : t;
    }
    if (targetIsHairStage && !isHairStageLayer(t.id)) {
      const n = Math.min(t.mask.length, mask.length);
      let overlap = false;
      for (let i = 0; i < n; i++) {
        if (mask[i] > 0 && t.mask[i] > 0) {
          overlap = true;
          break;
        }
      }
      if (overlap) {
        const nextMask = t.mask.slice();
        const nextFill = t.fillMask ? t.fillMask.slice() : new Uint8Array(t.mask.length);
        for (let i = 0; i < n; i++) {
          if (mask[i] > 0 && nextMask[i] > 0) {
            if (nextMask[i] > nextFill[i]) nextFill[i] = nextMask[i];
            nextMask[i] = 0;
          }
        }
        return {
          ...t,
          mask: nextMask,
          fillMask: nextFill,
          fillKind: t.fillKind && t.fillKind !== "none" ? t.fillKind : "template",
        };
      }
    }
    return t;
  });
}

/** Click prompts: SAM refinement of one part mask and its candidates. */
export function usePrompts(runner: TaskRunner, store: ProjectStore, view: WorkspaceView, partList: PartList) {
  const { analysisJobSeq, task, notify } = runner;
  const { projectRef, commit } = store;
  const { tolerance } = view;
  const { patchPart } = partList;
  const [subtractHairOnPrompt, setSubtractHairOnPrompt] = useState(true);
  const [promptResult, setPromptResult] = useState<RefinePromptResult | null>(null);
  const [promptCandidateIdx, setPromptCandidateIdx] = useState(0);
  const resetPrompts = () => {
    setPromptResult(null);
    setPromptCandidateIdx(0);
  };
  const runPromptRefine = (p: Project, part: Part, nextPrompts: PromptPoint[]) => {
    const jobId = ++analysisJobSeq.current;
    void task("클릭 프롬프트로 마스크 보정 중", async (signal) => {
      const data = pixels(await loadImage(p.source), p.width, p.height);
      const res = await refinePartPrompt(
        data,
        p.width,
        p.height,
        p.landmarks,
        part.id,
        nextPrompts,
        tolerance,
        jobId,
        signal,
      );
      signal.throwIfAborted();
      const latest = projectRef.current;
      if (!latest || jobId !== analysisJobSeq.current || latest.source !== p.source) return;
      const chosen = res.candidates[res.bestIndex] ?? res.candidates[0];
      if (!chosen) return;
      setPromptResult(res);
      setPromptCandidateIdx(res.bestIndex);
      commit(
        {
          ...latest,
          parts: applyPromptMaskToParts(
            latest.parts,
            part.id,
            latest.width,
            latest.height,
            chosen.mask,
            chosen.iouScore,
            chosen.diagnostics,
            subtractHairOnPrompt,
            nextPrompts,
          ),
        },
        p,
      );
      notify(
        `${partLabel(part.id, part.name)} 클릭 보정 완료 (IoU ${(chosen.iouScore * 100).toFixed(0)}%, ${
          res.usedFaceCrop ? "얼굴 고해상도 크롭" : "전체 캔버스"
        })`,
      );
    });
  };
  const selectPromptCandidate = (idx: number) => {
    const p = projectRef.current;
    if (!p || !promptResult) return;
    const cand = promptResult.candidates[idx];
    if (!cand) return;
    setPromptCandidateIdx(idx);
    commit({
      ...p,
      parts: applyPromptMaskToParts(
        p.parts,
        promptResult.partId,
        p.width,
        p.height,
        cand.mask,
        cand.iouScore,
        cand.diagnostics,
        subtractHairOnPrompt,
      ),
    });
  };
  const clearPartPrompts = () => {
    resetPrompts();
    patchPart({ prompts: [] });
  };
  return {
    subtractHairOnPrompt,
    setSubtractHairOnPrompt,
    promptResult,
    setPromptResult,
    promptCandidateIdx,
    setPromptCandidateIdx,
    runPromptRefine,
    selectPromptCandidate,
    resetPrompts,
    clearPartPrompts,
  };
}

export type Prompts = ReturnType<typeof usePrompts>;
