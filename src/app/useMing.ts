import { useState } from "react";
import {
  loadMingSettings,
  runMingDecomposeFlow,
  saveMingSettings,
  type MingServerStatus,
  type MingSettings,
} from "../mingFlow";
import {
  checkMingServer,
  chooseImagePath,
  decodeRgba,
  decomposeWithMing,
  desktop,
  readFileFromPath,
} from "../native";
import type { TaskRunner } from "./useTaskRunner";
import type { WorkspaceView } from "./useWorkspaceView";
import type { Document } from "./useDocument";

/** B8: Ming-Image layer decomposition on a user-run ComfyUI server. */
export function useMing(
  runner: TaskRunner,
  view: WorkspaceView,
  doc: Document,
) {
  const { analysisJobSeq, task, notify } = runner;
  const { setModal } = view;
  const { setPsdSession } = doc;
  const [mingSettings, setMingSettingsState] = useState<MingSettings>(() =>
    loadMingSettings(),
  );
  const [mingStatus, setMingStatus] = useState<MingServerStatus | null>(null);
  const [mingChecking, setMingChecking] = useState(false);
  const setMingSettings = (s: MingSettings) => {
    setMingSettingsState(s);
    saveMingSettings(s);
  };
  const verifyMingServer = async (serverUrl = mingSettings.serverUrl) => {
    setMingChecking(true);
    try {
      const status = await checkMingServer(serverUrl.trim());
      setMingStatus(status);
      return status;
    } finally {
      setMingChecking(false);
    }
  };
  const openMingSettings = () => {
    setModal("ming");
    void verifyMingServer();
  };
  const runMingDecompose = async () => {
    if (!desktop) {
      openMingSettings();
      return;
    }
    const status =
      mingStatus?.ready &&
      mingStatus.serverUrl === mingSettings.serverUrl.trim().replace(/\/+$/, "")
        ? mingStatus
        : await verifyMingServer();
    if (!status.ready) {
      setModal("ming");
      return;
    }
    const imagePath = await chooseImagePath("Ming으로 분해할 일러스트 선택");
    if (!imagePath) return;
    setModal(null);
    const jobId = ++analysisJobSeq.current;
    const settings = mingSettings;
    void task("Ming(ComfyUI)으로 레이어 분해 중", async (signal, report) => {
      report(0, 2, "ComfyUI 실행 준비");
      let passNo = 0;
      const out = await runMingDecomposeFlow(
        {
          readFile: readFileFromPath,
          decode: decodeRgba,
          decompose: decomposeWithMing,
        },
        settings,
        status,
        imagePath,
        jobId,
        undefined,
        (label) => report(passNo++, 2, label),
      );
      signal.throwIfAborted();
      setPsdSession(out.session);
      const todo = out.session.mappings.filter(
        (m) => m.include && !m.target,
      ).length;
      const s = out.fused.stats;
      notify(
        `Ming 분해 완료(${Math.round(out.runs.reduce((t, r) => t + r.elapsedSec, 0) / 60)}분, ${out.runs.length}회 실행, 작업 ${out.workingSize.width}×${out.workingSize.height}). 보이는 픽셀은 원화, 가려진 영역은 생성입니다. ${out.headNote}. 레이어 썸네일로 역할을 확인하고 「파츠 생성」을 누르세요.` +
          (s.propagatedPx
            ? ` 모델이 비운 전경 ${s.propagatedPx}px는 가까운 레이어에 붙였습니다.`
            : "") +
          (todo ? ` 미지정 ${todo}개` : ""),
      );
    });
  };
  return {
    mingSettings,
    setMingSettings,
    mingStatus,
    mingChecking,
    verifyMingServer,
    openMingSettings,
    runMingDecompose,
  };
}

export type Ming = ReturnType<typeof useMing>;
