/** Puts a face on, from a button, a global hotkey or the tray menu. */
import { getEngineState, playMotion, setExpression, toggleSmile } from "../engine-live/store";
import { FACES, MOTION_SLOTS, type FaceId, type HotkeyId } from "./logic";

/** The same face twice takes it off. */
export function fireFace(id: string) {
  if (!FACES.some((f) => f.id === id)) return;
  const face = id as FaceId;
  if (face === "smile" || face === "laugh") void toggleSmile(face);
  else if (face === "clear") void setExpression("default");
  else {
    const { expression, smile } = getEngineState();
    void setExpression(!smile && expression === face ? "default" : face);
  }
}

/** The shown character's motions, in the order of the hotkey slots. */
export function shownMotions() {
  const { packs, character } = getEngineState();
  return packs.find((p) => p.id === character)?.motions ?? [];
}

/** A global hotkey: a face, or the shown character's motion in that slot (again stops it). */
export function fireHotkey(id: HotkeyId) {
  const slot = MOTION_SLOTS.findIndex((m) => m.id === id);
  if (slot < 0) return fireFace(id);
  const motion = shownMotions()[slot];
  if (motion) void playMotion(motion.id);
}
