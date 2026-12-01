import { useState } from "react";
import { type Project } from "../types";
import { computeExposureMap, desktop, type ExposureOverlayResult } from "../native";
import { usesAutoGlue } from "../rig/skinning";
import { loadImage } from "../images";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";

/** Exposure-frequency heatmap, cached per `project.parts` identity (T13b). */
export function useExposure(runner: TaskRunner, store: ProjectStore) {
  const { setMessage, task } = runner;
  const { project } = store;
  // T13b exposure-frequency heatmap (advanced screen). Cached per `project.parts` identity.
  const [exposureOverlay, setExposureOverlay] = useState(false);
  const [exposureData, setExposureData] = useState<{
    parts: Project["parts"];
    image: HTMLImageElement;
    result: ExposureOverlayResult;
  } | null>(null);
  const toggleExposureOverlay = (on: boolean) => {
    setExposureOverlay(on);
    if (!on || !project) return;
    if (exposureData && exposureData.parts === project.parts) return;
    if (!desktop) {
      setMessage("노출 맵은 데스크톱 앱(Rust 렌더러)에서만 계산합니다.");
      setExposureOverlay(false);
      return;
    }
    const snapshot = project;
    void task("노출 맵 계산 중 (포즈 포락선 전체)", async () => {
      const ordered = snapshot.parts
        .map((part, i) => ({ part, i }))
        .sort((a, b) => (a.part.compositeOrder ?? a.i) - (b.part.compositeOrder ?? b.i))
        .map(({ part }) => part)
        .filter((part) => part.visible && part.status !== "missing");
      const result = await computeExposureMap(
        ordered,
        snapshot.width,
        snapshot.height,
        snapshot.landmarks,
        usesAutoGlue(snapshot),
      );
      if (!result) return;
      const image = await loadImage(result.heatmap);
      setExposureData({ parts: snapshot.parts, image, result });
      const h = result.summary.holes;
      setMessage(
        `노출 맵 · ${result.summary.poses}포즈 · 노출 숨은 영역 ${result.summary.exposedPxTotal.toLocaleString()}px / ${result.summary.hiddenPxTotal.toLocaleString()}px · 최대 깊이 ${result.summary.maxDepthPx.toFixed(1)}px · 갇힌 구멍 ${h.holePxMax}px(최대 포즈) · 이음새 구멍 ${result.seamHoles}`,
      );
    });
  };
  const exposureImage =
    exposureOverlay && project && exposureData?.parts === project.parts ? exposureData.image : null;
  return {
    exposureOverlay,
    setExposureOverlay,
    exposureData,
    setExposureData,
    toggleExposureOverlay,
    exposureImage,
  };
}

export type Exposure = ReturnType<typeof useExposure>;
