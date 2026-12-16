/** The desktop project library (`src-tauri/src/library.rs`). The web build has none. */
import { invoke } from "@tauri-apps/api/core";
import { desktop } from "../native";

export const libraryAvailable = desktop;

export type LibrarySource = "psd" | "image" | "sheets" | "file" | "sample";

export interface LibraryMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  width: number;
  height: number;
  source: string;
}

export type LibraryEntry = LibraryMeta & { thumb: string | null };

const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

export const newLibraryId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => ID_CHARS[b % ID_CHARS.length]).join("");

/** The body `library_save` reads: `u32 LE header length | header JSON | thumbnail | project`. */
export function saveFrame(meta: LibraryMeta, bytes: Uint8Array, thumb: Uint8Array): Uint8Array {
  const header = new TextEncoder().encode(JSON.stringify({ id: meta.id, meta, thumbLen: thumb.length }));
  const frame = new Uint8Array(4 + header.length + thumb.length + bytes.length);
  new DataView(frame.buffer).setUint32(0, header.length, true);
  frame.set(header, 4);
  frame.set(thumb, 4 + header.length);
  frame.set(bytes, 4 + header.length + thumb.length);
  return frame;
}

export const listLibrary = () => invoke<LibraryEntry[]>("library_list");
export const saveToLibrary = (meta: LibraryMeta, bytes: Uint8Array, thumb: Uint8Array) =>
  invoke<void>("library_save", saveFrame(meta, bytes, thumb));
export const loadFromLibrary = async (id: string) =>
  new Uint8Array(await invoke<ArrayBuffer>("library_load", { id }));
export const deleteFromLibrary = (id: string) => invoke<void>("library_delete", { id });
export const renameInLibrary = (id: string, name: string) => invoke<void>("library_rename", { id, name });
export const revealLibrary = () => invoke<void>("library_reveal");
