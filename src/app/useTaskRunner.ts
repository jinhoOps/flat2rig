import { useEffect, useRef, useState } from "react";
import { combineProgress, type StepProgress } from "../workspace/progress";
import { type DoneNotice } from "../workspace/DoneToast";
import { listenTaskProgress } from "../native";

/** One cancellable job at a time with its progress, messages and done notice. */
export function useTaskRunner() {
  /** T11a: front-end steps (outer) and Rust `task-progress` events (inner) for the cat bar. */
  const [outerProgress, setOuterProgress] = useState<StepProgress | null>(null);
  const [innerProgress, setInnerProgress] = useState<StepProgress | null>(null);
  const [doneNotice, setDoneNotice] = useState<DoneNotice | null>(null);
  const celebrate = (title: string, detail?: string, action?: DoneNotice["action"]) =>
    setDoneNotice((prev) => ({ id: (prev?.id ?? 0) + 1, title, detail, action }));
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const analysisJobSeq = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const notify = (text: string) => {
    setMessage(text);
    setError("");
  };
  const task = async (
    label: string,
    run: (signal: AbortSignal, report: (done: number, total: number, step?: string) => void) => Promise<void>,
  ) => {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(label);
    setOuterProgress(null);
    setInnerProgress(null);
    setError("");
    setMessage("");
    const report = (done: number, total: number, step?: string) => {
      if (controller.current !== abort) return;
      setOuterProgress({ done, total, step });
      setInnerProgress(null);
    };
    try {
      await new Promise((r) => setTimeout(r, 30));
      await run(abort.signal, report);
    } catch (e) {
      if (abort.signal.aborted) setMessage("작업을 취소했습니다. 생성 결과를 적용하지 않았습니다.");
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      controller.current = null;
      setBusy("");
      setOuterProgress(null);
      setInnerProgress(null);
    }
  };
  useEffect(
    () =>
      listenTaskProgress((ev) => {
        // Only while a task runs; a late event from a finished job must not revive the bar.
        if (!controller.current) return;
        setInnerProgress({ done: ev.done, total: ev.total, step: ev.step });
      }),
    [],
  );
  const taskProgress = combineProgress(outerProgress, innerProgress);
  const isBusy = !!busy;
  return {
    doneNotice,
    setDoneNotice,
    celebrate,
    busy,
    setBusy,
    message,
    setMessage,
    error,
    setError,
    analysisJobSeq,
    controller,
    notify,
    task,
    taskProgress,
    isBusy,
  };
}

export type TaskRunner = ReturnType<typeof useTaskRunner>;
