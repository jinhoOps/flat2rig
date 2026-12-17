import { useEffect, useRef, useState } from "react";
import { saveProject } from "../io";
import {
  deleteFromLibrary,
  type LibraryEntry,
  libraryAvailable,
  listLibrary,
  renameInLibrary,
  revealLibrary,
  saveToLibrary,
} from "../library/api";
import { createAutoSaver } from "../library/autoSave";
import { thumbnail } from "../library/thumb";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { RigMeshes } from "./useRigMeshes";

/** The open project's place in the library: saving, auto-save and the recent list. */
export function useLibrary(runner: TaskRunner, store: ProjectStore, rig: RigMeshes) {
  const { controller, setError } = runner;
  const { project, projectRef, dirty, dirtyRef, setDirty, bindingRef, commit } = store;
  const [entries, setEntries] = useState<LibraryEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<{ id: string; at: string } | null>(null);
  const pointerHeld = useRef(false);
  const lastError = useRef("");
  const thumbCache = useRef<{ source: string; bytes: Uint8Array } | null>(null);

  const refresh = async () => {
    if (!libraryAvailable) return;
    try {
      setEntries(await listLibrary());
    } catch (e) {
      setError(`보관함을 읽지 못했습니다. 앱을 다시 켜 보세요. (${e})`);
    }
  };

  const write = async () => {
    const snapshot = projectRef.current;
    const binding = bindingRef.current;
    if (!snapshot || !binding) return;
    const bytes = await saveProject(snapshot, { skinning: rig.skinningRef.current });
    if (thumbCache.current?.source !== snapshot.source) {
      thumbCache.current = { source: snapshot.source, bytes: await thumbnail(snapshot.source) };
    }
    const at = new Date().toISOString();
    await saveToLibrary(
      {
        id: binding.id,
        name: snapshot.name,
        createdAt: at,
        updatedAt: at,
        width: snapshot.width,
        height: snapshot.height,
        source: binding.source,
      },
      bytes,
      thumbCache.current.bytes,
    );
    setSavedAt({ id: binding.id, at });
    if (projectRef.current === snapshot) setDirty(false);
    void refresh();
  };

  // The saver lives as long as the editor; it reaches the latest render through this ref.
  const latest = useRef(write);
  latest.current = write;
  const [saver] = useState(() =>
    createAutoSaver({
      isDirty: () => dirtyRef.current,
      canSave: () => !pointerHeld.current && !controller.current,
      write: () => latest.current(),
      onSaving: setSaving,
      onError: (e) => {
        lastError.current = e instanceof Error ? e.message : String(e);
        setError(`보관함에 저장하지 못했습니다. 디스크 공간을 확인해 주세요. (${lastError.current})`);
      },
    }),
  );

  useEffect(() => {
    if (libraryAvailable && dirty && project) saver.change();
  }, [project, dirty, saver]);

  useEffect(() => {
    void refresh();
    const down = () => (pointerHeld.current = true);
    const up = () => (pointerHeld.current = false);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", up);
    return () => {
      saver.cancel();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", up);
    };
  }, [saver]);

  const fail = (what: string) => (e: unknown) => setError(`${what}: ${e}`);

  return {
    available: libraryAvailable,
    entries,
    refresh,
    saving,
    /** When the open project was last written, if it was. */
    savedAt: savedAt && savedAt.id === bindingRef.current?.id ? savedAt.at : null,
    noteSaved: (id: string, at: string) => setSavedAt({ id, at }),
    openId: project ? (bindingRef.current?.id ?? null) : null,
    /** Writes unsaved work now; false when that failed. */
    flush: () => saver.flush(),
    /** 「저장」: writes even without changes, and says why when it could not. */
    saveNow: async () => {
      const ok = await saver.flush(true);
      if (!ok && lastError.current) setError(`보관함에 저장하지 못했습니다. 디스크 공간을 확인해 주세요. (${lastError.current})`);
      return ok;
    },
    remove: async (id: string) => {
      // The open project would be written again by the next save.
      if (project && bindingRef.current?.id === id) return;
      await deleteFromLibrary(id).catch(fail("지우지 못했습니다"));
      await refresh();
    },
    rename: async (id: string, name: string) => {
      const next = name.trim();
      if (!next) return;
      await renameInLibrary(id, next).catch(fail("이름을 바꾸지 못했습니다"));
      const open = projectRef.current;
      // The open project carries its own name, which the next save would write back.
      if (open && bindingRef.current?.id === id) commit({ ...open, name: next }, open);
      await refresh();
    },
    reveal: () => void revealLibrary().catch(fail("폴더를 열지 못했습니다")),
  };
}

export type Library = ReturnType<typeof useLibrary>;
