/** Puts a face on, from a button, a global hotkey or the tray menu. */
import { getEngineState, setExpression, toggleSmile } from "../engine-live/store";
import { FACES, type FaceId } from "./logic";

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
