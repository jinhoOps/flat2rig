/** Global hotkeys, held only while the broadcast screen asks for them. */
import { isTauri } from "@tauri-apps/api/core";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import { HOTKEY_ACTIONS, type HotkeyId, type Hotkeys } from "./logic";

let queue: Promise<unknown> = Promise.resolve();
/** One change at a time, so a late release cannot undo a newer registration. */
const next = <T>(work: () => Promise<T>): Promise<T> => {
  const result = queue.then(work, work);
  queue = result.catch(() => {});
  return result;
};

/** Registers the keys and answers with the actions whose key could not be taken. */
export function holdHotkeys(keys: Hotkeys, fire: (id: HotkeyId) => void): Promise<HotkeyId[]> {
  return next(async () => {
    if (!isTauri()) return [];
    await unregisterAll().catch(() => {});
    const failed: HotkeyId[] = [];
    for (const { id } of HOTKEY_ACTIONS) {
      if (!keys[id]) continue;
      try {
        await register(keys[id], (event) => {
          if (event.state === "Pressed") fire(id);
        });
      } catch {
        failed.push(id);
      }
    }
    return failed;
  });
}

export function releaseHotkeys(): Promise<void> {
  return next(async () => {
    if (isTauri()) await unregisterAll().catch(() => {});
  });
}
