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
  save?: () => Promise<boolean>;
}
let editor: Unsaved | null = null;

export const hasUnsaved = () => !!editor?.dirty();
export const askUnsaved = () => editor?.ask();
/** Saves without asking where the app can (the library); false when it cannot or failed. */
export const saveUnsaved = async () => (await editor?.save?.()) ?? false;

/** The editor's word on its unsaved work, while it is mounted. */
export function useCloseGuard(dirty: boolean, ask: () => void, save?: () => Promise<boolean>) {
  const latest = useRef({ dirty, ask, save });
  latest.current = { dirty, ask, save };
  useEffect(() => {
    const mine: Unsaved = {
      dirty: () => latest.current.dirty,
      ask: () => latest.current.ask(),
      save: async () => (await latest.current.save?.()) ?? false,
    };
    editor = mine;
    return () => {
      if (editor === mine) editor = null;
    };
  }, []);
}
