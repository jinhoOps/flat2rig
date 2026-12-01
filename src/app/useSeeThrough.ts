import { useState } from "react";
import { loadSeeThroughSettings, saveSeeThroughSettings, type SeeThroughInstallStatus } from "../seethrough";
import {
  checkSeeThroughInstall,
  chooseImagePath,
  decomposeWithSeeThrough,
  desktop,
  readFileFromPath,
} from "../native";
import { runSeeThroughDecomposeFlow } from "../layerProject";
import type { TaskRunner } from "./useTaskRunner";
import type { WorkspaceView } from "./useWorkspaceView";
import type { Document } from "./useDocument";

/** External See-through tool: install check, settings and decomposition. */
export function useSeeThrough(runner: TaskRunner, view: WorkspaceView, doc: Document) {
  const { analysisJobSeq, task, notify } = runner;
  const { setModal } = view;
  const { setPsdSession } = doc;
  const [seeThroughDir, setSeeThroughDir] = useState(() => loadSeeThroughSettings().installDir);
  const [seeThroughSeed, setSeeThroughSeed] = useState(() => loadSeeThroughSettings().seed);
  const [seeThroughStatus, setSeeThroughStatus] = useState<SeeThroughInstallStatus | null>(null);
  const [seeThroughError, setSeeThroughError] = useState<string | null>(null);
  /** B1: reads a layered PSD and shows the mapping screen (the workspace is replaced on 파츠 생성). */
  const verifySeeThroughDir = async (dir: string) => {
    const trimmed = dir.trim();
    saveSeeThroughSettings({ installDir: trimmed, seed: seeThroughSeed });
    setSeeThroughError(null);
    if (!trimmed) {
      setSeeThroughStatus(null);
      return null;
    }
    try {
      const status = await checkSeeThroughInstall(trimmed);
      setSeeThroughStatus(status);
      return status;
    } catch (e) {
      setSeeThroughStatus(null);
      setSeeThroughError(e instanceof Error ? e.message : String(e));
      return null;
    }
  };
  const openSeeThroughSettings = () => {
    setModal("seethrough");
    if (seeThroughDir.trim()) void verifySeeThroughDir(seeThroughDir);
  };
  const runSeeThroughDecompose = async () => {
    if (!desktop) {
      openSeeThroughSettings();
      return;
    }
    const dir = seeThroughDir.trim();
    if (!dir) {
      openSeeThroughSettings();
      return;
    }
    const status = seeThroughStatus?.installDir === dir ? seeThroughStatus : await verifySeeThroughDir(dir);
    if (!status?.installed) {
      setModal("seethrough");
      return;
    }
    const imagePath = await chooseImagePath("See-through로 분해할 일러스트 선택");
    if (!imagePath) return;
    setModal(null);
    const jobId = ++analysisJobSeq.current;
    void task("See-through 외부 도구로 레이어 분해 중", async (signal, report) => {
      report(0, 3, "See-through 외부 실행 준비");
      saveSeeThroughSettings({ installDir: dir, seed: seeThroughSeed });
      const { result, session } = await runSeeThroughDecomposeFlow(
        {
          decompose: decomposeWithSeeThrough,
          readPsdFile: readFileFromPath,
        },
        dir,
        imagePath,
        seeThroughSeed,
        jobId,
      );
      signal.throwIfAborted();
      setPsdSession(session);
      const todo = session.mappings.filter((m) => m.include && !m.target).length;
      notify(
        `See-through PSD(${result.psdPath.split(/[\\/]/).pop()})를 열었습니다. 깊이 순서 보정을 확인하고 「파츠 생성」을 누르세요.${todo ? ` 미지정 ${todo}개` : ""}`,
      );
    });
  };
  return {
    seeThroughDir,
    setSeeThroughDir,
    seeThroughSeed,
    setSeeThroughSeed,
    seeThroughStatus,
    setSeeThroughStatus,
    seeThroughError,
    setSeeThroughError,
    verifySeeThroughDir,
    openSeeThroughSettings,
    runSeeThroughDecompose,
  };
}

export type SeeThrough = ReturnType<typeof useSeeThrough>;
