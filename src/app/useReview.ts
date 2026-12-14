import { useEffect } from "react";
import { isExperimentalAutoProject, layerRows, partHasFill } from "../workspace/layers";
import { nextUnreviewed, unreviewedCount } from "../workspace/workflow";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";
import type { PartList } from "./usePartList";

/** The selected part and the part check list. */
export function useReview(runner: TaskRunner, store: ProjectStore, view: WorkspaceView, partList: PartList) {
  const { celebrate } = runner;
  const { project, total } = store;
  const { selected, visited, delivered, setSelected, changeTab } = view;
  const { editTarget, setEditTarget, patchPart } = partList;
  const part = project?.parts.find((p) => p.id === selected);
  const approved = project?.parts.filter((p) => p.status === "approved").length ?? 0;
  useEffect(() => {
    // A hidden-area target only makes sense on a part that has hidden pixels.
    if (editTarget === "hidden" && !(part && partHasFill(part))) setEditTarget("visible");
  }, [editTarget, part]);
  // ---- T11a workspace shell helpers -------------------------------------------------------
  const rows = project ? layerRows(project.parts, project.layerSource) : [];
  const layerProject = !!project && !isExperimentalAutoProject(project);
  const stepCtx = { hasParts: total > 0, visited, delivered };
  const remaining = project ? unreviewedCount(project.parts) : 0;
  const rowParts = rows.map((row) => row.part);
  const goToUnreviewed = () => {
    const id = nextUnreviewed(rowParts, selected);
    if (!id) return;
    setSelected(id);
    requestAnimationFrame(() =>
      document
        .querySelector(`.lp-row[data-part-id="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ block: "nearest" }),
    );
  };
  const toggleApproved = () => {
    if (!part) return;
    if (part.status === "approved") {
      patchPart({ status: "draft" });
      return;
    }
    patchPart({ status: "approved" });
    if (nextUnreviewed(rowParts, part.id)) goToUnreviewed();
    else
      celebrate("모든 파츠를 확인했습니다", `확인 ${approved + 1} · 원본에 없음 ${total - approved - 1}`, {
        label: "표정 고르기",
        onSelect: () => changeTab("expressions"),
      });
  };
  return { part, approved, rows, layerProject, stepCtx, remaining, rowParts, goToUnreviewed, toggleApproved };
}

export type Review = ReturnType<typeof useReview>;
