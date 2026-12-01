import {
  type FillKind,
  type FillLines,
  type FillRegion,
  type FillSynth,
  isHairPart,
  type Part,
} from "../types";
import { recommendedFillRadius } from "../engine";
import { loadImage, pixels, pixelsCanvas } from "../images";
import { fillOcclusionNative } from "../native";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";
import type { PartList } from "./usePartList";

/** Hidden-area fills of one part or of the usual occluded ones. */
export function useHiddenFill(
  runner: TaskRunner,
  store: ProjectStore,
  view: WorkspaceView,
  partList: PartList,
) {
  const { task, notify } = runner;
  const { projectRef, commit } = store;
  const { selected, setFillOverlay } = view;
  const { patchPart } = partList;
  const defaultFillRadius = (t: Part, p = projectRef.current): number => {
    if (p) {
      return recommendedFillRadius(t, p.landmarks, p.width, p.height);
    }
    if (t.id === "face" || t.id === "neck" || t.id.startsWith("hair_back")) {
      return 36;
    }
    if (isHairPart(t)) {
      return 20;
    }
    return 12;
  };
  const fillPart = () => {
    const p = projectRef.current,
      part = p?.parts.find((t) => t.id === selected);
    if (!p || !part) return;
    const fillRadius = defaultFillRadius(part);
    void task("선택 파츠의 가림 영역 보완 중", async (signal) => {
      const data = pixels(await loadImage(part.texture ?? p.source), p.width, p.height);
      const result = await fillOcclusionNative(data, part.mask, p.width, p.height, fillRadius, part.id);
      signal.throwIfAborted();
      const texture = pixelsCanvas(result.data, p.width, p.height).toDataURL("image/png");
      commit({
        ...p,
        parts: p.parts.map((t) =>
          t.id === selected
            ? {
                ...t,
                fillMask: result.fillMask,
                fillKind: result.fillKind,
                fillRegion: result.fillRegion,
                fillSynth: result.fillSynth,
                fillLines: result.fillLines,
                texture,
                generated: true,
                status: "draft",
              }
            : t,
        ),
      });
      setFillOverlay(true);
      notify(
        result.warning ??
          `경계 2px 침식 내삽(${fillRadius}px, ${result.filledPixels}px)을 분리 보완 레이어에 저장했습니다.`,
      );
    });
  };
  const fillCriticalOcclusions = () => {
    const p = projectRef.current;
    if (!p) return;
    const targets = p.parts.filter(
      (t) =>
        t.status !== "missing" &&
        (t.id === "face" || t.id === "neck" || t.id.startsWith("hair_back")) &&
        t.mask.some((v) => v > 0),
    );
    if (!targets.length) return;
    void task("얼굴·목·뒷머리 가림 영역 일괄 보완 중", async (signal, report) => {
      const updates = new Map<
        string,
        {
          fillMask: Uint8Array;
          fillKind: FillKind;
          fillRegion?: FillRegion;
          fillSynth?: FillSynth;
          fillLines?: FillLines;
          texture: string;
        }
      >();
      for (const [targetIdx, target] of targets.entries()) {
        signal.throwIfAborted();
        report(targetIdx, targets.length, target.name);
        const data = pixels(await loadImage(target.texture ?? p.source), p.width, p.height);
        const result = await fillOcclusionNative(
          data,
          target.mask,
          p.width,
          p.height,
          defaultFillRadius(target),
          target.id,
        );
        const texture = pixelsCanvas(result.data, p.width, p.height).toDataURL("image/png");
        updates.set(target.id, {
          fillMask: result.fillMask,
          fillKind: result.fillKind,
          fillRegion: result.fillRegion,
          fillSynth: result.fillSynth,
          fillLines: result.fillLines,
          texture,
        });
      }
      signal.throwIfAborted();
      commit({
        ...p,
        parts: p.parts.map((t) => {
          const u = updates.get(t.id);
          return u
            ? {
                ...t,
                fillMask: u.fillMask,
                fillKind: u.fillKind,
                fillRegion: u.fillRegion,
                fillSynth: u.fillSynth,
                fillLines: u.fillLines,
                texture: u.texture,
                generated: true,
                status: t.status === "approved" ? "approved" : "draft",
              }
            : t;
        }),
      });
      setFillOverlay(true);
      notify(
        `${updates.size}개 주요 파츠(얼굴·목·뒷머리)의 가림 영역을 모션 비례 반경으로 침식 보완했습니다.`,
      );
    });
  };
  const clearFillMask = () => {
    patchPart({
      fillMask: undefined,
      fillKind: "none",
      fillRegion: undefined,
      fillSynth: undefined,
      fillLines: undefined,
      texture: undefined,
      generated: false,
      status: "draft",
    });
    notify("분리된 가림 보완 영역을 제거했습니다.");
  };
  return { defaultFillRadius, fillPart, fillCriticalOcclusions, clearFillMask };
}

export type HiddenFill = ReturnType<typeof useHiddenFill>;
