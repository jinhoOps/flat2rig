import { useTaskRunner } from "./useTaskRunner";
import { useProjectStore } from "./useProjectStore";
import { useWorkspaceView } from "./useWorkspaceView";
import { useAppUpdate } from "./useAppUpdate";
import { useModels } from "./useModels";
import { useRigMeshes } from "./useRigMeshes";
import { usePartList } from "./usePartList";
import { usePrompts } from "./usePrompts";
import { useCanvasGestures } from "./useCanvasGestures";
import { useHiddenFill } from "./useHiddenFill";
import { useReview } from "./useReview";
import { useExposure } from "./useExposure";
import { useRigStage } from "./useRigStage";
import { useFaceAnalysis } from "./useFaceAnalysis";
import { useAutoSeparation } from "./autoSeparation/useAutoSeparation";
import { useDocument } from "./useDocument";
import { useExports } from "./useExports";
import { useSeeThrough } from "./useSeeThrough";
import { useSheets } from "./useSheets";
import { useMing } from "./useMing";
import { useFileDrop } from "./useFileDrop";
import { useShortcuts } from "./useShortcuts";
import { useMenus } from "./useMenus";
import { useLibrary } from "./useLibrary";

/** Everything the panels and dialogs work with. */
export function useWorkspace() {
  const runner = useTaskRunner();
  const store = useProjectStore(runner);
  const view = useWorkspaceView();
  const models = useModels(runner, view);
  const rig = useRigMeshes(runner, store);
  const partList = usePartList(runner, store, view);
  const prompts = usePrompts(runner, store, view, partList);
  const gestures = useCanvasGestures(runner, store, view, prompts);
  const hiddenFill = useHiddenFill(runner, store, view, partList);
  const review = useReview(runner, store, view, partList);
  const exposure = useExposure(runner, store);
  const stage = useRigStage(runner, store, view);
  const analysis = useFaceAnalysis(runner, store, view);
  const autoSeparation = useAutoSeparation(runner, store, view, models, prompts);
  const library = useLibrary(runner, store, rig);
  // Installing closes the app at once on Windows, so the open work is saved first.
  const appUpdate = useAppUpdate(runner, view, library.flush);
  const doc = useDocument(runner, store, view, rig, prompts, autoSeparation, library);
  const exports = useExports(runner, store, view, rig, library);
  const seeThrough = useSeeThrough(runner, view, doc);
  const ming = useMing(runner, view, doc);
  const fileDrop = useFileDrop(runner, view, doc);
  const sheets = useSheets(runner, store, view, doc);
  const shortcuts = useShortcuts(runner, store, view, doc);
  const menuBar = useMenus(runner, store, view, appUpdate, models, partList, doc, exports, seeThrough, ming, library);
  return {
    library,
    ...runner,
    ...store,
    ...view,
    ...appUpdate,
    ...models,
    ...rig,
    ...partList,
    ...prompts,
    ...gestures,
    ...hiddenFill,
    ...review,
    ...exposure,
    ...stage,
    ...analysis,
    ...autoSeparation,
    ...doc,
    ...exports,
    ...seeThrough,
    ...ming,
    ...fileDrop,
    ...sheets,
    ...shortcuts,
    ...menuBar,
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
