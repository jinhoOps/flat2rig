import { useEffect, useState } from "react";
import { checkAppUpdate, desktop, getAppVersion, installAppUpdate, type UpdateCheckResult } from "../native";
import type { TaskRunner } from "./useTaskRunner";
import type { WorkspaceView } from "./useWorkspaceView";

/** App version, update check and install. */
export function useAppUpdate(runner: TaskRunner, view: WorkspaceView) {
  const { notify, setError } = runner;
  const { setModal } = view;
  const [appVersion, setAppVersion] = useState("0.2.0-3");
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateCustomUrl, setUpdateCustomUrl] = useState("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateDownloaded, setUpdateDownloaded] = useState(false);
  const [updateProgressPct, setUpdateProgressPct] = useState<number | null>(null);
  useEffect(() => {
    if (!desktop) return;
    void getAppVersion().then(setAppVersion);
    const timer = setTimeout(() => {
      void checkAppUpdate()
        .then((res) => setUpdateInfo(res))
        .catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, []);
  const runUpdateCheck = async (customUrl?: string) => {
    setCheckingUpdate(true);
    try {
      const res = await checkAppUpdate(customUrl ?? updateCustomUrl);
      setUpdateInfo(res);
    } catch (e) {
      setUpdateInfo({
        status: "unavailable",
        currentVersion: appVersion,
        signed: false,
        endpointUsed: customUrl ?? updateCustomUrl,
        releaseUrl: "https://github.com/jinhoOps/flat2rig/releases",
        message: String(e),
      });
    } finally {
      setCheckingUpdate(false);
    }
  };
  const runUpdateInstall = async () => {
    setInstallingUpdate(true);
    setUpdateProgressPct(0);
    try {
      await installAppUpdate((ev) => {
        if (ev.event === "Started") {
          setUpdateProgressPct(0);
        } else if (ev.event === "Progress") {
          const total = ev.data.contentLength ?? 0;
          setUpdateProgressPct(total > 0 ? Math.min(99, Math.round((ev.data.downloaded / total) * 100)) : 50);
        } else if (ev.event === "Finished") {
          setUpdateProgressPct(100);
        }
      });
      setUpdateDownloaded(true);
      notify("업데이트 설치 준비가 완료되었습니다. 앱을 재시작하면 적용됩니다.");
    } catch (e) {
      setError(String(e));
    } finally {
      setInstallingUpdate(false);
    }
  };
  const openUpdates = () => {
    if (!updateInfo && !checkingUpdate) void runUpdateCheck();
    setModal("updates");
  };
  return {
    appVersion,
    setAppVersion,
    updateInfo,
    setUpdateInfo,
    updateCustomUrl,
    setUpdateCustomUrl,
    checkingUpdate,
    setCheckingUpdate,
    installingUpdate,
    setInstallingUpdate,
    updateDownloaded,
    setUpdateDownloaded,
    updateProgressPct,
    setUpdateProgressPct,
    runUpdateCheck,
    runUpdateInstall,
    openUpdates,
  };
}

export type AppUpdate = ReturnType<typeof useAppUpdate>;
