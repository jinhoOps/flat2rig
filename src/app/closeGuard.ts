/**
 * What closing the window does: to the tray while something is on air, otherwise ask about unsaved
 * work, otherwise close. There is one listener (in Root), because every Tauri close listener that
 * does not object destroys the window.
 */
import { useEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

export type CloseDecision = "tray" | "ask" | "close";
export const closeDecision = (dirty: boolean, live = false): CloseDecision =>
  live ? "tray" : dirty ? "ask" : "close";

/** Closes only once the save succeeded: a cancelled or failed one leaves the window open. */
export async function saveThenClose(save: () => Promise<boolean>, close: () => Promise<void>) {
  if (await save()) await close();
}

/** Asks the window to close, as the title bar does. */
export const requestClose = () => void getCurrentWindow().close();
/** Closes without asking again. */
export const closeNow = () => getCurrentWindow().destroy();

interface Unsaved {
  dirty: () => boolean;
  ask: () => void;
}
let editor: Unsaved | null = null;

export const hasUnsaved = () => !!editor?.dirty();
export const askUnsaved = () => editor?.ask();

/** The editor's word on its unsaved work, while it is mounted. */
export function useCloseGuard(dirty: boolean, ask: () => void) {
  const latest = useRef({ dirty, ask });
  latest.current = { dirty, ask };
  useEffect(() => {
    const mine: Unsaved = { dirty: () => latest.current.dirty, ask: () => latest.current.ask() };
    editor = mine;
    return () => {
      if (editor === mine) editor = null;
    };
  }, []);
}
