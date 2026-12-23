import { useEffect, useState } from "react";
import { checkAppUpdate, desktop, getAppVersion, installAppUpdate, type UpdateCheckResult } from "../native";
import type { TaskRunner } from "./useTaskRunner";
import type { WorkspaceView } from "./useWorkspaceView";

/**
 * App version, update check and install. `saveFirst` writes the open work; on Windows the installer
 * closes the app as soon as the download is done.
 */
export function useAppUpdate(runner: TaskRunner, view: WorkspaceView, saveFirst: () => Promise<boolean> = async () => true) {
  const { notify, setError } = runner;
  const { setModal } = view;
  const [appVersion, setAppVersion] = useState("");
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateCustomUrl, setUpdateCustomUrl] = useState("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateDownloaded, setUpdateDownloaded] = useState(false);
  const [updateError, setUpdateError] = useState("");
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
    setUpdateError("");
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
        message: `인터넷 연결을 확인한 뒤 다시 눌러 주세요. (${String(e)})`,
      });
    } finally {
      setCheckingUpdate(false);
    }
  };
  /** Shown in the update dialog, which covers the status bar's own error line. */
  const fail = (text: string) => {
    setUpdateError(text);
    setError(text);
  };
  const runUpdateInstall = async () => {
    setInstallingUpdate(true);
    setUpdateProgressPct(0);
    setUpdateError("");
    try {
      if (!(await saveFirst())) {
        fail("하던 작업을 저장하지 못해 업데이트를 멈췄습니다. 파일 메뉴에서 저장한 뒤 다시 눌러 주세요.");
        return;
      }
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
      notify("새 버전을 설치했습니다. 앱을 다시 열면 적용됩니다.");
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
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
    updateError,
    updateProgressPct,
    setUpdateProgressPct,
    runUpdateCheck,
    runUpdateInstall,
    openUpdates,
  };
}

export type AppUpdate = ReturnType<typeof useAppUpdate>;
