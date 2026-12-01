import { useRef } from "react";
import { type LandmarkId, type Point, type Project, type PromptPoint } from "../types";
import { faceBoxLandmarks, paint } from "../engine";
import { landmarkProvenance } from "./landmarks";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";
import type { Prompts } from "./usePrompts";

/** Pointer gestures on the canvas: landmarks, face box, selection and brush. */
export function useCanvasGestures(
  runner: TaskRunner,
  store: ProjectStore,
  view: WorkspaceView,
  prompts: Prompts,
) {
  const { busy, notify } = runner;
  const { projectRef, update, commit } = store;
  const { tool, setSelected, selected, radius } = view;
  const { runPromptRefine } = prompts;
  const gesture = useRef<{
    before: Project;
    part?: string;
    landmark?: LandmarkId;
    start: Point;
    last: Point;
  } | null>(null);
  const start = (pt: Point, exclude = false) => {
    const p = projectRef.current;
    if (!p || busy) return;
    if (tool === "landmark") {
      const nearest = (Object.keys(p.landmarks) as LandmarkId[]).sort(
        (a, b) =>
          Math.hypot(p.landmarks[a].x - pt.x, p.landmarks[a].y - pt.y) -
          Math.hypot(p.landmarks[b].x - pt.x, p.landmarks[b].y - pt.y),
      )[0];
      gesture.current = { before: p, landmark: nearest, start: pt, last: pt };
      return;
    }
    if (tool === "face") {
      gesture.current = { before: p, start: pt, last: pt };
      return;
    }
    if (tool === "select") {
      const part = [...p.parts]
        .reverse()
        .find(
          (t) =>
            t.visible && t.status !== "missing" && t.mask[Math.floor(pt.y) * p.width + Math.floor(pt.x)] > 8,
        );
      if (part) setSelected(part.id);
      return;
    }
    const part = p.parts.find((t) => t.id === selected);
    if (!part) return;
    if (tool === "prompt") {
      const nextPrompts: PromptPoint[] = [
        ...(part.prompts ?? []),
        { x: pt.x, y: pt.y, label: exclude ? 0 : 1 },
      ];
      runPromptRefine(p, part, nextPrompts);
      return;
    }
    gesture.current = { before: p, part: selected, start: pt, last: pt };
    const parts = p.parts.map((t) =>
      t.id === selected
        ? {
            ...t,
            status: "draft" as const,
            provenance: "manual" as const,
            mask: t.mask.slice(),
            fillMask: t.fillMask?.slice(),
          }
        : t,
    );
    const active = parts.find((t) => t.id === selected)!;
    paint(active.mask, p.width, p.height, pt, pt, radius, tool === "erase");
    if (tool === "add" && active.fillMask) {
      paint(active.fillMask, p.width, p.height, pt, pt, radius, true);
    }
    update({ ...p, parts, revision: p.revision + 1 });
  };
  const move = (pt: Point) => {
    const g = gesture.current,
      p = projectRef.current;
    if (!g || !p) return;
    if (g.landmark)
      update({
        ...p,
        landmarks: { ...p.landmarks, [g.landmark]: pt },
        landmarkProvenance: {
          ...landmarkProvenance(p),
          [g.landmark]: "manual",
        },
        revision: p.revision + 1,
      });
    else if (tool === "face") {
      if (Math.abs(g.start.x - pt.x) > 8 && Math.abs(g.start.y - pt.y) > 8)
        update({
          ...p,
          landmarks: faceBoxLandmarks(g.start, pt),
          landmarkProvenance: {
            eyeL: "manual",
            eyeR: "manual",
            mouth: "manual",
            chin: "manual",
            crown: "manual",
          },
          revision: p.revision + 1,
        });
    } else if (g.part) {
      const part = p.parts.find((t) => t.id === g.part)!;
      paint(part.mask, p.width, p.height, g.last, pt, radius, tool === "erase");
      if (tool === "add" && part.fillMask) {
        paint(part.fillMask, p.width, p.height, g.last, pt, radius, true);
      }
      update({
        ...p,
        parts: p.parts.map((t) => (t.id === g.part ? { ...t } : t)),
        revision: p.revision + 1,
      });
    }
    g.last = pt;
  };
  const end = (pt: Point) => {
    const g = gesture.current;
    if (!g) return;
    move(pt);
    gesture.current = null;
    const p = projectRef.current;
    if (p && p !== g.before) {
      commit(p, g.before);
      if (g.landmark || tool === "face")
        notify("랜드마크를 변경했습니다. 기존 마스크에 반영하려면 파츠 초안을 다시 생성하세요.");
    }
  };
  return { start, move, end };
}

export type CanvasGestures = ReturnType<typeof useCanvasGestures>;
