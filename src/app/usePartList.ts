import { useCallback, useState } from "react";
import { type EditTarget } from "../workspace/layers";
import { type HairRole, type Part } from "../types";
import { insertHairPartInOrder, newDynamicPart, newHairPart, newPart } from "../io";
import { desktop } from "../native";
import { loadImage, pixels, readImage } from "../images";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";

/** Edits of the part list and of whole parts. */
export function usePartList(runner: TaskRunner, store: ProjectStore, view: WorkspaceView) {
  const { notify, task } = runner;
  const { projectRef, commit, project } = store;
  const { selected, setSelected, setTool } = view;
  /** T11a: which mask the brush is meant for (layer thumbnails pick it; T11b routes strokes). */
  const [editTarget, setEditTarget] = useState<EditTarget>("visible");
  const patchPart = (patch: Partial<Part>) => {
    const p = projectRef.current;
    if (!p) return;
    commit({
      ...p,
      parts: p.parts.map((t) => (t.id === selected ? { ...t, ...patch } : t)),
    });
  };
  const toggleVisible = (id: string) => {
    const p = projectRef.current!;
    commit({
      ...p,
      parts: p.parts.map((t) => (t.id === id ? { ...t, visible: !t.visible } : t)),
    });
  };
  const toggleGroupVisible = (groupName: string) => {
    const p = projectRef.current;
    if (!p) return;
    const anyVisible = p.parts.some((t) => (t.group || "기타") === groupName && t.visible);
    const nextVisible = !anyVisible;
    commit({
      ...p,
      parts: p.parts.map((t) => ((t.group || "기타") === groupName ? { ...t, visible: nextVisible } : t)),
    });
  };
  const commitBrushMask = useCallback(
    (partId: string, mask: Uint8Array, fillMask?: Uint8Array) => {
      const p = projectRef.current;
      if (!p) return;
      commit(
        {
          ...p,
          parts: p.parts.map((t) =>
            t.id === partId
              ? {
                  ...t,
                  status: "draft" as const,
                  provenance: "manual" as const,
                  mask,
                  ...(fillMask ? { fillMask } : {}),
                }
              : t,
          ),
        },
        p,
      );
    },
    [commit],
  );
  const shiftPart = (direction: number) => {
    if (!project) return;
    const index = project.parts.findIndex((p) => p.id === selected),
      target = index + direction;
    if (index < 0 || target < 0 || target >= project.parts.length) return;
    const parts = [...project.parts];
    [parts[index], parts[target]] = [parts[target], parts[index]];
    const normalized = parts.map((item, idx) => ({
      ...item,
      compositeOrder: idx,
    }));
    commit({ ...project, parts: normalized });
  };
  const addDynamicLayer = (kind: HairRole | "hat" | "clothes_outer" | "acc_glasses" | "acc_hairpin") => {
    const p = projectRef.current;
    if (!p) return;
    const added =
      kind === "hair_front" || kind === "hair_side_L" || kind === "hair_side_R" || kind === "hair_back"
        ? newHairPart(kind, p.parts, p.width, p.height)
        : newDynamicPart(kind, p.parts, p.width, p.height);
    const nextParts = insertHairPartInOrder(p.parts, added);
    commit({ ...p, parts: nextParts });
    setSelected(added.id);
    setTool(desktop ? "prompt" : "add");
    notify(
      `${added.name} 레이어를 추가했습니다. ${desktop ? "클릭 보정(P)으로 해당 영역을 클릭하세요." : "브러시로 영역을 칠하세요."}`,
    );
  };
  const replacePart = (file?: File) => {
    if (!file || !project) return;
    void task("파츠 이미지 교체 중", async (signal) => {
      const replacement = await readImage(file);
      const img = await loadImage(replacement.source);
      if (img.width !== project.width || img.height !== project.height)
        throw new Error(`파츠 PNG는 작업 캔버스와 같은 ${project.width} × ${project.height}px여야 합니다.`);
      signal.throwIfAborted();
      const data = pixels(img, project.width, project.height),
        mask = Uint8Array.from({ length: project.width * project.height }, (_, i) => data[i * 4 + 3]);
      patchPart({
        mask,
        fillMask: undefined,
        fillKind: "external",
        fillRegion: undefined,
        fillSynth: undefined,
        provenance: "manual",
        texture: replacement.source,
        generated: true,
        status: "draft",
      });
      notify("파츠 이미지를 교체했습니다.");
    });
  };
  const addEmptyPart = () => {
    if (!project) return;
    const p = newPart(project.width, project.height);
    commit({ ...project, parts: [...project.parts, p] });
    setSelected(p.id);
    setTool("add");
  };
  return {
    editTarget,
    setEditTarget,
    patchPart,
    toggleVisible,
    toggleGroupVisible,
    commitBrushMask,
    shiftPart,
    addDynamicLayer,
    replacePart,
    addEmptyPart,
  };
}

export type PartList = ReturnType<typeof usePartList>;
