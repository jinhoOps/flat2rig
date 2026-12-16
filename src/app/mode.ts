/** 만들기 or 방송하기. The last choice opens next time; "home" is the start screen with both. */
import { useSyncExternalStore } from "react";

export type AppMode = "home" | "work" | "cast";
export const MODE_KEY = "flat2rig.appMode";

export function readMode(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): AppMode {
  try {
    const raw = storage?.getItem(MODE_KEY);
    return raw === "work" || raw === "cast" ? raw : "home";
  } catch {
    return "home";
  }
}

export function rememberMode(mode: AppMode, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  // The start screen is a place to choose from, not a choice.
  if (mode === "home") return;
  try {
    storage?.setItem(MODE_KEY, mode);
  } catch {
    /* a convenience only */
  }
}

let wanted: AppMode | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const get = () => wanted;

/** Asks to go somewhere; Root decides, since leaving the editor can lose work. */
export function requestMode(mode: AppMode | null) {
  wanted = mode;
  listeners.forEach((l) => l());
}
export const useRequestedMode = () => useSyncExternalStore(subscribe, get, get);
