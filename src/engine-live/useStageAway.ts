import { useEffect, useState } from "react";
import { getPetWindowState } from "../native";
import { useWindowAway } from "../windowAway";

/** Why nobody needs the live stage's picture: the pet shows the character, or the window is put away. */
export type Away = "pet" | "window" | null;

export function useStageAway(everyMs: number): Away {
  const windowAway = useWindowAway(everyMs);
  const [pet, setPet] = useState(false);
  // Asked again and again: the pet can be closed from itself.
  useEffect(() => {
    let alive = true;
    const check = () =>
      void getPetWindowState().then(
        (state) => alive && setPet(state.open),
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
  return windowAway ? "window" : pet ? "pet" : null;
}
