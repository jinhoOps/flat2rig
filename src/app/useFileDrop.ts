import { useEffect, useRef, useState } from "react";
import { clipboardFile, isTextEditingTarget, parseClipboardPath, readClipboardPath } from "../clipboard";
import type { TaskRunner } from "./useTaskRunner";
import type { WorkspaceView } from "./useWorkspaceView";
import type { Document } from "./useDocument";

/** Files dropped on the window or pasted from the clipboard. */
export function useFileDrop(runner: TaskRunner, view: WorkspaceView, doc: Document) {
  const { busy, setError } = runner;
  const { modal } = view;
  const { openIncomingFile } = doc;
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  useEffect(() => {
    const clearDrag = () => {
      dragDepth.current = 0;
      setDragging(false);
    };
    window.addEventListener("dragend", clearDrag);
    window.addEventListener("blur", clearDrag);
    return () => {
      window.removeEventListener("dragend", clearDrag);
      window.removeEventListener("blur", clearDrag);
    };
  }, []);
  const pasteRef = useRef<(e: ClipboardEvent) => void>(() => {});
  pasteRef.current = (e: ClipboardEvent) => {
    if (busy || modal || isTextEditingTarget(e.target)) return;
    const file = clipboardFile(e.clipboardData);
    if (file) {
      e.preventDefault();
      openIncomingFile(file);
      return;
    }
    const path = parseClipboardPath(e.clipboardData?.getData("text/plain") ?? "");
    if (!path) return;
    e.preventDefault();
    void readClipboardPath(path)
      .then(openIncomingFile)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => pasteRef.current(e);
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);
  return { dragging, setDragging, dragDepth };
}

export type FileDrop = ReturnType<typeof useFileDrop>;
