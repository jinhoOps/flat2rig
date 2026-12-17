/** Commands behind the broadcast screen: `cast.rs`, `tray.rs` and the engine's bridges. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { TrackerReport } from "./logic";

export interface TrackerOptions {
  camera: string | null;
  mic: string | null;
  lipSync: boolean;
  arms: boolean;
  character: string | null;
  limitFps: boolean;
}

export const openTracker = (options: TrackerOptions) => invoke<void>("open_tracker_window", { options });
export const closeTracker = () => invoke<void>("close_tracker_window");

export function onTracker(handler: (report: TrackerReport) => void): Promise<() => void> {
  return listen<string>("cast-tracker", (event) => {
    try {
      handler(JSON.parse(event.payload) as TrackerReport);
    } catch {
      /* not ours */
    }
  });
}

export const onTray = (handler: (action: string) => void) => listen<string>("tray", (e) => handler(e.payload));
export const appIsLive = () => invoke<boolean>("app_is_live");
export const hideToTray = (faces: readonly { id: string; label: string }[]) => invoke<void>("hide_to_tray", { faces });
export const showMainWindow = () => invoke<void>("show_main_window");
