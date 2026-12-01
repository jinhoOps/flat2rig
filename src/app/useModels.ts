import { useEffect, useState } from "react";
import { type ModelStatusEntry } from "../types";
import {
  chooseOnnxModel,
  desktop,
  downloadModel,
  getModelStatus,
  setModelPath as setRegisteredModelPath,
} from "../native";
import { ROLE_LABELS } from "./labels";
import type { TaskRunner } from "./useTaskRunner";
import type { WorkspaceView } from "./useWorkspaceView";

/** ONNX models: status, links and downloads. */
export function useModels(runner: TaskRunner, view: WorkspaceView) {
  const { notify, setError } = runner;
  const { setModal } = view;
  const [modelPath, setModelPath] = useState<string | null>(null);
  const [modelStatus, setModelStatus] = useState<ModelStatusEntry[]>([]);
  const [modelBusyRole, setModelBusyRole] = useState<string | null>(null);
  useEffect(() => {
    if (desktop) {
      void getModelStatus()
        .then(setModelStatus)
        .catch(() => {});
    }
  }, []);
  const linkModelRole = async (role: string) => {
    try {
      const picked = await chooseOnnxModel(`${ROLE_LABELS[role] ?? role} 선택`);
      if (typeof picked !== "string") return;
      setModelBusyRole(role);
      const next = await setRegisteredModelPath(role, picked);
      setModelStatus(next);
      if (role === "background") setModelPath(picked);
      notify(`${ROLE_LABELS[role] ?? role} 모델을 연결했습니다.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setModelBusyRole(null);
    }
  };
  const unlinkModelRole = async (role: string) => {
    try {
      setModelBusyRole(role);
      const next = await setRegisteredModelPath(role, null);
      setModelStatus(next);
      if (role === "background") setModelPath(null);
      notify(`${ROLE_LABELS[role] ?? role} 사용자 지정 연결을 해제했습니다.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setModelBusyRole(null);
    }
  };
  const downloadModelRole = async (role: string) => {
    try {
      setModelBusyRole(role);
      const next = await downloadModel(role);
      setModelStatus(next);
      notify(`${ROLE_LABELS[role] ?? role} 모델 다운로드 및 SHA-256 검증을 완료했습니다.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setModelBusyRole(null);
    }
  };
  const openModels = () => {
    if (desktop)
      void getModelStatus()
        .then(setModelStatus)
        .catch(() => {});
    setModal("models");
  };
  return {
    modelPath,
    setModelPath,
    modelStatus,
    setModelStatus,
    modelBusyRole,
    setModelBusyRole,
    linkModelRole,
    unlinkModelRole,
    downloadModelRole,
    openModels,
  };
}

export type Models = ReturnType<typeof useModels>;
