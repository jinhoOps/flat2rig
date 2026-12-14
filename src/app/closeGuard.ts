/** Closing the window (title bar, Alt+F4, the menu) asks first when work is not saved. */
import { useEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { desktop } from "../native";

export const closeDecision = (dirty: boolean): "ask" | "close" => (dirty ? "ask" : "close");

/** Closes only once the save succeeded: a cancelled or failed one leaves the window open. */
export async function saveThenClose(save: () => Promise<boolean>, close: () => Promise<void>) {
  if (await save()) await close();
}

/** Asks the window to close, as the title bar does. */
export const requestClose = () => void getCurrentWindow().close();
/** Closes without asking again. */
export const closeNow = () => getCurrentWindow().destroy();

export function useCloseGuard(dirty: boolean, ask: () => void) {
  const latest = useRef({ dirty, ask });
  latest.current = { dirty, ask };
  useEffect(() => {
    if (!desktop) return;
    const window = getCurrentWindow();
    const listening = window.onCloseRequested((event) => {
      if (closeDecision(latest.current.dirty) === "close") return;
      event.preventDefault();
      latest.current.ask();
      // Closed from the taskbar, the question would otherwise stay out of sight.
      void window.unminimize().then(() => window.setFocus());
    });
    return () => void listening.then((off) => off());
  }, []);
}
