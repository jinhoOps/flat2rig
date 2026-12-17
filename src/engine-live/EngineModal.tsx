/** Engine setup dialog: consent and install, repair, chosen folder, stored characters, removal. */
import { useEffect, useState } from "react";
import { ExternalLink, FolderOpen, RefreshCw } from "lucide-react";
import CatProgress from "../workspace/CatProgress";
import { engineOpenLink, ENGINE_DESKTOP_ONLY } from "../engineHost";
import { desktop, openPetWindow } from "../native";
import { nodeProblem, setupView } from "./logic";
import {
  cancelInstall,
  chooseEngineDir,
  engineDir,
  installEngine,
  refreshStatus,
  showCharacter,
  selectCharacter,
  stopEngine,
  uninstallEngine,
  useEngine,
} from "./store";
import ErrorNote from "./ErrorNote";
import { CharacterGroups, PackMeta, packName, RemoveCharacter, RestoreChloe, useSampleSetting, type SampleSetting } from "./characters";
import { pickPackFolder, pickFolder } from "./pickers";
import "./engine-live.css";

const CHECKING = "엔진 상태를 확인하는 중…";

export default function EngineModal({
  onShowStage,
  onStart,
  samples,
}: {
  samples?: SampleSetting;
  onShowStage: () => void;
  /** Starts live with the open project; absent when there is none. */
  onStart?: () => void;
}) {
  const engine = useEngine();
  const ownSamples = useSampleSetting();
  const [consent, setConsent] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  useEffect(() => {
    if (desktop) void refreshStatus();
  }, []);

  if (!desktop)
    return (
      <>
        <h2>라이브 엔진</h2>
        <p>{ENGINE_DESKTOP_ONLY}</p>
      </>
    );

  const { status, install, busy, error, notice, packs } = engine;
  const view = setupView(status, !!install);
  const working = !!busy;

  const consentBlock = (action: string) => (
    <>
      <ul className="engine-facts">
        <li>
          <strong>내 선택으로</strong> GitHub에서 이 PC에 직접 내려받아요.
        </li>
        <li>약 240MB를 받고, 설치하면 약 480MB를 씁니다.</li>
        <li>프로그램 라이선스는 AGPL-3.0입니다.</li>
        <li>
          함께 들어 있는 기본 캐릭터에는 따로 조건이 있어요. 대부분 비상업·변경 금지(CC BY-NC-ND
          4.0)입니다.
        </li>
      </ul>
      <button type="button" className="engine-link" onClick={() => void engineOpenLink("source")}>
        LangCore Live2D Studio 소스 보기
        <ExternalLink size={12} />
      </button>
      <label className="engine-consent">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        위 조건을 확인했고, 내려받는 데 동의합니다.
      </label>
      <button
        type="button"
        className="primary full"
        data-action="engine-install"
        disabled={!consent || working}
        onClick={() => void installEngine()}
      >
        {action}
      </button>
    </>
  );

  const folderRow = (
    <div className="engine-row">
      <button
        type="button"
        disabled={working || !!install}
        onClick={async () => {
          const dir = await pickFolder("LangCore 엔진 폴더 선택");
          if (dir) await chooseEngineDir(dir);
        }}
      >
        <FolderOpen size={14} />
        이미 설치한 폴더 사용
      </button>
      {engineDir() && (
        <button type="button" disabled={working} onClick={() => void chooseEngineDir(undefined)}>
          기본 설치 위치로
        </button>
      )}
    </div>
  );

  return (
    <>
      <h2>라이브 엔진</h2>
      <p>LangCore Live2D Studio를 이 PC에 설치하면 내 캐릭터를 실제로 움직일 수 있어요.</p>
      {error && <ErrorNote error={error} />}
      {error && (view === "install" || view === "broken") && (
        <button type="button" className="engine-link" onClick={() => void engineOpenLink("guide", "faq")}>
          도움말
          <ExternalLink size={12} />
        </button>
      )}
      {notice && (
        <p className="engine-notice" role="status">
          {notice}
        </p>
      )}
      <div className="engine-view" data-view={view}>
        {view === "checking" && <p className="muted">{CHECKING}</p>}

        {view === "node" && status && (
          <>
            <p className="engine-state is-warn">{nodeProblem(status)}</p>
            <div className="engine-row">
              <button type="button" className="primary" onClick={() => void engineOpenLink("guide", "node")}>
                설치 방법 보기
                <ExternalLink size={13} />
              </button>
              <button type="button" onClick={() => void engineOpenLink("nodejs")}>
                Node.js 24 받기
                <ExternalLink size={13} />
              </button>
              <button type="button" disabled={working} onClick={() => void refreshStatus()}>
                <RefreshCw size={14} />
                다시 확인
              </button>
            </div>
            {folderRow}
          </>
        )}

        {view === "install" && (
          <>
            {consentBlock("설치")}
            {folderRow}
          </>
        )}

        {view === "installing" && install && (
          <div className="engine-installing">
            <CatProgress
              label="LangCore 설치"
              fraction={install.done / install.total}
              step={install.cancelling ? "취소하는 중…" : install.step}
            />
            <p className="muted tiny">몇 분 걸릴 수 있어요. 이 안내를 닫아도 설치는 계속되지만, 앱을 끄면 취소돼요.</p>
            <button type="button" disabled={install.cancelling} onClick={cancelInstall}>
              취소
            </button>
          </div>
        )}

        {view === "broken" && (
          <>
            <p className="engine-state is-warn">
              설치가 끝까지 되지 않았어요. 「복구」를 누르면 다시 설치합니다. 넣어 둔 캐릭터는 그대로예요.
            </p>
            {consentBlock("복구")}
            {folderRow}
          </>
        )}

        {view === "external-broken" && status && (
          <>
            <p className="engine-state is-warn">
              이 폴더에는 실행에 필요한 파일이 없어요. 「기본 설치 위치로」를 눌러 설치해 주세요. 직접 관리하는
              폴더라면 그 폴더에서 <code>npm ci --ignore-scripts</code>를 실행하세요.
            </p>
            <p className="engine-path">{status.installDir}</p>
            <div className="engine-row">
              <button type="button" disabled={working} onClick={() => void refreshStatus()}>
                <RefreshCw size={14} />
                다시 확인
              </button>
            </div>
            {folderRow}
          </>
        )}

        {(view === "ready" || view === "running") && status && (
          <>
            <p className="engine-state is-ok">
              {view === "running" ? "엔진이 켜져 있어요." : "설치되어 있어요."}
            </p>
            <p className="engine-path" title={status.installDir}>
              {status.installDir}
              {status.installedCommit && ` · ${status.installedCommit.slice(0, 7)}`}
              {!status.managed && " · 직접 받은 폴더"}
            </p>
            {view === "ready" && onStart && (
              <button type="button" className="primary full" data-action="engine-start" disabled={working} onClick={onStart}>
                이 캐릭터를 라이브로 움직이기
              </button>
            )}
            <div className="engine-section">
              <div className="engine-section-head">
                <strong>내 캐릭터</strong>
                <button type="button" disabled={working} onClick={() => void pickPackFolder()}>
                  캐릭터 폴더 열기
                </button>
              </div>
              {!packs.some((p) => p.id.startsWith("f2r-")) && (
                <p className="muted tiny">
                  아직 만든 캐릭터가 없어요. 재생 단계에서 “라이브로 움직이기”를 누르거나 받은 캐릭터 폴더를 여세요.
                </p>
              )}
              {packs.length === 0 ? (
                <RestoreChloe />
              ) : (
                <ul className="engine-packs">
                  <CharacterGroups
                    packs={packs}
                    samples={samples ?? ownSamples}
                    render={(pack, ours) => (
                      <li key={pack.id}>
                        <span title={pack.id}>
                          {packName(pack)}
                          <PackMeta pack={pack} packs={packs} />
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            onShowStage();
                            void showCharacter(pack.id);
                          }}
                        >
                          무대에서 보기
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            selectCharacter(pack.id);
                            void openPetWindow();
                          }}
                        >
                          펫으로
                        </button>
                        {ours && <RemoveCharacter pack={pack} />}
                      </li>
                    )}
                  />
                </ul>
              )}
            </div>
            <div className="engine-row">
              {view === "running" && (
                <button type="button" disabled={working} onClick={() => void stopEngine()}>
                  엔진 끄기
                </button>
              )}
              {status.managed && !confirmRemove && (
                <button type="button" disabled={working} onClick={() => setConfirmRemove(true)}>
                  엔진 삭제
                </button>
              )}
            </div>
            {confirmRemove && (
              <div className="engine-confirm" role="alertdialog" aria-label="엔진 삭제 확인">
                <p>
                  엔진 폴더를 지워요. flat2rig가 그 폴더에 넣은 캐릭터도 함께 지워지고, 프로젝트 파일은
                  그대로 남습니다.
                </p>
                <div className="engine-row">
                  <button type="button" onClick={() => setConfirmRemove(false)}>
                    그만두기
                  </button>
                  <button
                    type="button"
                    className="engine-danger"
                    disabled={working}
                    onClick={() => {
                      setConfirmRemove(false);
                      void uninstallEngine();
                    }}
                  >
                    삭제
                  </button>
                </div>
              </div>
            )}
            {folderRow}
          </>
        )}
      </div>
    </>
  );
}
