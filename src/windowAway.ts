/**
 * Whether the app window is minimized or hidden. WebView2 goes on giving such a window animation
 * frames at full rate and does not report it hidden, so render loops have to ask.
 */
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { desktop } from "./native";

export async function windowAway(): Promise<boolean> {
  if (!desktop) return false;
  const current = getCurrentWindow();
  return (await current.isMinimized()) || !(await current.isVisible());
}

export function useWindowAway(everyMs = 1000): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    const check = () =>
      void windowAway().then(
        (next) => alive && setAway(next),
        () => {},
      );
    check();
    const timer = window.setInterval(check, everyMs);
    window.addEventListener("focus", check);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [everyMs]);
  return away;
}
