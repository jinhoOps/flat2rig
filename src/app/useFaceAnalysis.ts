import { useState } from "react";
import { analyzeFace, detectLandmarksForFace, type FaceAnalysisResponse } from "../native";
import { type LandmarkId } from "../types";
import { loadImage, pixels } from "../images";
import { applyAnalysisResponse, manualLandmarks } from "./landmarks";
import { faceFromLayers } from "../layerLandmarks";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";

/** Face detection and landmarks; manual landmarks are never overwritten without asking. */
export function useFaceAnalysis(runner: TaskRunner, store: ProjectStore, view: WorkspaceView) {
  const { analysisJobSeq, task, notify } = runner;
  const { projectRef, update, commit } = store;
  const { setModal } = view;
  const [pendingReanalysis, setPendingReanalysis] = useState<{
    response: FaceAnalysisResponse;
    manualKeys: LandmarkId[];
  } | null>(null);
  const runFaceAnalysis = (faceIndex: number | null = null, bypassGuard = false) => {
    const snapshot = projectRef.current;
    if (!snapshot) return;
    const jobId = ++analysisJobSeq.current;
    void task("얼굴 · 28점 랜드마크 자동 검출 중", async (signal) => {
      const data = pixels(await loadImage(snapshot.source), snapshot.width, snapshot.height);
      const res = await analyzeFace(data, snapshot.width, snapshot.height, faceIndex, jobId, signal);
      signal.throwIfAborted();
      const current = projectRef.current;
      if (!current || jobId !== analysisJobSeq.current || current.source !== snapshot.source) return;
      if (res.status !== "detected" || !res.rigLandmarks) {
        // Points read off PSD layers stay, so there is nothing to connect a model for.
        const fromLayers = faceFromLayers(current.landmarkProvenance);
        const message = fromLayers ? "얼굴을 새로 검출하지 못했습니다. 레이어에서 잡은 위치를 그대로 씁니다." : res.message;
        update({
          ...current,
          imageHash: res.imageHash || current.imageHash,
          faceCandidates: res.candidates,
          modelHashes: { ...current.modelHashes, ...res.modelHashes },
          postprocessVersions: {
            ...current.postprocessVersions,
            ...res.postprocessVersions,
          },
          analysisStatus: res.status,
          analysisNote: message,
        });
        notify(message);
        return;
      }
      const manualKeys = manualLandmarks(current);
      if (!bypassGuard && manualKeys.length > 0) {
        setPendingReanalysis({ response: res, manualKeys });
        setModal("reanalysis");
        return;
      }
      commit(applyAnalysisResponse(current, res, false), current);
      notify(res.message);
    });
  };
  const selectFaceCandidate = (candidateIndex: number) => {
    const current = projectRef.current;
    const cand = current?.faceCandidates?.[candidateIndex];
    if (!current || !cand) return;
    const jobId = ++analysisJobSeq.current;
    void task(`얼굴 후보 #${candidateIndex + 1} 랜드마크 추출 중`, async (signal) => {
      const data = pixels(await loadImage(current.source), current.width, current.height);
      const res = await detectLandmarksForFace(
        data,
        current.width,
        current.height,
        cand.bbox,
        cand.cropBbox,
        candidateIndex,
        jobId,
        signal,
      );
      signal.throwIfAborted();
      const latest = projectRef.current;
      if (!latest || jobId !== analysisJobSeq.current || latest.source !== current.source) return;
      const manualKeys = manualLandmarks(latest);
      if (manualKeys.length > 0) {
        setPendingReanalysis({ response: res, manualKeys });
        setModal("reanalysis");
        return;
      }
      commit(applyAnalysisResponse(latest, res, false), latest);
      notify(res.message);
    });
  };
  return {
    pendingReanalysis,
    setPendingReanalysis,
    runFaceAnalysis,
    selectFaceCandidate,
  };
}

export type FaceAnalysis = ReturnType<typeof useFaceAnalysis>;
