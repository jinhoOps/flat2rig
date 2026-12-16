import { type MenuDef } from "../workspace/MenuBar";
import { desktop } from "../native";
import { requestClose } from "./closeGuard";
import { DYNAMIC_LAYER_KINDS } from "../workspace/LayersPanel";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";
import type { AppUpdate } from "./useAppUpdate";
import type { Models } from "./useModels";
import type { PartList } from "./usePartList";
import type { Document } from "./useDocument";
import type { Exports } from "./useExports";
import type { SeeThrough } from "./useSeeThrough";
import type { Ming } from "./useMing";
import type { Library } from "./useLibrary";

/** Menu bar, canvas caption and view toggles. */
export function useMenus(
  runner: TaskRunner,
  store: ProjectStore,
  view: WorkspaceView,
  appUpdate: AppUpdate,
  models: Models,
  partList: PartList,
  doc: Document,
  exports: Exports,
  seeThrough: SeeThrough,
  ming: Ming,
  library: Library,
) {
  const { isBusy } = runner;
  const { project, total, historyCount, undo, redo } = store;
  const {
    original,
    tab,
    playing,
    preview,
    setOriginal,
    setCompareDiff,
    fillOverlay,
    setFillOverlay,
    compareDiff,
    wire,
    setWire,
    setModal,
    zoomIn,
    zoomOut,
    setZoom,
    overlay,
    setOverlay,
    solo,
    setSolo,
    theme,
    setTheme,
    dockOpen,
    setDockOpen,
    openSpriteGuide,
  } = view;
  const { openUpdates } = appUpdate;
  const { openModels } = models;
  const { addEmptyPart, addDynamicLayer } = partList;
  const { openInput, input, openSample, openFromLibrary } = doc;
  const { save, exportProjectFile, exportArtPsdForEdit, reimportPsdInput, exportCurrentFramePng, csv, csvInput } = exports;
  const { runSeeThroughDecompose, openSeeThroughSettings } = seeThrough;
  const { runMingDecompose, openMingSettings } = ming;
  const captionMode = !project
    ? ""
    : original
      ? "원본"
      : tab === "play"
        ? playing
          ? "재생 중"
          : "무대"
        : tab === "expressions"
          ? `표정 · ${project.expressions.find((e) => e.id === project.activeExpressionId)?.name ?? "기본"}`
          : preview
            ? "움직임 미리보기"
            : "작업";
  const viewToggles = [
    {
      key: "original",
      label: "원본",
      checked: original,
      disabled: !project || preview,
      onChange: (checked: boolean) => {
        setOriginal(checked);
        if (checked) setCompareDiff(false);
      },
    },
    {
      key: "fill",
      label: "보완",
      checked: fillOverlay,
      disabled: !total || preview,
      onChange: setFillOverlay,
    },
    {
      key: "diff",
      label: "차이",
      checked: compareDiff,
      disabled: !total || preview,
      onChange: (checked: boolean) => {
        setCompareDiff(checked);
        if (checked) setOriginal(false);
      },
    },
    {
      key: "wire",
      label: "메쉬",
      checked: wire,
      disabled: !total,
      onChange: setWire,
    },
  ];
  const menus: MenuDef[] = [
    {
      id: "file",
      label: "파일",
      items: [
        {
          label: "열기 (PSD · 프로젝트)…",
          shortcut: "Ctrl+O",
          disabled: isBusy,
          onSelect: () => openInput.current?.click(),
        },
        {
          label: "See-through로 분해 (외부 도구)…",
          disabled: isBusy,
          onSelect: () => void runSeeThroughDecompose(),
        },
        { label: "See-through 외부 도구 설정…", disabled: isBusy, onSelect: openSeeThroughSettings },
        {
          label: "Ming으로 분해 (로컬 ComfyUI)…",
          disabled: isBusy,
          onSelect: () => void runMingDecompose(),
        },
        { label: "Ming(ComfyUI) 설정…", disabled: isBusy, onSelect: openMingSettings },
        ...(library.entries.length
          ? ([
              "separator",
              ...library.entries.slice(0, 5).map((entry) => ({
                label: `최근 프로젝트 · ${entry.name}`,
                checked: entry.id === library.openId,
                disabled: isBusy,
                onSelect: () => openFromLibrary(entry),
              })),
            ] as const)
          : []),
        "separator",
        { label: "저장", shortcut: "Ctrl+S", disabled: !project || isBusy, onSelect: save },
        { label: ".flat2rig 파일로 내보내기…", disabled: !project || isBusy, onSelect: exportProjectFile },
        {
          label: "내보내기…",
          shortcut: "Ctrl+E",
          disabled: !total || isBusy,
          onSelect: () => setModal("export"),
        },
        {
          label: "외부 편집용 PSD 내보내기 (PhotoCraft)…",
          disabled: !total || isBusy,
          onSelect: exportArtPsdForEdit,
        },
        {
          label: "수정된 PSD 다시 가져오기…",
          disabled: !total || isBusy,
          onSelect: () => reimportPsdInput.current?.click(),
        },
        { label: "현재 표정 PNG 저장", disabled: !total || isBusy, onSelect: exportCurrentFramePng },
        "separator",
        {
          label: csv ? "Cubism CSV 샘플 연결됨 · 다시 연결…" : "Cubism CSV 샘플 연결…",
          disabled: isBusy,
          onSelect: () => csvInput.current?.click(),
        },
        ...(desktop
          ? (["separator", { label: "종료", shortcut: "Alt+F4", onSelect: requestClose }] as const)
          : []),
      ],
    },
    {
      id: "edit",
      label: "편집",
      items: [
        { label: "실행 취소", shortcut: "Ctrl+Z", disabled: !historyCount[0] || isBusy, onSelect: undo },
        {
          label: "다시 실행",
          shortcut: "Ctrl+Shift+Z",
          disabled: !historyCount[1] || isBusy,
          onSelect: redo,
        },
        "separator",
        { label: "빈 파츠 추가", disabled: !project || isBusy, onSelect: addEmptyPart },
        ...DYNAMIC_LAYER_KINDS.map(([kind, label]) => ({
          label: `분리 레이어 추가 · ${label}`,
          disabled: !total || isBusy,
          onSelect: () => addDynamicLayer(kind),
        })),
      ],
    },
    {
      id: "view",
      label: "보기",
      items: [
        { label: "확대", shortcut: "Ctrl+=", disabled: !project, onSelect: zoomIn },
        { label: "축소", shortcut: "Ctrl+-", disabled: !project, onSelect: zoomOut },
        { label: "화면에 맞춤", shortcut: "Ctrl+0", disabled: !project, onSelect: () => setZoom(1) },
        "separator",
        ...viewToggles.map((t) => ({
          label: t.label === "보완" ? "가림 보완 영역" : t.label === "차이" ? "원본 대비 합성 차이" : t.label,
          checked: t.checked,
          disabled: t.disabled,
          onSelect: () => t.onChange(!t.checked),
        })),
        {
          label: "마스크 색상 표시",
          checked: overlay,
          disabled: !project || preview,
          onSelect: () => setOverlay((v) => !v),
        },
        {
          label: "선택 파츠만 보기",
          checked: solo,
          disabled: !total || preview,
          onSelect: () => setSolo((v) => !v),
        },
        "separator",
        {
          label: "어두운 작업 공간",
          checked: theme === "dark",
          onSelect: () => setTheme((v) => (v === "dark" ? "light" : "dark")),
        },
        { label: "패널 도크", checked: dockOpen, onSelect: () => setDockOpen((v) => !v) },
        { label: "라이브 엔진 (LangCore)…", onSelect: () => setModal("engine") },
      ],
    },
    {
      id: "experimental",
      label: "실험",
      items: [
        {
          label: "단일 이미지 자동 분리 열기 (PNG · JPG)…",
          disabled: isBusy,
          onSelect: () => input.current?.click(),
        },
        { label: "샘플 일러스트 자동 분리 체험", disabled: isBusy, onSelect: openSample },
        "separator",
        { label: "내장 자동 분리 ONNX 모델 관리…", disabled: isBusy, onSelect: openModels },
      ],
    },
    {
      id: "help",
      label: "도움말",
      items: [
        { label: "사용 가이드", onSelect: () => setModal("help") },
        { label: "권장 일러스트 · 텍스처 아틀라스 예시", onSelect: openSpriteGuide },
        "separator",
        { label: "ONNX 모델 관리…", disabled: isBusy, onSelect: openModels },
        { label: "앱 버전 · 업데이트…", disabled: isBusy, onSelect: openUpdates },
      ],
    },
  ];
  return { captionMode, viewToggles, menus };
}

export type Menus = ReturnType<typeof useMenus>;
