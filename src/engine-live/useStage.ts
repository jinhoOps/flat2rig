import { useEffect, useSyncExternalStore } from "react";
import { closeStage, getEngineState, subscribe } from "./store";

export function useLivePhase() {
  const phase = () => getEngineState().live.phase;
  return useSyncExternalStore(subscribe, phase, phase);
}

/** Whether a live stage is wanted. It closes when the project is closed or replaced. */
export function useStage(projectKey: string | undefined): boolean {
  useEffect(() => {
    closeStage();
  }, [projectKey]);
  return useLivePhase() !== "off";
}
