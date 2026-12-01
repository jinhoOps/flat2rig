import SeeThroughModal from "../../workspace/SeeThroughModal";
import { chooseDirectory, desktop } from "../../native";
import { clearSeeThroughSettings, saveSeeThroughSettings, SEE_THROUGH_DEFAULT_SEED } from "../../seethrough";
import type { Workspace } from "../useWorkspace";

/** External See-through settings. */
export default function SeeThroughSettingsModal({ ws }: { ws: Workspace }) {
  const {
    busy,
    seeThroughDir,
    seeThroughSeed,
    seeThroughStatus,
    seeThroughError,
    setSeeThroughDir,
    setSeeThroughStatus,
    setSeeThroughError,
    setSeeThroughSeed,
    verifySeeThroughDir,
    runSeeThroughDecompose,
    setModal,
  } = ws;
  return (
    <>
      <h2>See-through 외부 도구 설정</h2>
      <SeeThroughModal
        desktop={desktop}
        busy={!!busy}
        installDir={seeThroughDir}
        seed={seeThroughSeed}
        status={seeThroughStatus}
        error={seeThroughError}
        onChangeInstallDir={(dir) => {
          setSeeThroughDir(dir);
          setSeeThroughStatus(null);
          setSeeThroughError(null);
          saveSeeThroughSettings({ installDir: dir, seed: seeThroughSeed });
        }}
        onChangeSeed={(seed) => {
          setSeeThroughSeed(seed);
          saveSeeThroughSettings({ installDir: seeThroughDir, seed });
        }}
        onBrowseDir={() => {
          void chooseDirectory("See-through 설치 폴더 선택").then((picked) => {
            if (!picked) return;
            setSeeThroughDir(picked);
            void verifySeeThroughDir(picked);
          });
        }}
        onVerify={() => void verifySeeThroughDir(seeThroughDir)}
        onClear={() => {
          clearSeeThroughSettings();
          setSeeThroughDir("");
          setSeeThroughSeed(SEE_THROUGH_DEFAULT_SEED);
          setSeeThroughStatus(null);
          setSeeThroughError(null);
        }}
        onRunDecompose={() => void runSeeThroughDecompose()}
        onClose={() => setModal(null)}
      />
    </>
  );
}
