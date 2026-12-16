import { useCallback, useRef, useState } from "react";
import type { Project } from "../types";
import { UndoHistory } from "../rig/history";
import { useProjectTextures } from "../rig/useProjectTextures";
import { type LibrarySource, newLibraryId } from "../library/api";
import type { TaskRunner } from "./useTaskRunner";

/** The open project with undo history and drag previews. */
export function useProjectStore(runner: TaskRunner) {
  const { notify, controller } = runner;
  const [project, setProject] = useState<Project | null>(null);
  const projectRef = useRef<Project | null>(null);
  const projectTextures = useProjectTextures(project);
  const [dirty, setDirtyState] = useState(false);
  /** The same, readable by the auto-saver between renders. */
  const dirtyRef = useRef(false);
  /** Where the open project lives in the library. Not part of the project file. */
  const bindingRef = useRef<{ id: string; source: string } | null>(null);
  const setDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirtyState(value);
  }, []);
  const [historyCount, setHistoryCount] = useState([0, 0]);
  const history = useRef(new UndoHistory<Project>()).current;

  /** Shows a state without an undo step. */
  const update = useCallback((p: Project | null) => {
    projectRef.current = p;
    setProject(p);
  }, []);
  /** Edited states count up from the one on screen, whichever state they came from. */
  const applyEdit = useCallback(
    (p: Project) => {
      setHistoryCount(history.counts);
      setDirty(true);
      update({ ...p, revision: (projectRef.current?.revision ?? 0) + 1 });
    },
    [history, update],
  );
  const commit = useCallback(
    (p: Project, before = projectRef.current) => {
      history.commit(before);
      applyEdit(p);
    },
    [history, applyEdit],
  );
  const beginDrag = useCallback(() => history.beginDrag(projectRef.current), [history]);
  const previewDrag = useCallback(
    (next: Project) => {
      history.beginDrag(projectRef.current);
      update(next);
    },
    [history, update],
  );
  const commitDrag = useCallback(() => {
    const cur = projectRef.current;
    const before = history.endDrag(cur);
    if (cur && before) commit(cur, before);
  }, [history, commit]);
  const commitRig = useCallback(
    (next: Project, note?: string) => {
      commit(next);
      if (note) notify(note);
    },
    [commit],
  );
  const stepHistory = useCallback(
    (direction: "undo" | "redo") => {
      const cur = projectRef.current;
      if (controller.current || !cur) return;
      const target = history[direction](cur);
      if (target) applyEdit(target);
    },
    [controller, history, applyEdit],
  );
  const undo = useCallback(() => stepHistory("undo"), [stepHistory]);
  const redo = useCallback(() => stepHistory("redo"), [stepHistory]);
  /**
   * Opens another project: no undo back into the previous one. Without an `id` it is new to the
   * library.
   */
  const replaceProject = (p: Project, from: { source: LibrarySource | string; id?: string } = { source: "file" }) => {
    bindingRef.current = { id: from.id ?? newLibraryId(), source: from.source };
    history.clear();
    setHistoryCount(history.counts);
    setDirty(false);
    update(p);
  };
  const total = project?.parts.length ?? 0;
  return {
    project,
    projectRef,
    projectTextures,
    dirty,
    dirtyRef,
    bindingRef,
    setDirty,
    historyCount,
    update,
    replaceProject,
    commit,
    beginDrag,
    previewDrag,
    commitDrag,
    commitRig,
    undo,
    redo,
    total,
  };
}

export type ProjectStore = ReturnType<typeof useProjectStore>;
