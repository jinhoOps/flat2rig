/** Puts a face on, from a button, a global hotkey or the tray menu. */
import { chooseOutfit, getEngineState, playMotion, playSkill, setExpression, toggleItem, toggleSmile } from "../engine-live/store";
import { FACES, ITEM_SLOTS, MOTION_SLOTS, OUTFIT_SLOT, SKILL_SLOT, type FaceId, type HotkeyId } from "./logic";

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

/** A global hotkey: a face, the next clothes, or the shown character's accessory or motion in that slot (again undoes it). */
export function fireHotkey(id: HotkeyId) {
  if (id === OUTFIT_SLOT.id) return chooseOutfit();
  if (id === SKILL_SLOT.id) return playSkill();
  const place = ITEM_SLOTS.findIndex((s) => s.id === id);
  if (place >= 0) {
    const { packs, character } = getEngineState();
    const item = packs.find((p) => p.id === character)?.wear?.items[place];
    return item && toggleItem(item.id);
  }
  const slot = MOTION_SLOTS.findIndex((m) => m.id === id);
  if (slot < 0) return fireFace(id);
  const motion = shownMotions()[slot];
  if (motion) void playMotion(motion.id);
}
