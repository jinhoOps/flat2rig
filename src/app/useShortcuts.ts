import { useEffect } from "react";
import { resolveShortcut, stepBrushRadius } from "../workspace/shortcuts";
import { clamp } from "../engine";
import { selectExpressionPreset } from "../rig/state";
import { REST } from "../types";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";
import type { Document } from "./useDocument";

/** Keyboard shortcuts and the unsaved-changes guard. */
export function useShortcuts(runner: TaskRunner, store: ProjectStore, view: WorkspaceView, doc: Document) {
  const { controller, setDoneNotice } = runner;
  const { projectRef, undo, redo, commitRig, dirty } = store;
  const {
    tab,
    advancedPreview,
    modal,
    setModal,
    setZoom,
    setPlaying,
    setParameters,
    setToolState,
    setNavTool,
    setRadius,
  } = view;
  const { openInput } = doc;
  useEffect(() => {
    const keyboard = (e: KeyboardEvent) => {
      const cur = projectRef.current;
      const action = resolveShortcut(e, {
        busy: !!controller.current,
        hasProject: !!cur,
        hasParts: !!cur?.parts.length,
        editTools: tab === "prepare" || (tab === "advanced" && !advancedPreview),
        rigStage: tab === "expressions" || tab === "adjust" || tab === "play",
        modal: !!modal,
      });
      if (!action) return;
      switch (action.type) {
        case "undo":
          e.preventDefault();
          undo();
          return;
        case "redo":
          e.preventDefault();
          redo();
          return;
        case "save":
          e.preventDefault();
          document.querySelector<HTMLButtonElement>('[data-action="save"]')?.click();
          return;
        case "open":
          e.preventDefault();
          openInput.current?.click();
          return;
        case "export":
          e.preventDefault();
          setModal("export");
          return;
        case "zoom":
          e.preventDefault();
          if (action.step === 0) setZoom(1);
          else setZoom((z) => clamp(z + action.step * 0.25, 0.25, 4));
          return;
        case "togglePlay":
          e.preventDefault();
          setPlaying((v) => !v);
          return;
        case "expression": {
          if (!cur) return;
          const idx = Number(action.key) - 1;
          const exp = cur.expressions.find((item) => item.shortcutKey === action.key) ?? cur.expressions[idx];
          if (exp) {
            e.preventDefault();
            commitRig(selectExpressionPreset(cur, exp.id), `표정 '${exp.name}' 전환`);
            if (action.key === "1" || exp.id === "neutral") {
              setParameters({ ...(cur.rigProfile?.neutralParameters ?? REST) });
            }
          }
          return;
        }
        case "tool":
          setToolState(action.tool);
          setNavTool(null);
          return;
        case "nav":
          setNavTool(action.nav);
          return;
        case "brush":
          e.preventDefault();
          setRadius((r) => stepBrushRadius(r, action.delta));
          return;
        case "escape":
          setModal(null);
          setDoneNotice(null);
          setPlaying(false);
          return;
      }
    };
    const unload = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("keydown", keyboard);
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("beforeunload", unload);
    };
  }, [undo, redo, dirty, tab, advancedPreview, modal, commitRig]);
  return {};
}

export type Shortcuts = ReturnType<typeof useShortcuts>;
