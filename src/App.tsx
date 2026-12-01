import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Box,
  Check,
  ChevronRight,
  CircleHelp,
  Crosshair,
  Download,
  Eraser,
  FileImage,
  ImagePlus,
  FolderOpen,
  Layers,
  MousePointer2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  ScanFace,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Upload,
  WandSparkles,
  X,
} from "lucide-react";
import type {
  BlendMode,
  FillKind,
  FillRegion,
  FillSynth,
  FillLines,
  HairRole,
  LandmarkId,
  LandmarkProvenance,
  Mesh,
  ModelStatusEntry,
  Parameters,
  Part,
  PartProvenance,
  PipelineStage,
  Point,
  Project,
  PromptPoint,
  TemplateStyleSelection,
  Tool,
} from "./types";
import {
  isHairPart,
  PARAM_DEFS,
  PARAM_GROUPS,
  REST,
  TEMPLATE_STYLE_CATALOG,
} from "./types";
import {
  bounds,
  clamp,
  cleanSubtractedSiblingMask,
  faceBoxLandmarks,
  paint,
  recommendedFillRadius,
} from "./engine";
import { loadImage, pixels, pixelsCanvas, readImage } from "./images";
import {
  clipboardFile,
  isTextEditingTarget,
  parseClipboardPath,
  readClipboardPath,
} from "./clipboard";
import {
  analyzeFace,
  buildRig,
  cancelAnalysis,
  checkAppUpdate,
  checkSeeThroughInstall,
  chooseDirectory,
  chooseImagePath,
  chooseOnnxModel,
  computeExposureMap,
  decomposeWithSeeThrough,
  desktop,
  detectLandmarksForFace,
  downloadModel,
  fillOcclusionNative,
  getAppVersion,
  getModelStatus,
  installAppUpdate,
  listenTaskProgress,
  proposeParts,
  readFileFromPath,
  refinePartPrompt,
  relaunchApp,
  saveFile,
  setModelPath as setRegisteredModelPath,
  type ExposureOverlayResult,
  type FaceAnalysisResponse,
  type MeshQualityReport,
  type RefinePromptResult,
  type UpdateCheckResult,
} from "./native";
import {
  analyzeArtPsdReimport,
  applyArtPsdReimport,
  exportBundle,
  exportEditableArtPsd,
  exportPsd,
  insertHairPartInOrder,
  isPreservedPart,
  isHairStageLayer,
  loadProject,
  mergePreservedParts,
  mergeStageParts,
  newDynamicPart,
  partPipelineStage,
  newHairPart,
  newPart,
  readCsvTemplate,
  safeName,
  saveProject,
  type ArtPsdReimportReport,
  type CsvTemplate,
} from "./io";
import Viewport from "./Viewport";
import { synthesizeShapeAssetsForProject } from "./rig/shapes";
import {
  buildAllPartMeshes,
  buildAllPartTextures,
  buildProjectSubstituteTextures,
  renderDeterministicSnapshot,
} from "./rig/render";
import { skinningCacheFrom, skinningCacheMatches, usesAutoGlue, type SkinningCache } from "./rig/skinning";
import { selectExpressionPreset } from "./rig/state";
import { useProjectTextures } from "./rig/useProjectTextures";
import ExpressionPanel from "./components/ExpressionPanel";
import AdjustPanel from "./components/AdjustPanel";
import PlaybackPanel from "./components/PlaybackPanel";
import {
  demoFile,
  downloadSpriteGuide,
  renderSpriteGuideCanvas,
} from "./demo";
import { BrandMark } from "./brand/Brand";
import BrandLoop from "./brand/BrandLoop";
import CatProgress from "./workspace/CatProgress";
import ArtPsdReimportModal from "./workspace/ArtPsdReimportModal";
import ExposureWarningsPanel, {
  type TextureViewMode,
  type WorstPosePreset,
} from "./workspace/ExposureWarningsPanel";
import PsdMappingPanel from "./workspace/PsdMappingPanel";
import DoneToast, { type DoneNotice } from "./workspace/DoneToast";
import LayerPreparePanel from "./workspace/LayerPreparePanel";
import StepNav, { StepFooter } from "./workspace/StepNav";
import TransportBar from "./workspace/TransportBar";
import { nextUnreviewed, unreviewedCount } from "./workspace/workflow";
import SeeThroughModal from "./workspace/SeeThroughModal";
import {
  buildPsdParts,
  landmarkMidlinePsd,
  openPsdSession,
  projectFromLayerBuild,
  runSeeThroughDecomposeFlow,
  splitChangesWithMidline,
  withRebuiltLayerParts,
  type PsdSession,
} from "./layerProject";
import {
  clearSeeThroughSettings,
  loadSeeThroughSettings,
  saveSeeThroughSettings,
  SEE_THROUGH_DEFAULT_SEED,
  type SeeThroughInstallStatus,
} from "./seethrough";
import { MAX_PSD_BYTES } from "./psdLayers";
import LayersPanel, { DYNAMIC_LAYER_KINDS } from "./workspace/LayersPanel";
import MenuBar, { type MenuDef } from "./workspace/MenuBar";
import OptionsBar from "./workspace/OptionsBar";
import StatusBar from "./workspace/StatusBar";
import Toolbox from "./workspace/Toolbox";
import {
  isExperimentalAutoProject,
  layerRows,
  partHasFill,
  selectLayerRow,
  selectLayerThumb,
  type EditTarget,
} from "./workspace/layers";
import { combineProgress, type StepProgress } from "./workspace/progress";
import { resolveShortcut, stepBrushRadius, type NavTool } from "./workspace/shortcuts";

const THEME_KEY = "flat2rig.theme";
function loadTheme(): "dark" | "light" {
  try {
    return window.localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

const ROLE_LABELS: Record<string, string> = {
  face_detector: "얼굴 검출 (YOLOv3)",
  landmark_28: "28점 랜드마크 (HRNetV2)",
  background: "배경 분리 (U2NetP)",
  part_encoder: "파츠 인코더 (MobileSAM)",
  part_decoder: "파츠 디코더 (MobileSAM)",
};

function partProvenanceLabel(p?: PartProvenance): string {
  if (p === "model") return "모델";
  if (p === "prompted") return "프롬프트";
  if (p === "manual") return "수동";
  return "기하";
}

function diagnosticLabel(d: string): string {
  if (d === "empty") return "공백";
  if (d === "lr_swapped") return "좌우반전";
  if (d === "low_confidence") return "저신뢰";
  if (d.startsWith("fragmented")) return "파편화";
  if (d.startsWith("background_leak")) return "배경누출";
  return d;
}

const TEMPLATE_FEATURE_KEYS: readonly (keyof TemplateStyleSelection)[] = [
  "faceStyle",
  "hairFrontStyle",
  "hairSideStyle",
  "hairBackStyle",
  "eyeStyle",
  "mouthStyle",
  "clothesStyle",
];

function countStyleOverrides(sel?: TemplateStyleSelection): number {
  if (!sel) return 0;
  return TEMPLATE_FEATURE_KEYS.filter((k) => sel[k] && sel[k] !== "auto").length;
}

type AppTab = "prepare" | "expressions" | "adjust" | "play" | "advanced";

/** T9: region type label (absent = unclassified, e.g. browser diffusion draft or pre-T9 project). */
function fillRegionLabel(r?: FillRegion): string {
  switch (r) {
    case "flat_cel":
      return "평면/셀";
    case "line":
      return "선화";
    case "texture":
      return "질감";
    case "semantic":
      return "구조(의미)";
    default:
      return "미분류";
  }
}
/** T15: hidden line layer label (absent = unknown, saved before T15). */
function fillLinesLabel(l?: FillLines): string {
  switch (l) {
    case "extended":
      return "선화 연장(획·숨은 윤곽선, 노출 깊이 안)";
    case "none":
      return "선화 없음(색 레이어만)";
    default:
      return "알 수 없음(T15 이전 결과)";
  }
}
/** T9: hidden-colour synthesis label; the browser fallback is a lower-quality diffusion draft. */
function fillSynthLabel(s?: FillSynth): string {
  switch (s) {
    case "palette_levelset":
      return "팔레트 레벨셋(셀 경계 연장)";
    case "local_field":
      return "내측 시드 국소 필드";
    case "class_field":
      return "부위 공용 국소 필드";
    case "procedural":
      return "부위 전용 합성(눈·입·눈썹)";
    case "diffusion":
      return "확산 초안(브라우저/저품질, 유형 미분류)";
    case "none":
      return "숨은 영역 없음";
    default:
      return "알 수 없음(T9 이전 결과)";
  }
}

export default function App() {
  const [project, setProject] = useState<Project | null>(null),
    projectRef = useRef<Project | null>(null);
  const [selected, setSelected] = useState("face"),
    [tool, setToolState] = useState<Tool>("landmark");
  /** T11a: hand / zoom sit beside the edit tool; picking an edit tool leaves navigation mode. */
  const [navTool, setNavTool] = useState<NavTool | null>(null);
  const setTool = (t: Tool) => {
    setToolState(t);
    setNavTool(null);
  };
  /** T11a: which mask the brush is meant for (layer thumbnails pick it; T11b routes strokes). */
  const [editTarget, setEditTarget] = useState<EditTarget>("visible");
  const [theme, setTheme] = useState<"dark" | "light">(loadTheme);
  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* per-viewer convenience only */
    }
  }, [theme]);
  const [dockOpen, setDockOpen] = useState(true);
  const [propsOpen, setPropsOpen] = useState(true);
  const [layersOpen, setLayersOpen] = useState(true);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 960px)");
    const apply = () => setDockOpen(!mq.matches);
    apply();
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, []);
  /** T11a: front-end steps (outer) and Rust `task-progress` events (inner) for the cat bar. */
  const [outerProgress, setOuterProgress] = useState<StepProgress | null>(null);
  const [innerProgress, setInnerProgress] = useState<StepProgress | null>(null);
  const [tab, setTab] = useState<AppTab>("prepare");
  /** Steps opened and results saved since this project was loaded (step check marks). */
  const [visited, setVisited] = useState<ReadonlySet<AppTab>>(new Set());
  const [delivered, setDelivered] = useState(false);
  const [doneNotice, setDoneNotice] = useState<DoneNotice | null>(null);
  const celebrate = (title: string, detail?: string, action?: DoneNotice["action"]) =>
    setDoneNotice((prev) => ({ id: (prev?.id ?? 0) + 1, title, detail, action }));
  const [advancedPreview, setAdvancedPreview] = useState(false);
  const projectTextures = useProjectTextures(project);
  const [zoom, setZoom] = useState(1),
    [radius, setRadius] = useState(18),
    [tolerance, setTolerance] = useState(32);
  const [overlay, setOverlay] = useState(true),
    [fillOverlay, setFillOverlay] = useState(true),
    [compareDiff, setCompareDiff] = useState(false),
    [wire, setWire] = useState(false),
    [original, setOriginal] = useState(false),
    [solo, setSolo] = useState(false);
  // T13b exposure-frequency heatmap (advanced screen). Cached per `project.parts` identity.
  const [exposureOverlay, setExposureOverlay] = useState(false);
  const [exposureData, setExposureData] = useState<{
    parts: Project["parts"];
    image: HTMLImageElement;
    result: ExposureOverlayResult;
  } | null>(null);
  const [textureViewMode, setTextureViewMode] = useState<TextureViewMode>("effective");
  const [activeWorstPoseId, setActiveWorstPoseId] = useState<string | null>(null);
  const [detailMode, setDetailMode] = useState<"detail" | "parent">("detail");
  const [templateMode, setTemplateMode] = useState(true);
  const [hairSplit, setHairSplit] = useState(true);
  const [styleSelection, setStyleSelection] = useState<TemplateStyleSelection>({});
  const [styleMode, setStyleMode] = useState<"preserve" | "override">("preserve");
  const [subtractHairOnPrompt, setSubtractHairOnPrompt] = useState(true);
  const [parameters, setParameters] = useState<Parameters>({ ...REST }),
    [paramGroupFilter, setParamGroupFilter] = useState<string>(PARAM_GROUPS[0].id),
    [playing, setPlaying] = useState(false);
  const [meshes, setMeshes] = useState<Map<string, Mesh>>(new Map()),
    [meshWarnings, setMeshWarnings] = useState<MeshQualityReport[]>([]),
    [meshing, setMeshing] = useState(false);
  // Last solved rig with its inputs: skips re-solving while masks, order and landmarks are unchanged.
  const skinningRef = useRef<SkinningCache | undefined>(undefined);
  const [modelPath, setModelPath] = useState<string | null>(null),
    [modelStatus, setModelStatus] = useState<ModelStatusEntry[]>([]),
    [modelBusyRole, setModelBusyRole] = useState<string | null>(null),
    [csv, setCsv] = useState<CsvTemplate | null>(null);
  const [busy, setBusy] = useState(""),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const [promptResult, setPromptResult] = useState<RefinePromptResult | null>(
    null,
  );
  const [promptCandidateIdx, setPromptCandidateIdx] = useState(0);
  const [pendingReanalysis, setPendingReanalysis] = useState<{
    response: FaceAnalysisResponse;
    manualKeys: LandmarkId[];
  } | null>(null);
  const analysisJobSeq = useRef(0);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  useEffect(() => {
    if (desktop) {
      void getModelStatus().then(setModelStatus).catch(() => {});
    }
  }, []);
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
  const [modal, setModal] = useState<
    | "export"
    | "regenerate"
    | "reanalysis"
    | "replaceWorkspace"
    | "models"
    | "seethrough"
    | "artReimport"
    | "help"
    | "spriteGuide"
    | "updates"
    | null
  >(null),
    [pendingArtReimport, setPendingArtReimport] = useState<{
      fileName: string;
      bytes: Uint8Array;
      report: ArtPsdReimportReport;
    } | null>(null),
    [seeThroughDir, setSeeThroughDir] = useState(() => loadSeeThroughSettings().installDir),
    [seeThroughSeed, setSeeThroughSeed] = useState(() => loadSeeThroughSettings().seed),
    [seeThroughStatus, setSeeThroughStatus] = useState<SeeThroughInstallStatus | null>(null),
    [seeThroughError, setSeeThroughError] = useState<string | null>(null),
    [pendingDrop, setPendingDrop] = useState<{
      kind: "image" | "project" | "psd";
      file: File;
    } | null>(null),
    [dirty, setDirty] = useState(false);
  /** B1: an opened layered PSD waiting on the mapping screen (null = none). */
  const [psdSession, setPsdSession] = useState<PsdSession | null>(null);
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
          setUpdateProgressPct(
            total > 0 ? Math.min(99, Math.round((ev.data.downloaded / total) * 100)) : 50,
          );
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
  const [guideZoom, setGuideZoom] = useState<"fit" | 100 | 150 | 200>("fit");
  const [spriteGuideUrl, setSpriteGuideUrl] = useState<string>("");
  useEffect(() => {
    setSpriteGuideUrl(renderSpriteGuideCanvas().toDataURL("image/png"));
  }, []);
  const [historyCount, setHistoryCount] = useState([0, 0]);
  const history = useRef<Project[]>([]),
    future = useRef<Project[]>([]),
    controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null),
    projectInput = useRef<HTMLInputElement>(null),
    psdInput = useRef<HTMLInputElement>(null),
    reimportPsdInput = useRef<HTMLInputElement>(null),
    openInput = useRef<HTMLInputElement>(null),
    partInput = useRef<HTMLInputElement>(null),
    csvInput = useRef<HTMLInputElement>(null);
  const dragSnapshot = useRef<Project | null>(null);
  const gesture = useRef<{
    before: Project;
    part?: string;
    landmark?: LandmarkId;
    start: Point;
    last: Point;
  } | null>(null);
  const update = useCallback((p: Project | null) => {
    projectRef.current = p;
    setProject(p);
  }, []);
  const commit = useCallback(
    (p: Project, before = projectRef.current) => {
      dragSnapshot.current = null;
      if (before) history.current.push(before);
      if (history.current.length > 24) history.current.shift();
      future.current = [];
      setHistoryCount([history.current.length, 0]);
      setDirty(true);
      update({ ...p, revision: (projectRef.current?.revision ?? 0) + 1 });
    },
    [update],
  );
  const beginDrag = useCallback(() => {
    if (!dragSnapshot.current && projectRef.current) {
      dragSnapshot.current = projectRef.current;
    }
  }, []);
  const previewDrag = useCallback(
    (next: Project) => {
      if (!dragSnapshot.current && projectRef.current) {
        dragSnapshot.current = projectRef.current;
      }
      update(next);
    },
    [update],
  );
  const commitDrag = useCallback(() => {
    const snap = dragSnapshot.current;
    const cur = projectRef.current;
    dragSnapshot.current = null;
    if (snap && cur && snap !== cur) {
      commit(cur, snap);
    }
  }, [commit]);
  const notify = (text: string) => {
    setMessage(text);
    setError("");
  };
  const commitRig = useCallback(
    (next: Project, note?: string) => {
      commit(next);
      if (note) notify(note);
    },
    [commit],
  );
  const regenerateShapeAssets = () => {
    const cur = projectRef.current;
    if (!cur || !cur.parts.length) return;
    void task("눈 · 입 대체 모양 파츠 생성 중", async (signal) => {
      const img = projectTextures.sourceImage ?? (await loadImage(cur.source));
      signal.throwIfAborted();
      const data = pixels(img, cur.width, cur.height);
      const next = synthesizeShapeAssetsForProject(cur, data, true);
      commit(next);
      notify("눈 · 입 대체 모양 파츠를 다시 생성했습니다.");
    });
  };
  const exportCurrentFramePng = () => {
    const p = projectRef.current;
    if (!p || !p.parts.length) return;
    setModal(null);
    void task("투명 배경 PNG 내보내는 중", async (signal) => {
      const meshesMap = meshes.size > 0 ? meshes : buildAllPartMeshes(p);
      let partTexMap = projectTextures.partTextures;
      if (partTexMap.size === 0) {
        const img = projectTextures.sourceImage ?? (await loadImage(p.source));
        signal.throwIfAborted();
        partTexMap = buildAllPartTextures(p, pixels(img, p.width, p.height));
      }
      const subTexMap =
        projectTextures.substituteTextures.size > 0 || !p.shapeAssets
          ? projectTextures.substituteTextures
          : await buildProjectSubstituteTextures(p);
      signal.throwIfAborted();
      const snap = renderDeterministicSnapshot(
        {
          project: p,
          userParameters: parameters,
        },
        partTexMap,
        meshesMap,
        subTexMap,
      );
      const blob = await new Promise<Blob | null>((resolve) =>
        snap.canvas.toBlob(resolve, "image/png"),
      );
      if (!blob) throw new Error("PNG 생성에 실패했습니다.");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const expTag = safeName(p.activeExpressionId || "neutral");
      const saved = await saveFile(
        `${safeName(p.name)}_${expTag}.png`,
        bytes,
        "image/png",
      );
      if (saved) {
        setDelivered(true);
        notify("투명 배경 현재 표정 PNG를 저장했습니다.");
        celebrate(
          "현재 표정 PNG를 저장했습니다",
          `${p.expressions.find((e) => e.id === p.activeExpressionId)?.name ?? "기본"} · 투명 배경 ${p.width} × ${p.height}px`,
        );
      }
    });
  };
  const task = async (
    label: string,
    run: (
      signal: AbortSignal,
      report: (done: number, total: number, step?: string) => void,
    ) => Promise<void>,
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
      if (abort.signal.aborted)
        setMessage("작업을 취소했습니다. 생성 결과를 적용하지 않았습니다.");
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
  const reset = (p: Project) => {
    dragSnapshot.current = null;
    history.current = [];
    future.current = [];
    setHistoryCount([0, 0]);
    setMeshes(new Map());
    setMeshWarnings([]);
    skinningRef.current = p.skinningCache;
    setPromptResult(null);
    setPromptCandidateIdx(0);
    setParameters({ ...(p.rigProfile?.neutralParameters ?? REST) });
    setPlaying(false);
    setZoom(1);
    setSolo(false);
    setOriginal(false);
    setCompareDiff(false);
    setDetailMode(p.detailMode ?? "detail");
    const loadedSel = p.styleSelection ?? {};
    setStyleSelection(loadedSel);
    setStyleMode(countStyleOverrides(loadedSel) > 0 ? "override" : "preserve");
    setTab("prepare");
    setVisited(new Set());
    setDelivered(false);
    setDoneNotice(null);
    setLayersOpen(p.parts.length > 0);
    if (!isExperimentalAutoProject(p)) {
      // A layered PSD opens as the plain artwork; the overlays stay one click away.
      setOverlay(false);
      setFillOverlay(false);
    }
    setAdvancedPreview(false);
    setTool(p.parts.length ? "select" : "face");
    setSelected(
      p.parts.find((t) => t.id === "face")?.id ?? p.parts[0]?.id ?? "face",
    );
    setDirty(false);
    update(p);
  };
  const applyAnalysisResponse = (
    base: Project,
    res: FaceAnalysisResponse,
    preserveManual: boolean,
  ): Project => {
    const prevProv = base.landmarkProvenance ?? {
      eyeL: "estimated",
      eyeR: "estimated",
      mouth: "estimated",
      chin: "estimated",
      crown: "estimated",
    };
    const nextLandmarks = { ...base.landmarks };
    const nextProvenance: LandmarkProvenance = { ...prevProv };
    if (res.rigLandmarks) {
      for (const id of ["eyeL", "eyeR", "mouth", "chin", "crown"] as LandmarkId[]) {
        if (preserveManual && prevProv[id] === "manual") continue;
        nextLandmarks[id] = res.rigLandmarks[id];
        nextProvenance[id] = res.rigProvenance?.[id] ?? "model";
      }
    }
    return {
      ...base,
      imageHash: res.imageHash || base.imageHash,
      faceCandidates: res.candidates.length
        ? res.candidates
        : base.faceCandidates,
      selectedFaceId: res.selectedFaceId ?? base.selectedFaceId,
      landmarks28: res.points28.length ? res.points28 : base.landmarks28,
      landmarks: nextLandmarks,
      landmarkProvenance: nextProvenance,
      modelHashes: { ...base.modelHashes, ...res.modelHashes },
      postprocessVersions: {
        ...base.postprocessVersions,
        ...res.postprocessVersions,
      },
      analysisStatus: res.status,
      analysisNote: res.message,
    };
  };
  const runFaceAnalysis = (
    faceIndex: number | null = null,
    bypassGuard = false,
  ) => {
    const snapshot = projectRef.current;
    if (!snapshot) return;
    const jobId = ++analysisJobSeq.current;
    void task("얼굴 · 28점 랜드마크 자동 검출 중", async (signal) => {
      const data = pixels(
        await loadImage(snapshot.source),
        snapshot.width,
        snapshot.height,
      );
      const res = await analyzeFace(
        data,
        snapshot.width,
        snapshot.height,
        faceIndex,
        jobId,
        signal,
      );
      signal.throwIfAborted();
      const current = projectRef.current;
      if (
        !current ||
        jobId !== analysisJobSeq.current ||
        current.source !== snapshot.source
      )
        return;
      if (res.status !== "detected" || !res.rigLandmarks) {
        update({
          ...current,
          imageHash: res.imageHash || current.imageHash,
          faceCandidates: res.candidates,
          modelHashes: { ...current.modelHashes, ...res.modelHashes },
          postprocessVersions: {
            ...current.postprocessVersions,
            ...res.postprocessVersions,
          },
          analysisStatus: res.status,
          analysisNote: res.message,
        });
        notify(res.message);
        return;
      }
      const manualKeys = (
        ["eyeL", "eyeR", "mouth", "chin", "crown"] as LandmarkId[]
      ).filter((k) => current.landmarkProvenance?.[k] === "manual");
      if (!bypassGuard && manualKeys.length > 0) {
        setPendingReanalysis({ response: res, manualKeys });
        setModal("reanalysis");
        return;
      }
      commit(applyAnalysisResponse(current, res, false), current);
      notify(res.message);
    });
  };
  const selectFaceCandidate = (candidateIndex: number) => {
    const current = projectRef.current;
    const cand = current?.faceCandidates?.[candidateIndex];
    if (!current || !cand) return;
    const jobId = ++analysisJobSeq.current;
    void task(`얼굴 후보 #${candidateIndex + 1} 랜드마크 추출 중`, async (signal) => {
      const data = pixels(
        await loadImage(current.source),
        current.width,
        current.height,
      );
      const res = await detectLandmarksForFace(
        data,
        current.width,
        current.height,
        cand.bbox,
        cand.cropBbox,
        candidateIndex,
        jobId,
        signal,
      );
      signal.throwIfAborted();
      const latest = projectRef.current;
      if (!latest || jobId !== analysisJobSeq.current || latest.source !== current.source)
        return;
      const manualKeys = (
        ["eyeL", "eyeR", "mouth", "chin", "crown"] as LandmarkId[]
      ).filter((k) => latest.landmarkProvenance?.[k] === "manual");
      if (manualKeys.length > 0) {
        setPendingReanalysis({ response: res, manualKeys });
        setModal("reanalysis");
        return;
      }
      commit(applyAnalysisResponse(latest, res, false), latest);
      notify(res.message);
    });
  };
  const hasActiveWorkspace = () => {
    const cur = projectRef.current;
    return Boolean(cur && (dirty || cur.parts.length > 0));
  };
  const openProjectFile = (file?: File, force = false) => {
    if (!file) return;
    if (!force && hasActiveWorkspace()) {
      setPendingDrop({ kind: "project", file });
      setModal("replaceWorkspace");
      return;
    }
    setPendingDrop(null);
    void task("프로젝트 불러오는 중", async (signal) => {
      const loaded = loadProject(new Uint8Array(await file.arrayBuffer()));
      const img = await loadImage(loaded.source);
      signal.throwIfAborted();
      const prepared =
        loaded.parts.length > 0
          ? synthesizeShapeAssetsForProject(
              loaded,
              pixels(img, loaded.width, loaded.height),
              false,
            )
          : loaded;
      reset(prepared);
      notify("프로젝트를 불러왔습니다.");
    });
  };
  const openImage = (file?: File, force = false) => {
    if (!file) return;
    if (!force && hasActiveWorkspace()) {
      setPendingDrop({ kind: "image", file });
      setModal("replaceWorkspace");
      return;
    }
    setPendingDrop(null);
    const jobId = ++analysisJobSeq.current;
    void task("이미지 준비 · 얼굴 검출 중", async (signal, report) => {
      report(0, 2, "이미지 준비");
      const p = await readImage(file);
      signal.throwIfAborted();
      reset(p);
      const data = pixels(await loadImage(p.source), p.width, p.height);
      report(1, 2, "얼굴 검출");
      const res = await analyzeFace(data, p.width, p.height, null, jobId, signal);
      signal.throwIfAborted();
      const current = projectRef.current;
      if (!current || jobId !== analysisJobSeq.current || current.source !== p.source)
        return;
      const updated = applyAnalysisResponse(current, res, false);
      update(updated);
      notify(res.message);
    });
  };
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
  const openPsd = (file?: File, force = false) => {
    if (!file) return;
    if (!force && hasActiveWorkspace()) {
      setPendingDrop({ kind: "psd", file });
      setModal("replaceWorkspace");
      return;
    }
    setPendingDrop(null);
    void task("레이어 PSD 읽는 중", async (signal, report) => {
      if (file.size > MAX_PSD_BYTES) throw new Error("PSD 최대 크기는 300MB입니다.");
      report(0, 2, "PSD 읽기");
      const bytes = new Uint8Array(await file.arrayBuffer());
      signal.throwIfAborted();
      await new Promise((r) => setTimeout(r, 0));
      report(1, 2, "레이어 → 파츠 제안");
      const session = await openPsdSession(bytes, file.name);
      signal.throwIfAborted();
      setPsdSession(session);
      const todo = session.mappings.filter((m) => m.include && !m.target).length;
      notify(
        `레이어 ${session.psd.layers.length}개를 읽었습니다. 제안을 확인하고 「파츠 생성」을 누르세요.${todo ? ` 미지정 ${todo}개는 생성에서 빠집니다.` : ""}`,
      );
    });
  };
  /** B1: builds parts from the mapping, then runs face analysis on the composite. */
  const generateFromPsd = () => {
    const session = psdSession;
    if (!session) return;
    const jobId = ++analysisJobSeq.current;
    void task("레이어 파츠 생성 중", async (signal, report) => {
      const steps = 3;
      report(0, steps, "레이어 합성 · 가시/숨은 분리");
      await new Promise((r) => setTimeout(r, 0));
      let build = buildPsdParts(session);
      signal.throwIfAborted();
      let next = projectFromLayerBuild(session, build);
      reset(next);
      report(1, steps, "얼굴 검출 (합성 이미지)");
      const res = await analyzeFace(build.composite, build.width, build.height, null, jobId, signal);
      signal.throwIfAborted();
      if (jobId !== analysisJobSeq.current) return;
      next = applyAnalysisResponse(next, res, false);
      // Re-split one-layer L/R pairs around the landmark midline when it moves a component.
      const mid = landmarkMidlinePsd(next, build.sx);
      if (mid !== null && build.splits.length && splitChangesWithMidline(session, build, mid)) {
        report(2, steps, "좌우 분리 다시 계산 (랜드마크 중심선)");
        const resplit = { ...session, midlineX: mid };
        build = buildPsdParts(resplit);
        next = withRebuiltLayerParts(next, resplit, build);
      }
      report(2, steps, "표정 준비");
      next = synthesizeShapeAssetsForProject(next, build.composite, true);
      signal.throwIfAborted();
      update(next);
      setPsdSession(null);
      setDirty(true);
      const missing = next.layerSource?.missingDefaultParts ?? [];
      notify(
        `레이어로 파츠 ${build.parts.length}개를 만들었습니다. ${res.message}${missing.length ? ` 레이어가 없는 기본 파츠: ${missing.join(", ")} (자동으로 채우지 않음).` : ""}`,
      );
      celebrate(`${next.name} · 파츠 ${build.parts.length}개 완성`, `눈 · 입 모양과 표정 ${next.expressions.length}종을 준비했습니다`, {
        label: "움직임 보기",
        onSelect: () => {
          changeTab("play");
          setPlaying(true);
        },
      });
    });
  };
  /** Routes one dropped or pasted file to the project, layered PSD or illustration loader. */
  const openIncomingFile = (file: File) => {
    if (/\.flat2rig$/i.test(file.name)) {
      openProjectFile(file);
      return;
    }
    if (/\.psd$/i.test(file.name)) {
      openPsd(file);
      return;
    }
    if (
      !/^image\/(png|jpeg)$/.test(file.type) &&
      !/\.(png|jpe?g)$/i.test(file.name)
    ) {
      setError("PNG, JPG 이미지, 레이어 PSD 또는 .flat2rig 파일만 불러올 수 있습니다.");
      return;
    }
    openImage(file);
  };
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
  const generate = (
    overrideMode?: "detail" | "parent",
    overrideStyles?: TemplateStyleSelection,
    preserveApproved = false,
    stage: PipelineStage | "base_body" = "full",
  ) => {
    const p = projectRef.current;
    if (!p) return;
    const mode = overrideMode ?? detailMode;
    const rawStyles = overrideStyles ?? styleSelection;
    const effectiveMode =
      overrideStyles !== undefined
        ? countStyleOverrides(overrideStyles) > 0
          ? "override"
          : "preserve"
        : styleMode;
    const styles: TemplateStyleSelection =
      effectiveMode === "preserve"
        ? { proportionMode: rawStyles.proportionMode ?? "auto" }
        : rawStyles;
    const hybridStages = [
      "base_silhouette",
      "features_overlay",
      "clothes_overlay",
      "hair_overlay",
    ] as const;
    const stageLabels: Record<PipelineStage | "base_body", string> = {
      base_silhouette: "1단계 · 실루엣 소체",
      features_overlay: "2단계 · 이목구비 적층",
      clothes_overlay: "3단계 · 의상·소품 적층",
      hair_overlay: "4단계 · 머리카락 적층",
      base_body: "소체+의상+이목구비",
      full: "전체 1→4단계",
    };
    const stageIdx = hybridStages.indexOf(
      stage as (typeof hybridStages)[number],
    );
    const stagesToRun: Array<PipelineStage | "base_body"> = [];
    if (stageIdx > 0) {
      for (let i = 0; i < stageIdx; i += 1) {
        const prereq = hybridStages[i];
        if (!p.parts.some((tp) => partPipelineStage(tp.id) === prereq)) {
          stagesToRun.push(prereq);
        }
      }
    }
    stagesToRun.push(stage);

    setModal(null);
    setPromptResult(null);
    const taskTitle =
      stagesToRun.length > 1
        ? `1→${stageIdx + 1}단계 순차 실루엣 적층 중`
        : `${stageLabels[stage]} 생성 중`;
    void task(taskTitle, async (signal, report) => {
      const data = pixels(await loadImage(p.source), p.width, p.height);
      const faceCand = p.faceCandidates?.[p.selectedFaceId ?? 0];
      let workingParts = p.parts.slice();
      let totalPreserved = 0;
      let lastResult: Awaited<ReturnType<typeof proposeParts>> | null = null;
      for (const [stepIdx, stepStage] of stagesToRun.entries()) {
        report(stepIdx, stagesToRun.length, stageLabels[stepStage]);
        const jobId = ++analysisJobSeq.current;
        const result = await proposeParts(
          data,
          p.width,
          p.height,
          p.landmarks,
          tolerance,
          {
            points28: p.landmarks28,
            faceBbox: faceCand?.bbox ?? null,
            modelPath,
            detailMode: mode,
            hairSplit,
            templateMode:
              (templateMode || stepStage !== "full") && mode === "detail",
            pipelineStage: stepStage,
            styleOverrides: styles,
            jobId,
          },
          signal,
        );
        signal.throwIfAborted();
        const preserveStep = preserveApproved || stepStage !== stage;
        const merged =
          stepStage === "full"
            ? preserveStep
              ? mergePreservedParts(workingParts, result.parts)
              : { parts: result.parts, preservedCount: 0 }
            : mergeStageParts(workingParts, result.parts, stepStage, preserveStep);
        workingParts = merged.parts;
        totalPreserved += merged.preservedCount;
        lastResult = result;
      }
      if (!lastResult) return;
      const nextProportion =
        lastResult.styleMatch?.resolved.proportionMode === "sd"
          ? "sd"
          : lastResult.styleMatch?.resolved.proportionMode === "ld"
            ? "ld"
            : p.rigProfile.proportionMode;
      const nextProject = synthesizeShapeAssetsForProject(
        {
          ...p,
          parts: workingParts,
          provider: lastResult.provider,
          detailMode: mode,
          rigStage: stage,
          styleMatch: lastResult.styleMatch,
          styleSelection: styles,
          rigProfile: {
            ...p.rigProfile,
            proportionMode: nextProportion,
          },
          modelHash:
            lastResult.modelHashes.part_decoder ??
            lastResult.modelHashes.background ??
            p.modelHash,
          modelHashes: { ...p.modelHashes, ...lastResult.modelHashes },
          postprocessVersions: {
            ...p.postprocessVersions,
            parts: lastResult.postprocessVersion,
          },
        },
        data,
        !preserveApproved && (stage === "full" || stage === "base_silhouette"),
      );
      commit(nextProject);
      const preferredIds =
        stage === "base_silhouette"
          ? ["face", "body"]
          : stage === "features_overlay"
            ? ["face_detail", "eyeL_upper", "mouth_lower"]
            : stage === "clothes_overlay"
              ? ["clothes", "acc_glasses"]
              : ["hair_front", "face"];
      if (!workingParts.some((t) => t.id === selected) || stageIdx >= 0) {
        const preferred = preferredIds.find((pid) =>
          workingParts.some((t) => t.id === pid),
        );
        setSelected(preferred ?? workingParts[0]?.id ?? "face");
      }
      setTool("select");
      setTab("prepare");
      setLayersOpen(true);
      setAdvancedPreview(false);
      const overrideCount = countStyleOverrides(styles);
      const propLabel =
        lastResult.styleMatch?.resolved.proportionMode === "sd"
          ? "SD형"
          : "일반 LD";
      const stagePrefix =
        stage === "full"
          ? ""
          : stagesToRun.length > 1
            ? `[1→${stageIdx + 1}단계 자동 적층] `
            : `[${stageLabels[stage]}] `;
      notify(
        `${stagePrefix}${workingParts.length}개 파츠가 ${lastResult.styleMatch ? (overrideCount > 0 ? `명시적 스타일 변경(${overrideCount}개 부위 · ${propLabel})` : `원화 유지 + 가림 보완(${propLabel})`) : mode === "parent" ? "눈·입 통합 모드" : "세부 파츠 모드"}로 준비됐습니다.${totalPreserved ? ` (수정·확인 ${totalPreserved}개 보존)` : ""}`,
      );
    });
  };
  const undo = useCallback(() => {
    if (controller.current || !history.current.length || !projectRef.current)
      return;
    dragSnapshot.current = null;
    future.current.push(projectRef.current);
    const p = history.current.pop()!;
    update({ ...p, revision: projectRef.current.revision + 1 });
    setHistoryCount([history.current.length, future.current.length]);
    setDirty(true);
  }, [update]);
  const redo = useCallback(() => {
    if (controller.current || !future.current.length || !projectRef.current)
      return;
    dragSnapshot.current = null;
    history.current.push(projectRef.current);
    const p = future.current.pop()!;
    update({ ...p, revision: projectRef.current.revision + 1 });
    setHistoryCount([history.current.length, future.current.length]);
    setDirty(true);
  }, [update]);
  const save = () => {
    const p = projectRef.current;
    if (!p) return;
    void task("프로젝트 저장 중", async () => {
      const saved = await saveFile(
        `${safeName(p.name)}.flat2rig`,
        await saveProject(p, { skinning: skinningRef.current }),
      );
      if (saved) {
        setDirty(false);
        setDelivered(true);
        notify("프로젝트를 저장했습니다.");
        celebrate("프로젝트를 저장했습니다", `${safeName(p.name)}.flat2rig · 표정과 움직임 설정 포함`);
      }
    });
  };
  useEffect(() => {
    const keyboard = (e: KeyboardEvent) => {
      const cur = projectRef.current;
      const action = resolveShortcut(e, {
        busy: !!controller.current,
        hasProject: !!cur,
        hasParts: !!cur?.parts.length,
        editTools: tab === "prepare" || (tab === "advanced" && !advancedPreview),
        rigStage: tab === "expressions" || tab === "adjust" || tab === "play",
        modal: !!modal,
      });
      if (!action) return;
      switch (action.type) {
        case "undo":
          e.preventDefault();
          undo();
          return;
        case "redo":
          e.preventDefault();
          redo();
          return;
        case "save":
          e.preventDefault();
          document
            .querySelector<HTMLButtonElement>('[data-action="save"]')
            ?.click();
          return;
        case "open":
          e.preventDefault();
          openInput.current?.click();
          return;
        case "export":
          e.preventDefault();
          setModal("export");
          return;
        case "zoom":
          e.preventDefault();
          if (action.step === 0) setZoom(1);
          else setZoom((z) => clamp(z + action.step * 0.25, 0.25, 4));
          return;
        case "togglePlay":
          e.preventDefault();
          setPlaying((v) => !v);
          return;
        case "expression": {
          if (!cur) return;
          const idx = Number(action.key) - 1;
          const exp =
            cur.expressions.find((item) => item.shortcutKey === action.key) ??
            cur.expressions[idx];
          if (exp) {
            e.preventDefault();
            commitRig(
              selectExpressionPreset(cur, exp.id),
              `표정 '${exp.name}' 전환`,
            );
            if (action.key === "1" || exp.id === "neutral") {
              setParameters({ ...(cur.rigProfile?.neutralParameters ?? REST) });
            }
          }
          return;
        }
        case "tool":
          setToolState(action.tool);
          setNavTool(null);
          return;
        case "nav":
          setNavTool(action.nav);
          return;
        case "brush":
          e.preventDefault();
          setRadius((r) => stepBrushRadius(r, action.delta));
          return;
        case "escape":
          setModal(null);
          setDoneNotice(null);
          setPlaying(false);
          return;
      }
    };
    const unload = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("keydown", keyboard);
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("beforeunload", unload);
    };
  }, [undo, redo, dirty, tab, advancedPreview, modal, commitRig]);
  useEffect(() => {
    if (!project || !project.parts.length) return;
    const showRig = (rig: { id: string; mesh: Mesh; quality?: MeshQualityReport }[]) => {
      setMeshes(new Map(rig.map((r) => [r.id, r.mesh])));
      setMeshWarnings(
        rig.map((r) => r.quality).filter((q): q is MeshQualityReport => !!q && q.warnings.length > 0),
      );
    };
    if (skinningCacheMatches(skinningRef.current, project)) {
      showRig(skinningRef.current.parts);
      setMeshing(false);
      return;
    }
    let active = true;
    setMeshing(true);
    const timer = setTimeout(() => {
      void buildRig(
        project.parts,
        project.width,
        project.height,
        project.landmarks,
        usesAutoGlue(project),
      )
        .then((rig) => {
          if (active) {
            showRig(rig);
            skinningRef.current = skinningCacheFrom(project, rig);
          }
        })
        .catch((e) => {
          if (active) setError(String(e));
        })
        .finally(() => {
          if (active) setMeshing(false);
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    project?.parts,
    project?.landmarks,
    project?.width,
    project?.height,
    project?.source,
    project && usesAutoGlue(project),
  ]);
  const patchPart = (patch: Partial<Part>) => {
    const p = projectRef.current;
    if (!p) return;
    commit({
      ...p,
      parts: p.parts.map((t) => (t.id === selected ? { ...t, ...patch } : t)),
    });
  };
  const toggleVisible = (id: string) => {
    const p = projectRef.current!;
    commit({
      ...p,
      parts: p.parts.map((t) =>
        t.id === id ? { ...t, visible: !t.visible } : t,
      ),
    });
  };
  const toggleGroupVisible = (groupName: string) => {
    const p = projectRef.current;
    if (!p) return;
    const anyVisible = p.parts.some(
      (t) => (t.group || "기타") === groupName && t.visible,
    );
    const nextVisible = !anyVisible;
    commit({
      ...p,
      parts: p.parts.map((t) =>
        (t.group || "기타") === groupName ? { ...t, visible: nextVisible } : t,
      ),
    });
  };
  const commitBrushMask = useCallback(
    (partId: string, mask: Uint8Array, fillMask?: Uint8Array) => {
      const p = projectRef.current;
      if (!p) return;
      commit(
        {
          ...p,
          parts: p.parts.map((t) =>
            t.id === partId
              ? {
                  ...t,
                  status: "draft" as const,
                  provenance: "manual" as const,
                  mask,
                  ...(fillMask ? { fillMask } : {}),
                }
              : t,
          ),
        },
        p,
      );
    },
    [commit],
  );
  const shiftPart = (direction: number) => {
    if (!project) return;
    const index = project.parts.findIndex((p) => p.id === selected),
      target = index + direction;
    if (index < 0 || target < 0 || target >= project.parts.length) return;
    const parts = [...project.parts];
    [parts[index], parts[target]] = [parts[target], parts[index]];
    const normalized = parts.map((item, idx) => ({
      ...item,
      compositeOrder: idx,
    }));
    commit({ ...project, parts: normalized });
  };
  const ensureProvenance = (p: Project): LandmarkProvenance =>
    p.landmarkProvenance ?? {
      eyeL: "estimated",
      eyeR: "estimated",
      mouth: "estimated",
      chin: "estimated",
      crown: "estimated",
    };
  const addDynamicLayer = (
    kind: HairRole | "hat" | "clothes_outer" | "acc_glasses" | "acc_hairpin",
  ) => {
    const p = projectRef.current;
    if (!p) return;
    const added =
      kind === "hair_front" ||
      kind === "hair_side_L" ||
      kind === "hair_side_R" ||
      kind === "hair_back"
        ? newHairPart(kind, p.parts, p.width, p.height)
        : newDynamicPart(kind, p.parts, p.width, p.height);
    const nextParts = insertHairPartInOrder(p.parts, added);
    commit({ ...p, parts: nextParts });
    setSelected(added.id);
    setTool(desktop ? "prompt" : "add");
    notify(
      `${added.name} 레이어를 추가했습니다. ${desktop ? "클릭 보정(P)으로 해당 영역을 클릭하세요." : "브러시로 영역을 칠하세요."}`,
    );
  };
  const applyPromptMaskToParts = (
    parts: Part[],
    targetId: string,
    width: number,
    height: number,
    mask: Uint8Array,
    iouScore: number,
    diagnostics: string[],
    nextPrompts?: PromptPoint[],
  ): Part[] => {
    const targetPart = parts.find((t) => t.id === targetId);
    const shouldSubtractHair =
      subtractHairOnPrompt && !!targetPart && isHairPart(targetPart);
    const targetIsHairStage = !!targetPart && isHairStageLayer(targetPart.id);
    return parts.map((t) => {
      if (t.id === targetId) {
        let nextFill = t.fillMask;
        if (t.fillMask) {
          nextFill = t.fillMask.slice();
          for (let i = 0; i < nextFill.length; i++) {
            if (mask[i] > 0) nextFill[i] = 0;
          }
        }
        return {
          ...t,
          mask,
          ...(nextFill ? { fillMask: nextFill } : {}),
          provenance: "prompted",
          status: "draft",
          ...(nextPrompts ? { prompts: nextPrompts } : {}),
          confidence: iouScore,
          diagnostics,
        };
      }
      if (shouldSubtractHair && isHairPart(t) && t.status !== "approved") {
        const cleaned = cleanSubtractedSiblingMask(t.mask, mask, width, height);
        return cleaned.changed ? { ...t, mask: cleaned.mask } : t;
      }
      if (targetIsHairStage && !isHairStageLayer(t.id)) {
        const n = Math.min(t.mask.length, mask.length);
        let overlap = false;
        for (let i = 0; i < n; i++) {
          if (mask[i] > 0 && t.mask[i] > 0) {
            overlap = true;
            break;
          }
        }
        if (overlap) {
          const nextMask = t.mask.slice();
          const nextFill = t.fillMask
            ? t.fillMask.slice()
            : new Uint8Array(t.mask.length);
          for (let i = 0; i < n; i++) {
            if (mask[i] > 0 && nextMask[i] > 0) {
              if (nextMask[i] > nextFill[i]) nextFill[i] = nextMask[i];
              nextMask[i] = 0;
            }
          }
          return {
            ...t,
            mask: nextMask,
            fillMask: nextFill,
            fillKind:
              t.fillKind && t.fillKind !== "none" ? t.fillKind : "template",
          };
        }
      }
      return t;
    });
  };
  const runPromptRefine = (
    p: Project,
    part: Part,
    nextPrompts: PromptPoint[],
  ) => {
    const jobId = ++analysisJobSeq.current;
    void task("클릭 프롬프트로 마스크 보정 중", async (signal) => {
      const data = pixels(await loadImage(p.source), p.width, p.height);
      const res = await refinePartPrompt(
        data,
        p.width,
        p.height,
        p.landmarks,
        part.id,
        nextPrompts,
        tolerance,
        jobId,
        signal,
      );
      signal.throwIfAborted();
      const latest = projectRef.current;
      if (!latest || jobId !== analysisJobSeq.current || latest.source !== p.source)
        return;
      const chosen = res.candidates[res.bestIndex] ?? res.candidates[0];
      if (!chosen) return;
      setPromptResult(res);
      setPromptCandidateIdx(res.bestIndex);
      commit(
        {
          ...latest,
          parts: applyPromptMaskToParts(
            latest.parts,
            part.id,
            latest.width,
            latest.height,
            chosen.mask,
            chosen.iouScore,
            chosen.diagnostics,
            nextPrompts,
          ),
        },
        p,
      );
      notify(
        `${part.name} 클릭 보정 완료 (IoU ${(chosen.iouScore * 100).toFixed(0)}%, ${
          res.usedFaceCrop ? "얼굴 고해상도 크롭" : "전체 캔버스"
        })`,
      );
    });
  };
  const selectPromptCandidate = (idx: number) => {
    const p = projectRef.current;
    if (!p || !promptResult) return;
    const cand = promptResult.candidates[idx];
    if (!cand) return;
    setPromptCandidateIdx(idx);
    commit({
      ...p,
      parts: applyPromptMaskToParts(
        p.parts,
        promptResult.partId,
        p.width,
        p.height,
        cand.mask,
        cand.iouScore,
        cand.diagnostics,
      ),
    });
  };
  const clearPartPrompts = () => {
    setPromptResult(null);
    setPromptCandidateIdx(0);
    patchPart({ prompts: [] });
  };
  const start = (pt: Point, exclude = false) => {
    const p = projectRef.current;
    if (!p || busy) return;
    if (tool === "landmark") {
      const nearest = (Object.keys(p.landmarks) as LandmarkId[]).sort(
        (a, b) =>
          Math.hypot(p.landmarks[a].x - pt.x, p.landmarks[a].y - pt.y) -
          Math.hypot(p.landmarks[b].x - pt.x, p.landmarks[b].y - pt.y),
      )[0];
      gesture.current = { before: p, landmark: nearest, start: pt, last: pt };
      return;
    }
    if (tool === "face") {
      gesture.current = { before: p, start: pt, last: pt };
      return;
    }
    if (tool === "select") {
      const part = [...p.parts]
        .reverse()
        .find(
          (t) =>
            t.visible &&
            t.status !== "missing" &&
            t.mask[Math.floor(pt.y) * p.width + Math.floor(pt.x)] > 8,
        );
      if (part) setSelected(part.id);
      return;
    }
    const part = p.parts.find((t) => t.id === selected);
    if (!part) return;
    if (tool === "prompt") {
      const nextPrompts: PromptPoint[] = [
        ...(part.prompts ?? []),
        { x: pt.x, y: pt.y, label: exclude ? 0 : 1 },
      ];
      runPromptRefine(p, part, nextPrompts);
      return;
    }
    gesture.current = { before: p, part: selected, start: pt, last: pt };
    const parts = p.parts.map((t) =>
      t.id === selected
        ? {
            ...t,
            status: "draft" as const,
            provenance: "manual" as const,
            mask: t.mask.slice(),
            fillMask: t.fillMask?.slice(),
          }
        : t,
    );
    const active = parts.find((t) => t.id === selected)!;
    paint(active.mask, p.width, p.height, pt, pt, radius, tool === "erase");
    if (tool === "add" && active.fillMask) {
      paint(active.fillMask, p.width, p.height, pt, pt, radius, true);
    }
    update({ ...p, parts, revision: p.revision + 1 });
  };
  const move = (pt: Point) => {
    const g = gesture.current,
      p = projectRef.current;
    if (!g || !p) return;
    if (g.landmark)
      update({
        ...p,
        landmarks: { ...p.landmarks, [g.landmark]: pt },
        landmarkProvenance: {
          ...ensureProvenance(p),
          [g.landmark]: "manual",
        },
        revision: p.revision + 1,
      });
    else if (tool === "face") {
      if (Math.abs(g.start.x - pt.x) > 8 && Math.abs(g.start.y - pt.y) > 8)
        update({
          ...p,
          landmarks: faceBoxLandmarks(g.start, pt),
          landmarkProvenance: {
            eyeL: "manual",
            eyeR: "manual",
            mouth: "manual",
            chin: "manual",
            crown: "manual",
          },
          revision: p.revision + 1,
        });
    } else if (g.part) {
      const part = p.parts.find((t) => t.id === g.part)!;
      paint(part.mask, p.width, p.height, g.last, pt, radius, tool === "erase");
      if (tool === "add" && part.fillMask) {
        paint(part.fillMask, p.width, p.height, g.last, pt, radius, true);
      }
      update({
        ...p,
        parts: p.parts.map((t) => (t.id === g.part ? { ...t } : t)),
        revision: p.revision + 1,
      });
    }
    g.last = pt;
  };
  const end = (pt: Point) => {
    const g = gesture.current;
    if (!g) return;
    move(pt);
    gesture.current = null;
    const p = projectRef.current;
    if (p && p !== g.before) {
      commit(p, g.before);
      if (g.landmark || tool === "face")
        notify(
          "랜드마크를 변경했습니다. 기존 마스크에 반영하려면 파츠 초안을 다시 생성하세요.",
        );
    }
  };
  const defaultFillRadius = (t: Part, p = projectRef.current): number => {
    if (p) {
      return recommendedFillRadius(t, p.landmarks, p.width, p.height);
    }
    if (t.id === "face" || t.id === "neck" || t.id.startsWith("hair_back")) {
      return 36;
    }
    if (isHairPart(t)) {
      return 20;
    }
    return 12;
  };
  const toggleExposureOverlay = (on: boolean) => {
    setExposureOverlay(on);
    if (!on || !project) return;
    if (exposureData && exposureData.parts === project.parts) return;
    if (!desktop) {
      setMessage("노출 맵은 데스크톱 앱(Rust 렌더러)에서만 계산합니다.");
      setExposureOverlay(false);
      return;
    }
    const snapshot = project;
    void task("노출 맵 계산 중 (포즈 포락선 전체)", async () => {
      const ordered = snapshot.parts
        .map((part, i) => ({ part, i }))
        .sort((a, b) => (a.part.compositeOrder ?? a.i) - (b.part.compositeOrder ?? b.i))
        .map(({ part }) => part)
        .filter((part) => part.visible && part.status !== "missing");
      const result = await computeExposureMap(
        ordered,
        snapshot.width,
        snapshot.height,
        snapshot.landmarks,
        usesAutoGlue(snapshot),
      );
      if (!result) return;
      const image = await loadImage(result.heatmap);
      setExposureData({ parts: snapshot.parts, image, result });
      const h = result.summary.holes;
      setMessage(
        `노출 맵 · ${result.summary.poses}포즈 · 노출 숨은 영역 ${result.summary.exposedPxTotal.toLocaleString()}px / ${result.summary.hiddenPxTotal.toLocaleString()}px · 최대 깊이 ${result.summary.maxDepthPx.toFixed(1)}px · 갇힌 구멍 ${h.holePxMax}px(최대 포즈) · 이음새 구멍 ${result.seamHoles}`,
      );
    });
  };
  const exposureImage =
    exposureOverlay && project && exposureData?.parts === project.parts
      ? exposureData.image
      : null;
  const fillPart = () => {
    const p = projectRef.current,
      part = p?.parts.find((t) => t.id === selected);
    if (!p || !part) return;
    const fillRadius = defaultFillRadius(part);
    void task("선택 파츠의 가림 영역 보완 중", async (signal) => {
      const data = pixels(
        await loadImage(part.texture ?? p.source),
        p.width,
        p.height,
      );
      const result = await fillOcclusionNative(
        data,
        part.mask,
        p.width,
        p.height,
        fillRadius,
        part.id,
      );
      signal.throwIfAborted();
      const texture = pixelsCanvas(result.data, p.width, p.height).toDataURL(
        "image/png",
      );
      commit({
        ...p,
        parts: p.parts.map((t) =>
          t.id === selected
            ? {
                ...t,
                fillMask: result.fillMask,
                fillKind: result.fillKind,
                fillRegion: result.fillRegion,
                fillSynth: result.fillSynth,
                fillLines: result.fillLines,
                texture,
                generated: true,
                status: "draft",
              }
            : t,
        ),
      });
      setFillOverlay(true);
      notify(
        result.warning ??
          `경계 2px 침식 내삽(${fillRadius}px, ${result.filledPixels}px)을 분리 보완 레이어에 저장했습니다.`,
      );
    });
  };
  const fillCriticalOcclusions = () => {
    const p = projectRef.current;
    if (!p) return;
    const targets = p.parts.filter(
      (t) =>
        t.status !== "missing" &&
        (t.id === "face" || t.id === "neck" || t.id.startsWith("hair_back")) &&
        t.mask.some((v) => v > 0),
    );
    if (!targets.length) return;
    void task("얼굴·목·뒷머리 가림 영역 일괄 보완 중", async (signal, report) => {
      const updates = new Map<
        string,
        {
          fillMask: Uint8Array;
          fillKind: FillKind;
          fillRegion?: FillRegion;
          fillSynth?: FillSynth;
          fillLines?: FillLines;
          texture: string;
        }
      >();
      for (const [targetIdx, target] of targets.entries()) {
        signal.throwIfAborted();
        report(targetIdx, targets.length, target.name);
        const data = pixels(
          await loadImage(target.texture ?? p.source),
          p.width,
          p.height,
        );
        const result = await fillOcclusionNative(
          data,
          target.mask,
          p.width,
          p.height,
          defaultFillRadius(target),
          target.id,
        );
        const texture = pixelsCanvas(result.data, p.width, p.height).toDataURL(
          "image/png",
        );
        updates.set(target.id, {
          fillMask: result.fillMask,
          fillKind: result.fillKind,
          fillRegion: result.fillRegion,
          fillSynth: result.fillSynth,
          fillLines: result.fillLines,
          texture,
        });
      }
      signal.throwIfAborted();
      commit({
        ...p,
        parts: p.parts.map((t) => {
          const u = updates.get(t.id);
          return u
            ? {
                ...t,
                fillMask: u.fillMask,
                fillKind: u.fillKind,
                fillRegion: u.fillRegion,
                fillSynth: u.fillSynth,
                fillLines: u.fillLines,
                texture: u.texture,
                generated: true,
                status: t.status === "approved" ? "approved" : "draft",
              }
            : t;
        }),
      });
      setFillOverlay(true);
      notify(
        `${updates.size}개 주요 파츠(얼굴·목·뒷머리)의 가림 영역을 모션 비례 반경으로 침식 보완했습니다.`,
      );
    });
  };
  const clearFillMask = () => {
    patchPart({
      fillMask: undefined,
      fillKind: "none",
      fillRegion: undefined,
      fillSynth: undefined,
      fillLines: undefined,
      texture: undefined,
      generated: false,
      status: "draft",
    });
    notify("분리된 가림 보완 영역을 제거했습니다.");
  };
  const replacePart = (file?: File) => {
    if (!file || !project) return;
    void task("파츠 이미지 교체 중", async (signal) => {
      const replacement = await readImage(file);
      const img = await loadImage(replacement.source);
      if (img.width !== project.width || img.height !== project.height)
        throw new Error(
          `파츠 PNG는 작업 캔버스와 같은 ${project.width} × ${project.height}px여야 합니다.`,
        );
      signal.throwIfAborted();
      const data = pixels(img, project.width, project.height),
        mask = Uint8Array.from(
          { length: project.width * project.height },
          (_, i) => data[i * 4 + 3],
        );
      patchPart({
        mask,
        fillMask: undefined,
        fillKind: "external",
        fillRegion: undefined,
        fillSynth: undefined,
        provenance: "manual",
        texture: replacement.source,
        generated: true,
        status: "draft",
      });
      notify("파츠 이미지를 교체했습니다.");
    });
  };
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
  const output = (kind: "bundle" | "psd") => {
    if (!project) return;
    setModal(null);
    void task(
      kind === "bundle" ? "Cubism 인계 패키지 생성 중" : "레이어드 PSD 생성 중",
      async (signal) => {
        const bytes =
          kind === "bundle"
            ? await exportBundle(project, csv)
            : await exportPsd(project);
        signal.throwIfAborted();
        const saved = await saveFile(
          `${safeName(project.name)}${kind === "bundle" ? "_cubism.zip" : "_import.psd"}`,
          bytes,
        );
        if (saved) {
          setDelivered(true);
          notify(
            kind === "bundle"
              ? "PSD · 파츠 PNG · 리깅 초안 · 가이드를 내보냈습니다."
              : "레이어드 PSD를 내보냈습니다.",
          );
          celebrate(
            kind === "bundle" ? "Cubism 인계 패키지를 내보냈습니다" : "레이어드 PSD를 내보냈습니다",
            `파츠 ${project.parts.length}개 · Cubism Editor 가져오기는 직접 확인이 필요합니다`,
          );
        }
      },
    );
  };
  const exportArtPsdForEdit = () => {
    const cur = projectRef.current;
    if (!cur || !cur.parts.length) return;
    setModal(null);
    void task("외부 편집용 PSD 생성 중", async (signal) => {
      const bytes = exportEditableArtPsd(cur);
      signal.throwIfAborted();
      const saved = await saveFile(`${safeName(cur.name)}_art.psd`, bytes);
      if (saved) {
        notify(
          "외부 편집용 PSD를 내보냈습니다. PhotoCraft 등에서 수정 후 '수정된 PSD 다시 가져오기'로 반영하세요.",
        );
        celebrate("외부 편집용 PSD를 내보냈습니다", "수정한 뒤 다시 가져오면 리깅 설정은 유지됩니다", {
          label: "수정본 가져오기",
          onSelect: () => reimportPsdInput.current?.click(),
        });
      }
    });
  };
  const inspectArtPsdReimport = (file?: File) => {
    const cur = projectRef.current;
    if (!file || !cur) return;
    void task("수정된 PSD 분석 중", async (signal) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      signal.throwIfAborted();
      const report = analyzeArtPsdReimport(cur, bytes);
      signal.throwIfAborted();
      setPendingArtReimport({ fileName: file.name, bytes, report });
      setModal("artReimport");
    });
  };
  const confirmArtPsdReimport = () => {
    const cur = projectRef.current;
    if (!cur || !pendingArtReimport) return;
    try {
      const { project: updated, report } = applyArtPsdReimport(cur, pendingArtReimport.bytes);
      commit(updated, cur);
      setPendingArtReimport(null);
      setModal(null);
      const hiddenCnt = report.parts.filter((p) => p.status === "hiddenOnlyChanged").length;
      const visibleCnt = report.parts.filter((p) => p.status === "visibleChanged").length;
      const addedCnt = report.parts.filter((p) => p.status === "added").length;
      const removedCnt = report.parts.filter((p) => p.status === "removed").length;
      notify(
        `수정된 PSD를 반영했습니다 (숨은 영역 ${hiddenCnt} · 가시 변경 ${visibleCnt} · 추가 ${addedCnt} · 제거 ${removedCnt}).`,
      );
    } catch (e) {
      setError(String(e));
    }
  };
  const part = project?.parts.find((p) => p.id === selected),
    approved =
      project?.parts.filter((p) => p.status === "approved").length ?? 0;
  const total = project?.parts.length ?? 0;
  useEffect(() => {
    // A hidden-area target only makes sense on a part that has hidden pixels.
    if (editTarget === "hidden" && !(part && partHasFill(part))) setEditTarget("visible");
  }, [editTarget, part]);
  const isRigStage = tab === "expressions" || tab === "adjust" || tab === "play";
  const preview = isRigStage || (tab === "advanced" && advancedPreview);
  const changeTab = (t: AppTab) => {
    setTab(t);
    setVisited((v) => (v.has(t) ? v : new Set(v).add(t)));
    setLayersOpen(t === "prepare" || t === "advanced");
    if (t === "expressions" || t === "adjust" || t === "play") {
      setOriginal(false);
      setOverlay(false);
      setFillOverlay(false);
      setCompareDiff(false);
      setSolo(false);
      if (t !== "play") setPlaying(false);
    } else if (t === "prepare") {
      setPlaying(false);
      setAdvancedPreview(false);
    } else if (t === "advanced" && !advancedPreview) {
      setPlaying(false);
    }
  };
  // ---- T11a workspace shell helpers -------------------------------------------------------
  const rows = project ? layerRows(project.parts) : [];
  const layerProject = !!project && !isExperimentalAutoProject(project);
  /** Start screen or PSD mapping: one task fills the window, so the editing panels stay away. */
  const focusMode = !project || !!psdSession;
  const stepCtx = { hasParts: total > 0, visited, delivered };
  const remaining = project ? unreviewedCount(project.parts) : 0;
  const rowParts = rows.map((row) => row.part);
  const goToUnreviewed = () => {
    const id = nextUnreviewed(rowParts, selected);
    if (!id) return;
    setSelected(id);
    requestAnimationFrame(() =>
      document.querySelector(`.lp-row[data-part-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" }),
    );
  };
  const toggleApproved = () => {
    if (!part) return;
    if (part.status === "approved") {
      patchPart({ status: "draft" });
      return;
    }
    patchPart({ status: "approved" });
    if (nextUnreviewed(rowParts, part.id)) goToUnreviewed();
    else celebrate("모든 파츠를 확인했습니다", `확인 ${approved + 1} · 원본에 없음 ${total - approved - 1}`, {
      label: "표정 고르기",
      onSelect: () => changeTab("expressions"),
    });
  };
  const expressionIndex = Math.max(
    0,
    project?.expressions.findIndex((e) => e.id === project.activeExpressionId) ?? 0,
  );
  const stepExpression = (delta: 1 | -1) => {
    if (!project?.expressions.length) return;
    const n = project.expressions.length;
    const exp = project.expressions[(expressionIndex + delta + n) % n];
    commitRig(selectExpressionPreset(project, exp.id), `표정 '${exp.name}' 전환`);
    if (exp.id === "neutral") setParameters({ ...(project.rigProfile?.neutralParameters ?? REST) });
  };
  const resetToNeutral = () => {
    if (!project) return;
    setPlaying(false);
    setParameters({ ...(project.rigProfile?.neutralParameters ?? REST) });
    commitRig(
      selectExpressionPreset(project, project.expressions[0]?.id ?? "neutral"),
      "기본 상태로 복귀했습니다.",
    );
  };
  const taskProgress = combineProgress(outerProgress, innerProgress);
  const zoomIn = () => setZoom((z) => clamp(z + 0.25, 0.25, 4));
  const zoomOut = () => setZoom((z) => clamp(z - 0.25, 0.25, 4));
  const addEmptyPart = () => {
    if (!project) return;
    const p = newPart(project.width, project.height);
    commit({ ...project, parts: [...project.parts, p] });
    setSelected(p.id);
    setTool("add");
  };
  const openUpdates = () => {
    if (!updateInfo && !checkingUpdate) void runUpdateCheck();
    setModal("updates");
  };
  const openModels = () => {
    if (desktop) void getModelStatus().then(setModelStatus).catch(() => {});
    setModal("models");
  };
  const openSample = () => {
    void demoFile().then(openImage);
  };
  const openSpriteGuide = () => {
    setGuideZoom("fit");
    setModal("spriteGuide");
  };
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
  const isBusy = !!busy;
  const menus: MenuDef[] = [
    {
      id: "file",
      label: "파일",
      items: [
        { label: "열기 (PSD · 프로젝트)…", shortcut: "Ctrl+O", disabled: isBusy, onSelect: () => openInput.current?.click() },
        { label: "See-through로 분해 (외부 도구)…", disabled: isBusy, onSelect: () => void runSeeThroughDecompose() },
        { label: "See-through 외부 도구 설정…", disabled: isBusy, onSelect: openSeeThroughSettings },
        "separator",
        { label: "저장", shortcut: "Ctrl+S", disabled: !project || isBusy, onSelect: save },
        { label: "내보내기…", shortcut: "Ctrl+E", disabled: !total || isBusy, onSelect: () => setModal("export") },
        { label: "외부 편집용 PSD 내보내기 (PhotoCraft)…", disabled: !total || isBusy, onSelect: exportArtPsdForEdit },
        { label: "수정된 PSD 다시 가져오기…", disabled: !total || isBusy, onSelect: () => reimportPsdInput.current?.click() },
        { label: "현재 표정 PNG 저장", disabled: !total || isBusy, onSelect: exportCurrentFramePng },
        "separator",
        {
          label: csv ? "Cubism CSV 샘플 연결됨 · 다시 연결…" : "Cubism CSV 샘플 연결…",
          disabled: isBusy,
          onSelect: () => csvInput.current?.click(),
        },
      ],
    },
    {
      id: "edit",
      label: "편집",
      items: [
        { label: "실행 취소", shortcut: "Ctrl+Z", disabled: !historyCount[0] || isBusy, onSelect: undo },
        { label: "다시 실행", shortcut: "Ctrl+Shift+Z", disabled: !historyCount[1] || isBusy, onSelect: redo },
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
        { label: "마스크 색상 표시", checked: overlay, disabled: !project || preview, onSelect: () => setOverlay((v) => !v) },
        { label: "선택 파츠만 보기", checked: solo, disabled: !total || preview, onSelect: () => setSolo((v) => !v) },
        "separator",
        { label: "어두운 작업 공간", checked: theme === "dark", onSelect: () => setTheme((v) => (v === "dark" ? "light" : "dark")) },
        { label: "패널 도크", checked: dockOpen, onSelect: () => setDockOpen((v) => !v) },
      ],
    },
    {
      id: "experimental",
      label: "실험",
      items: [
        { label: "단일 이미지 자동 분리 열기 (PNG · JPG)…", disabled: isBusy, onSelect: () => input.current?.click() },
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
  return (
    <div
      className={`app ws-app${dragging ? " is-dragging" : ""}${focusMode ? " is-focus" : ""}`}
      data-theme={theme}
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        dragDepth.current++;
        if (!busy && !modal) setDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = busy || modal ? "none" : "copy";
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        if (busy || modal) return;
        const files = Array.from(e.dataTransfer.files);
        if (files.length !== 1) {
          setError("PNG, JPG 이미지, 레이어 PSD 또는 .flat2rig 파일 한 개를 놓으세요.");
          return;
        }
        openIncomingFile(files[0]);
      }}
    >
      {dragging && (
        <div className="drop-target" role="status" aria-live="polite">
          <div className="drop-card">
            <ImagePlus size={22} />
            <strong>레이어 PSD · 일러스트 · 프로젝트 놓기</strong>
            <span>PSD · PNG · JPG · .flat2rig 한 개</span>
          </div>
        </div>
      )}
      <input
        aria-label="이미지 파일 입력"
        ref={input}
        type="file"
        hidden
        accept="image/png,image/jpeg"
        onChange={(e) => {
          openImage(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        aria-label="레이어 PSD 파일 입력"
        ref={psdInput}
        type="file"
        hidden
        accept=".psd,image/vnd.adobe.photoshop"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) openPsd(file);
        }}
      />
      <input
        aria-label="파일 열기 입력"
        ref={openInput}
        type="file"
        hidden
        accept=".psd,.flat2rig,image/vnd.adobe.photoshop"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) openIncomingFile(file);
        }}
      />
      <input
        aria-label="수정된 PSD 다시 가져오기 입력"
        ref={reimportPsdInput}
        type="file"
        hidden
        accept=".psd,image/vnd.adobe.photoshop"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) inspectArtPsdReimport(file);
        }}
      />
      <input
        aria-label="프로젝트 파일 입력"
        ref={projectInput}
        type="file"
        hidden
        accept=".flat2rig"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) openProjectFile(file);
        }}
      />
      <input
        aria-label="파츠 PNG 입력"
        ref={partInput}
        type="file"
        hidden
        accept="image/png"
        onChange={(e) => {
          replacePart(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        aria-label="Cubism CSV 샘플 입력"
        ref={csvInput}
        type="file"
        hidden
        accept=".csv"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f)
            void task("CSV 형식 확인 중", async () => {
              const t = readCsvTemplate(await f.text());
              setCsv(t);
              notify(
                "CSV 샘플을 연결했습니다. 이 세션의 내보내기에 적용됩니다.",
              );
            });
        }}
      />
      <header className="ws-titlebar topbar">
        <MenuBar menus={menus}>
          <a className="brand ws-brand" href="#" onClick={(e) => e.preventDefault()} aria-label="flat2rig">
            <BrandMark />
          </a>
        </MenuBar>
        <span className="project-title ws-title">
          {project?.name ?? "새 프로젝트"}
          {dirty && <i className="dirty-dot" aria-label="저장하지 않은 변경" />}
          <span className="version">v{appVersion}</span>
        </span>
        <div className="header-actions ws-actions">
          {updateInfo?.status === "available" && (
            <button
              className="compact-pill active"
              disabled={!!busy}
              onClick={openUpdates}
              title="앱 버전 확인 및 자동 업데이트"
            >
              <RefreshCw size={14} className={checkingUpdate ? "spin" : ""} />
              <span className="ws-btn-text">
                {updateInfo.latestVersion ? `업데이트 v${updateInfo.latestVersion}` : "업데이트"}
              </span>
            </button>
          )}
          <button
            className="icon-button"
            aria-label="사용 가이드"
            title="사용 가이드"
            onClick={() => setModal("help")}
          >
            <CircleHelp size={17} />
          </button>
          <button
            data-action="save"
            disabled={!project || !!busy}
            onClick={save}
            title="저장 (Ctrl+S)"
          >
            <Save size={15} />
            저장
          </button>
          <button
            data-action="header-export"
            disabled={!total || !!busy}
            onClick={() => setModal("export")}
            title="내보내기 (Ctrl+E)"
          >
            <Upload size={15} />
            내보내기
          </button>
        </div>
      </header>
      {!focusMode && <OptionsBar
        tab={tab}
        tool={tool}
        navTool={navTool}
        preview={preview}
        isRigStage={isRigStage}
        hasProject={!!project}
        busy={!!busy}
        radius={radius}
        onRadius={setRadius}
        onTool={setTool}
        editTarget={editTarget}
        selectedName={!preview ? part?.name : undefined}
        selectedColor={part?.color}
        canUndo={!!historyCount[0]}
        canRedo={!!historyCount[1]}
        onUndo={undo}
        onRedo={redo}
        toggles={viewToggles}
        zoom={zoom}
        onZoomOut={zoomOut}
        onZoomIn={zoomIn}
        onFit={() => setZoom(1)}
      />}
      <div
        className={`ws-body${dockOpen && (propsOpen || layersOpen) ? "" : " is-dock-collapsed"}`}
      >
        {!focusMode && <Toolbox
          tool={tool}
          navTool={navTool}
          editEnabled={!preview}
          hasParts={!!total}
          hasProject={!!project}
          busy={!!busy}
          onTool={setTool}
          onNav={setNavTool}
        />}
        <main className="ws-center editor">
          {!focusMode && project && (
            <div className="ws-doctabs">
              <div className="ws-doctab is-active" title={`${project.name} · ${project.width} × ${project.height}px`}>
                <FileImage size={13} />
                <span className="ws-doctab-name">{project.name}</span>
                <span className="ws-doctab-mode">{captionMode}</span>
              </div>
              <StepNav tab={tab} ctx={stepCtx} busy={!!busy} onTab={changeTab} />
            </div>
          )}
          <div className={`stage ${busy ? "working" : ""}`} aria-busy={busy ? true : undefined}>
            {psdSession && (
              <PsdMappingPanel
                session={psdSession}
                busy={!!busy}
                onChange={(mappings) => setPsdSession((s) => (s ? { ...s, mappings } : s))}
                onToggleSeeThroughOrder={(applySeeThroughOrderFix) =>
                  setPsdSession((s) => (s ? { ...s, applySeeThroughOrderFix } : s))
                }
                onGenerate={generateFromPsd}
                onCancel={() => {
                  setPsdSession(null);
                  notify("PSD 매핑을 취소했습니다. 현재 작업은 그대로입니다.");
                }}
              />
            )}
            {project ? (
              <Viewport
                project={project}
                selected={selected}
                tool={tool}
                radius={radius}
                zoom={zoom}
                original={original}
                overlay={overlay}
                fillOverlay={fillOverlay}
                exposureOverlay={tab === "advanced" ? exposureImage : null}
                compareDiff={compareDiff}
                wire={wire}
                solo={solo}
                textureViewMode={textureViewMode}
                preview={preview}
                playing={playing}
                cleanStage={tab === "play"}
                parameters={parameters}
                meshes={meshes}
                sharedTextures={projectTextures}
                onStart={start}
                onMove={move}
                onEnd={end}
                onCommitMask={commitBrushMask}
                navTool={navTool}
                onZoomStep={(d) => (d > 0 ? zoomIn() : zoomOut())}
              />
            ) : psdSession ? null : (
              <div
                className="welcome"
                role="region"
                aria-label="일러스트 드롭 영역"
              >
                <div className="welcome-drop-zone">
                  <BrandLoop />
                  <h1>캐릭터 PSD를 움직이게</h1>
                  <p>
                    파츠별 레이어 PSD를 열면 눈 · 입 · 표정을 자동으로 준비합니다.
                    <br />
                    여기에 끌어 놓거나 Ctrl+V로 붙여 넣어도 됩니다.
                  </p>
                  <button
                    className="primary large"
                    data-action="open-psd"
                    disabled={!!busy}
                    onClick={() => psdInput.current?.click()}
                  >
                    <Layers size={18} />
                    레이어 PSD 열기
                  </button>
                  <div className="welcome-alt">
                    <button disabled={!!busy} onClick={() => projectInput.current?.click()}>
                      <FolderOpen size={14} />
                      저장한 프로젝트 열기
                    </button>
                    <button
                      data-action="open-seethrough"
                      disabled={!!busy}
                      onClick={() => void runSeeThroughDecompose()}
                      title="그림 한 장을 외부 See-through 도구로 레이어 PSD로 나눕니다"
                    >
                      <ImagePlus size={14} />
                      See-through로 그림 분해
                    </button>
                  </div>
                  <details className="welcome-experimental">
                    <summary>PSD가 없나요? 실험 기능 · 그림 한 장 자동 분리</summary>
                    <p className="welcome-exp-note">
                      내장 규칙 기반 자동 분리는 빠른 시연·오프라인 폴백용입니다. 정확한 파츠 분리와 숨은
                      영역은 레이어 PSD 또는 See-through 분해를 권장합니다.
                    </p>
                    <div className="welcome-exp-actions">
                      <button
                        className="text-button"
                        disabled={!!busy}
                        onClick={() => input.current?.click()}
                      >
                        <ImagePlus size={14} />
                        일러스트 한 장(PNG · JPG) 자동 분리 열기
                      </button>
                      <button
                        className="text-button"
                        disabled={!!busy}
                        onClick={openSample}
                      >
                        샘플 일러스트로 자동 분리 체험
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  </details>
                  <button
                    className="text-button guide-link-btn"
                    disabled={!!busy}
                    onClick={openSpriteGuide}
                  >
                    <CircleHelp size={14} />
                    어떤 그림을 준비해야 하나요?
                  </button>
                </div>
              </div>
            )}
            {busy && (
              <div className="busy-overlay" aria-busy="true">
                <div>
                  <CatProgress
                    label={busy}
                    fraction={taskProgress.fraction}
                    step={taskProgress.step}
                  />
                  <strong>{busy}</strong>
                  <p>이미지는 이 기기에서 처리됩니다.</p>
                  <button
                    onClick={() => {
                      controller.current?.abort();
                      void cancelAnalysis();
                      setBusy("취소 요청됨 · 처리 결과 폐기 대기");
                    }}
                  >
                    취소
                  </button>
                </div>
              </div>
            )}
            {doneNotice && !busy && (
              <DoneToast key={doneNotice.id} notice={doneNotice} onClose={() => setDoneNotice(null)} />
            )}
          </div>
          {!focusMode && project && isRigStage && total > 0 && (
            <TransportBar
              playing={playing}
              busy={!!busy}
              expression={project.expressions[expressionIndex]?.name ?? "기본"}
              index={expressionIndex}
              count={project.expressions.length}
              onTogglePlay={() => setPlaying((v) => !v)}
              onStep={stepExpression}
              onReset={resetToNeutral}
            />
          )}
        </main>
        {!focusMode && <aside className="ws-dock" aria-label="패널 도크">
          {dockOpen && (propsOpen || layersOpen) && (
            <div className="ws-dock-panels">
              {propsOpen && (
                <section className="ws-panel ws-props inspector" aria-label="속성">
                  <div className="ws-panel-head">
                    <span>
                      <SlidersHorizontal size={14} />
                      {tab === "prepare"
                        ? "준비 · 파츠 확인"
                        : tab === "expressions"
                          ? "표정 고르기 · 저장"
                          : tab === "adjust"
                            ? "눈 · 입 · 고개 조정"
                            : tab === "play"
                              ? "재생 · 저장"
                              : "고급 · 파츠 · Cubism"}
                    </span>
                  </div>
                  <div className="inspector-scroll" key={tab}>
            {tab === "expressions" && project ? (
              <ExpressionPanel
                project={project}
                parameters={parameters}
                partTextures={projectTextures.partTextures}
                meshes={meshes}
                substituteTextures={projectTextures.substituteTextures}
                busy={!!busy}
                onCommit={commitRig}
                onBeginDrag={beginDrag}
                onPreviewDrag={previewDrag}
                onCommitDrag={commitDrag}
                onResetPoseToNeutral={() =>
                  setParameters({
                    ...(project.rigProfile?.neutralParameters ?? REST),
                  })
                }
                onOpenAdvancedParts={(partId) => {
                  if (partId) setSelected(partId);
                  setAdvancedPreview(false);
                  changeTab("advanced");
                }}
              />
            ) : tab === "adjust" && project ? (
              <AdjustPanel
                project={project}
                parameters={parameters}
                onChangeParameters={setParameters}
                partTextures={projectTextures.partTextures}
                meshes={meshes}
                substituteTextures={projectTextures.substituteTextures}
                busy={!!busy}
                onCommit={commitRig}
                onBeginDrag={beginDrag}
                onPreviewDrag={previewDrag}
                onCommitDrag={commitDrag}
                onRegenerateShapeAssets={regenerateShapeAssets}
                onOpenAdvancedParts={(partId) => {
                  if (partId) setSelected(partId);
                  setAdvancedPreview(false);
                  changeTab("advanced");
                }}
              />
            ) : tab === "play" && project ? (
              <PlaybackPanel
                project={project}
                busy={!!busy}
                onCommit={commitRig}
                onBeginDrag={beginDrag}
                onPreviewDrag={previewDrag}
                onCommitDrag={commitDrag}
                onExportPng={exportCurrentFramePng}
              />
            ) : (
              <>
                {tab === "advanced" && (
                  <section>
                    <div className="section-title">
                      <span>00</span>
                      <h2>고급 작업 보기</h2>
                    </div>
                    <div className="seg" role="group" aria-label="고급 작업 보기">
                      <button
                        className={!advancedPreview ? "active" : ""}
                        disabled={!!busy}
                        onClick={() => {
                          setAdvancedPreview(false);
                          setPlaying(false);
                        }}
                      >
                        파츠 · 마스크 보정
                      </button>
                      <button
                        className={advancedPreview ? "active" : ""}
                        disabled={!total || !!busy}
                        onClick={() => setAdvancedPreview(true)}
                      >
                        메쉬 · 파라미터 확인
                      </button>
                    </div>
                  </section>
                )}
                {tab === "prepare" && project && layerProject && (
                  <LayerPreparePanel
                    project={project}
                    busy={!!busy}
                    remaining={remaining}
                    onAnalyze={() => runFaceAnalysis(null, false)}
                    onReview={() => {
                      if (!part || part.status === "approved" || part.status === "missing") goToUnreviewed();
                      document.querySelector(".part-section")?.scrollIntoView({ block: "start" });
                    }}
                    onSelectFace={selectFaceCandidate}
                  />
                )}
                {tab === "prepare" && !layerProject && (
                <>
                {isExperimentalAutoProject(project) && (
                  <div className="exp-banner" role="note">
                    <div className="exp-banner-head">
                      <AlertCircle size={14} />
                      <strong>실험 경로 · 내장 단일 이미지 자동 분리</strong>
                    </div>
                    <p>
                      규칙 기반 자동 분리는 시연·폴백용이며 경계·숨은 영역 오차가 남을 수 있습니다. 정확한
                      파츠 분리는 레이어 PSD 또는 See-through 분해를 권장합니다.
                    </p>
                    <div className="two-buttons compact">
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => psdInput.current?.click()}
                      >
                        레이어 PSD 열기
                      </button>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => void runSeeThroughDecompose()}
                      >
                        See-through로 분해
                      </button>
                    </div>
                  </div>
                )}
                <section>
                  <div className="section-title">
                    <span>01</span>
                    <h2>얼굴 · 파츠 초안</h2>
                  </div>
                  <p className="muted">
                    자동 검출 후 수동 드래그로 눈·입·crown을 보정하세요.
                  </p>
                  <button
                    className="full"
                    disabled={!project || !!busy}
                    onClick={() => runFaceAnalysis(null, false)}
                  >
                    <ScanFace size={15} />
                    얼굴 · 랜드마크 자동 검출
                  </button>
                  {project?.analysisNote && (
                    <div
                      className={`analysis-banner status-${project.analysisStatus ?? "idle"}`}
                    >
                      <span>{project.analysisNote}</span>
                    </div>
                  )}
                  {project?.faceCandidates && project.faceCandidates.length > 1 && (
                    <div className="candidate-list">
                      <span className="field-label">
                        검출된 얼굴 후보 ({project.faceCandidates.length})
                      </span>
                      <div className="candidate-pills">
                        {project.faceCandidates.map((cand) => (
                          <button
                            key={cand.id}
                            className={`compact-pill ${
                              (project.selectedFaceId ?? 0) === cand.id
                                ? "active"
                                : ""
                            }`}
                            disabled={!!busy}
                            onClick={() => selectFaceCandidate(cand.id)}
                          >
                            #{cand.id + 1} · {Math.round(cand.score * 100)}%
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {project?.landmarkProvenance && (
                    <div className="provenance-row">
                      {(["eyeR", "eyeL", "mouth", "chin", "crown"] as LandmarkId[]).map(
                        (k) => {
                          const src = project.landmarkProvenance![k];
                          return (
                            <span
                              key={k}
                              className={`prov-chip prov-${src}`}
                              title={`${k}: ${src}`}
                            >
                              {k}·{src === "manual" ? "수동" : src === "estimated" ? "추정" : "모델"}
                            </span>
                          );
                        },
                      )}
                    </div>
                  )}
                  <details className="ux-more">
                  <summary>분리 세부 설정</summary>
                  <label className="field-label">
                    배경 제거
                    <span>
                      {modelPath
                        ? "ONNX"
                        : tolerance === 0
                          ? "알파 유지"
                          : "테두리 색상"}
                    </span>
                  </label>
                  <input
                    aria-label="배경 제거 허용값"
                    type="range"
                    min="0"
                    max="120"
                    value={tolerance}
                    disabled={!!busy}
                    onChange={(e) => setTolerance(+e.target.value)}
                  />
                  <div className="range-ends">
                    <span>유지</span>
                    <span>유사색 제거 {tolerance}</span>
                  </div>
                  <div className="field-label">
                    분할 단위
                    <span>{detailMode === "parent" ? "통합(눈·입)" : "세부 파츠"}</span>
                  </div>
                  <div className="seg" role="group" aria-label="분할 단위">
                    <button
                      className={detailMode === "detail" ? "active" : ""}
                      disabled={!!busy}
                      onClick={() => {
                        if (detailMode !== "detail") {
                          setDetailMode("detail");
                          if (total > 0) setModal("regenerate");
                        }
                      }}
                    >
                      세부 파츠
                    </button>
                    <button
                      className={detailMode === "parent" ? "active" : ""}
                      disabled={!!busy}
                      onClick={() => {
                        if (detailMode !== "parent") {
                          setDetailMode("parent");
                          if (total > 0) setModal("regenerate");
                        }
                      }}
                    >
                      눈·입 통합
                    </button>
                  </div>
                  <div className="check-options">
                    {detailMode === "detail" && (
                      <label>
                        <input
                          type="checkbox"
                          checked={templateMode}
                          disabled={!!busy}
                          onChange={(e) => {
                            setTemplateMode(e.target.checked);
                            if (total > 0) setModal("regenerate");
                          }}
                        />
                        실루엣 스타일 매칭 (LD/SD 모션 보완)
                      </label>
                    )}
                    <label>
                      <input
                        type="checkbox"
                        checked={hairSplit}
                        disabled={!!busy}
                        onChange={(e) => {
                          setHairSplit(e.target.checked);
                          if (total > 0) setModal("regenerate");
                        }}
                      />
                      다중 머리카락 분리 (앞·옆·뒷머리)
                    </label>
                  </div>
                  {detailMode === "detail" && templateMode && (
                    <div className="template-match-box">
                      <div className="template-match-header">
                        <span>분리 · 보완 방식</span>
                        {project?.styleMatch && (
                          <em>
                            {project.styleMatch.resolved.proportionMode === "sd"
                              ? "SD형"
                              : "일반 LD"}
                            {" · "}
                            {countStyleOverrides(project.styleSelection) > 0
                              ? `스타일 변경 (${countStyleOverrides(project.styleSelection)}개)`
                              : "원화 유지"}
                          </em>
                        )}
                      </div>
                      <div className="seg" style={{ marginBottom: 8 }}>
                        <button
                          className={styleMode === "preserve" ? "active" : ""}
                          disabled={!!busy}
                          onClick={() => setStyleMode("preserve")}
                        >
                          원화 유지 (기본)
                        </button>
                        <button
                          className={styleMode === "override" ? "active" : ""}
                          disabled={!!busy}
                          onClick={() => setStyleMode("override")}
                        >
                          스타일 변경
                        </button>
                      </div>
                      <div className="style-preset-grid">
                        {(styleMode === "preserve"
                          ? TEMPLATE_STYLE_CATALOG.slice(0, 1)
                          : TEMPLATE_STYLE_CATALOG
                        ).map((cat) => {
                          const curVal = styleSelection[cat.key] ?? "auto";
                          const matchedId = project?.styleMatch?.resolved?.[cat.key];
                          const matchedOpt = matchedId
                            ? cat.options.find((o) => o.id === matchedId)?.label
                            : undefined;
                          return (
                            <label key={cat.key} className="style-preset-field">
                              <span>
                                {cat.label}
                                {curVal === "auto" && matchedOpt && (
                                  <small> · {matchedOpt}</small>
                                )}
                              </span>
                              <select
                                aria-label={cat.label}
                                value={curVal}
                                disabled={!!busy}
                                onChange={(e) =>
                                  setStyleSelection((prev) => ({
                                    ...prev,
                                    [cat.key]: e.target.value,
                                  }))
                                }
                              >
                                {cat.options.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          );
                        })}
                      </div>
                      {styleMode === "preserve" && (
                        <small className="subtle-hint" style={{ display: "block", marginTop: 6 }}>
                          원화의 선과 색을 그대로 유지하고 가려진 모션 영역만 보완합니다.
                        </small>
                      )}
                      {total > 0 && (
                        <button
                          className="full"
                          disabled={!project || !!busy}
                          onClick={() => {
                            const activeStage =
                              project?.rigStage === "base_silhouette" ||
                              project?.rigStage === "features_overlay" ||
                              project?.rigStage === "clothes_overlay" ||
                              project?.rigStage === "hair_overlay"
                                ? project.rigStage
                                : "full";
                            generate(
                              undefined,
                              styleMode === "preserve"
                                ? { proportionMode: styleSelection.proportionMode ?? "auto" }
                                : styleSelection,
                              true,
                              activeStage,
                            );
                          }}
                        >
                          <RefreshCw size={14} />
                          {styleMode === "preserve"
                            ? "원화 유지 모드로 다시 적용 (수정·확인 파츠 유지)"
                            : "선택 스타일 적용 (수정·확인 파츠 유지)"}
                        </button>
                      )}
                    </div>
                  )}
                  </details>
                  {(() => {
                    const s1Done =
                      project?.parts.some(
                        (t) => partPipelineStage(t.id) === "base_silhouette",
                      ) ?? false;
                    const s2Done =
                      project?.parts.some(
                        (t) => partPipelineStage(t.id) === "features_overlay",
                      ) ?? false;
                    const s3Done =
                      project?.parts.some(
                        (t) => partPipelineStage(t.id) === "clothes_overlay",
                      ) ?? false;
                    const s4Done =
                      project?.parts.some(
                        (t) => partPipelineStage(t.id) === "hair_overlay",
                      ) ?? false;
                    const stageItems: Array<{
                      key:
                        | "base_silhouette"
                        | "features_overlay"
                        | "clothes_overlay"
                        | "hair_overlay";
                      shortLabel: string;
                      buttonLabel: string;
                      tooltip: string;
                      done: boolean;
                    }> = [
                      {
                        key: "base_silhouette",
                        shortLabel: "1 소체",
                        buttonLabel: "1단계 · 실루엣 소체",
                        tooltip:
                          "구멍·잔선 없는 순수 SD/LD 실루엣(몸·목·얼굴·눈흰자·입내부)만 먼저 생성합니다",
                        done: s1Done,
                      },
                      {
                        key: "features_overlay",
                        shortLabel: "2 이목구비",
                        buttonLabel: "2단계 · 이목구비 적층",
                        tooltip:
                          "볼터치·코·눈(홍채/속눈썹)·눈썹·입술을 실루엣 위에 클리핑·적층합니다 (선행 단계 미실행 시 자동 실행)",
                        done: s2Done,
                      },
                      {
                        key: "clothes_overlay",
                        shortLabel: "3 의상·소품",
                        buttonLabel: "3단계 · 의상·소품 적층",
                        tooltip:
                          "의상·손·안경을 소체 위에 적층합니다 (선행 단계 미실행 시 자동 실행)",
                        done: s3Done,
                      },
                      {
                        key: "hair_overlay",
                        shortLabel: "4 머리카락",
                        buttonLabel: "4단계 · 머리카락 적층",
                        tooltip:
                          "앞·옆·뒷머리·모자·머리장식을 분리해 최종 적층합니다 (선행 단계 미실행 시 자동 실행)",
                        done: s4Done,
                      },
                    ];
                    const nextStage =
                      stageItems.find((st) => !st.done)?.key ?? null;
                    const stageHint =
                      !project || total === 0
                        ? "권장: 1 실루엣 소체 -> 2 이목구비 -> 3 의상·소품 -> 4 머리카락"
                        : nextStage === "features_overlay"
                          ? "1단계 소체 완료 · 얼굴·눈흰자 확인 후 2단계 이목구비를 적층하세요"
                          : nextStage === "clothes_overlay"
                            ? "2단계 이목구비 완료 · 클리핑·표정 확인 후 3단계 의상을 적층하세요"
                            : nextStage === "hair_overlay"
                              ? "3단계 의상 완료 · 마지막 4단계 머리카락·모자를 적층하세요"
                              : s1Done && s2Done && s3Done && s4Done
                                ? "1→4단계 하이브리드 실루엣 적층 완료"
                                : `현재 ${stageItems.filter((st) => st.done).length}/4단계 구성됨 · 빈 단계를 눌러 적층할 수 있습니다`;
                    return (
                      <>
                        <div
                          className="note"
                          style={{
                            marginBottom: 8,
                            flexDirection: "column",
                            alignItems: "stretch",
                            gap: 5,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                            }}
                          >
                            <Sparkles size={13} />
                            <span>{stageHint}</span>
                          </div>
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                              gap: 4,
                              fontSize: 11,
                            }}
                          >
                            {stageItems.map((st) => {
                              const isNext = nextStage === st.key;
                              return (
                                <span
                                  key={st.key}
                                  style={{
                                    textAlign: "center",
                                    padding: "2px 3px",
                                    borderRadius: 4,
                                    whiteSpace: "nowrap",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    background: st.done
                                      ? "var(--ok-tint)"
                                      : isNext
                                        ? "var(--accent-tint)"
                                        : "transparent",
                                    border: `1px solid ${st.done ? "var(--ok-border)" : isNext ? "var(--accent-border)" : "var(--border)"}`,
                                    color: st.done
                                      ? "var(--ok)"
                                      : isNext
                                        ? "var(--accent-text)"
                                        : "var(--muted)",
                                    fontWeight: st.done || isNext ? 600 : 400,
                                  }}
                                >
                                  {st.done ? "✓ " : ""}
                                  {st.shortLabel}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                        <button
                          className="full"
                          disabled={!project || !!busy}
                          onClick={() =>
                            total
                              ? setModal("regenerate")
                              : generate(undefined, undefined, false, "full")
                          }
                        >
                          <WandSparkles size={16} />
                          {total
                            ? "파츠 초안 다시 생성"
                            : "전체 한 번에 생성 (1→4단계)"}
                        </button>
                        <details className="ux-more" open={total > 0 && !!nextStage}>
                        <summary>한 단계씩 만들기</summary>
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                            gap: 6,
                            marginBottom: 8,
                          }}
                        >
                          {stageItems.map((st) => (
                            <button
                              key={st.key}
                              className={
                                nextStage === st.key &&
                                (total > 0 || st.key === "base_silhouette")
                                  ? "is-next"
                                  : undefined
                              }
                              disabled={!project || !!busy}
                              title={st.tooltip}
                              onClick={() =>
                                generate(
                                  undefined,
                                  undefined,
                                  st.key !== "base_silhouette",
                                  st.key,
                                )
                              }
                            >
                              {st.buttonLabel}
                            </button>
                          ))}
                        </div>
                        </details>
                      </>
                    );
                  })()}
                  <details className="ux-more">
                  <summary>모델 · 외부 도구</summary>
                  <button
                    className="model-button"
                    style={{ marginTop: 8 }}
                    disabled={!!busy}
                    onClick={() => {
                      if (desktop)
                        void getModelStatus()
                          .then(setModelStatus)
                          .catch(() => {});
                      setModal("models");
                    }}
                  >
                    <Settings size={15} />
                    <span>
                      ONNX 모델 관리 (
                      {modelStatus.filter((m) => m.hashMatches).length}/
                      {modelStatus.length || 5})
                      <small>
                        {desktop
                          ? "MobileSAM · HRNet · YOLOv3 · U2NetP"
                          : "데스크톱 앱에서 ONNX 연결/다운로드"}
                      </small>
                    </span>
                    <ChevronRight size={14} />
                  </button>
                  <button
                    className="model-button"
                    style={{ marginTop: 8 }}
                    disabled={!!busy}
                    onClick={openSeeThroughSettings}
                  >
                    <Layers size={15} />
                    <span>
                      See-through 외부 도구 설정
                      <small>
                        {seeThroughStatus?.installed
                          ? "연결됨 (OpenRAIL++, 외부 실행)"
                          : seeThroughDir.trim()
                            ? "경로 확인 필요 (미번들)"
                            : "선택 기능 · 미설정"}
                      </small>
                    </span>
                    <ChevronRight size={14} />
                  </button>
                  </details>
                  <div className="note">
                    <Sparkles size={13} />
                    <span>
                      MobileSAM + 랜드마크 분할 후 클릭 보정(P)과 브러시로
                      세부 경계를 다듬으세요.
                    </span>
                  </div>
                </section>
                </>
                )}
                {(tab === "prepare" || (tab === "advanced" && !advancedPreview)) && (
                <section className="part-section">
                  <div className="section-title">
                    <span>02</span>
                    <h2>선택 파츠 보정</h2>
                  </div>
                  {part ? (
                    <>
                      <div className="selected-part-title">
                        <i style={{ background: part.color }} />
                        <strong>{part.name}</strong>
                        <span>
                          {part.status === "approved"
                            ? "확인됨"
                            : part.status === "missing"
                              ? "미해당"
                              : "초안"}
                        </span>
                      </div>
                      <div className="provenance-row">
                        <span
                          className={`prov-chip prov-${part.provenance ?? "geometry"}`}
                          title="생성 출처 (검토 상태와 별개)"
                        >
                          출처·{partProvenanceLabel(part.provenance)}
                          {part.confidence !== undefined && part.confidence > 0
                            ? ` ${(part.confidence * 100).toFixed(0)}%`
                            : ""}
                        </span>
                        {part.fillKind && part.fillKind !== "none" && (
                          <span className="prov-chip prov-estimated">
                            보완·{part.fillKind === "external" ? "외부PNG" : "인접외삽"}
                          </span>
                        )}
                        {part.fillMask && part.fillKind !== "external" && (
                          <span
                            className={`prov-chip ${part.fillSynth === "diffusion" || !part.fillRegion ? "prov-danger" : "prov-estimated"}`}
                            title={`${fillSynthLabel(part.fillSynth)} · ${fillLinesLabel(part.fillLines)}`}
                          >
                            유형·{fillRegionLabel(part.fillRegion)}
                          </span>
                        )}
                        {part.diagnostics?.map((diag) => (
                          <span key={diag} className="prov-chip prov-danger">
                            {diagnosticLabel(diag)}
                          </span>
                        ))}
                      </div>
                      <button
                        className={`full approve ${part.status === "approved" ? "is-approved" : ""}`}
                        disabled={
                          !!busy ||
                          !bounds(part.mask, project!.width, project!.height)
                        }
                        onClick={toggleApproved}
                      >
                        <Check size={15} />
                        {part.status === "approved"
                          ? "확인 완료 · 클릭하여 해제"
                          : remaining > 1
                            ? "확인하고 다음 파츠"
                            : "이 파츠 확인 완료"}
                      </button>
                      <button
                        className="text-button small part-missing"
                        disabled={!!busy}
                        onClick={() =>
                          patchPart({
                            status:
                              part.status === "missing" ? "draft" : "missing",
                          })
                        }
                      >
                        {part.status === "missing"
                          ? "미해당 해제"
                          : "원본에 없는 파츠로 표시"}
                      </button>
                      <label className="field-label" htmlFor="part-name">
                        레이어 이름
                      </label>
                      <input
                        id="part-name"
                        type="text"
                        key={part.id + part.name}
                        defaultValue={part.name}
                        disabled={!!busy}
                        onBlur={(e) => {
                          const name = e.target.value.trim();
                          if (name && name !== part.name) patchPart({ name });
                        }}
                      />
                      <div className="field-label">마스크 고치기</div>
                      <div className="seg" role="group" aria-label="마스크 고치기 도구">
                        <button
                          className={tool === "prompt" ? "active" : ""}
                          disabled={!!busy}
                          onClick={() => setTool("prompt")}
                          title="좌클릭: 포함(+), 우클릭/Alt+클릭: 제외(-)"
                        >
                          <Crosshair size={14} />
                          클릭 보정
                        </button>
                        <button
                          className={tool === "add" ? "active" : ""}
                          disabled={!!busy}
                          onClick={() => setTool("add")}
                        >
                          <Plus size={14} />
                          추가
                        </button>
                        <button
                          className={tool === "erase" ? "active" : ""}
                          disabled={!!busy}
                          onClick={() => setTool("erase")}
                        >
                          <Eraser size={14} />
                          제거
                        </button>
                      </div>
                      {isHairPart(part) && (
                        <div className="check-options">
                          <label>
                            <input
                              type="checkbox"
                              checked={subtractHairOnPrompt}
                              disabled={!!busy}
                              onChange={(e) =>
                                setSubtractHairOnPrompt(e.target.checked)
                              }
                            />
                            클릭 추출 시 기존 머리카락에서 겹침 빼기
                          </label>
                        </div>
                      )}
                      {(promptResult?.partId === part.id ||
                        (part.prompts && part.prompts.length > 0)) && (
                        <div className="prompt-card">
                          <div className="prompt-card-head">
                            <span>
                              프롬프트 점 {part.prompts?.length ?? 0}개
                            </span>
                            <button
                              className="text-button small"
                              disabled={!!busy}
                              onClick={clearPartPrompts}
                            >
                              점 초기화
                            </button>
                          </div>
                          {promptResult?.partId === part.id && (
                            <div className="candidate-pills">
                              {promptResult.candidates.map((cand) => (
                                <button
                                  key={cand.index}
                                  className={`compact-pill ${
                                    promptCandidateIdx === cand.index ? "active" : ""
                                  }`}
                                  disabled={!!busy}
                                  onClick={() => selectPromptCandidate(cand.index)}
                                >
                                  후보 #{cand.index + 1} ·{" "}
                                  {(cand.iouScore * 100).toFixed(0)}%
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      <div className="field-label">화면에 표시</div>
                      <div className="check-options">
                        <label>
                          <input
                            type="checkbox"
                            checked={overlay}
                            onChange={(e) => setOverlay(e.target.checked)}
                          />
                          마스크 색상 표시
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={solo}
                            onChange={(e) => setSolo(e.target.checked)}
                          />
                          선택 파츠만 보기
                        </label>
                        {tab === "advanced" && (
                          <label title="허용 모션(공유 포즈 포락선) 전체에서 숨은 영역이 드러나는 빈도: 노랑(드묾)→빨강(항상), 옅은 파랑=드러나지 않는 숨은 영역(유지), 자홍=갇힌 구멍">
                            <input
                              type="checkbox"
                              checked={exposureOverlay}
                              disabled={!!busy || !project?.parts.length}
                              onChange={(e) => toggleExposureOverlay(e.target.checked)}
                            />
                            노출 빈도 히트맵
                          </label>
                        )}
                      </div>
                      {tab === "prepare" && (
                        <div className="ew-segmented" role="group" aria-label="텍스처 보기 모드" style={{ marginBottom: 8 }}>
                          <button
                            type="button"
                            className={textureViewMode === "visible" ? "active" : ""}
                            aria-pressed={textureViewMode === "visible"}
                            onClick={() => setTextureViewMode("visible")}
                          >
                            가시 원화
                          </button>
                          <button
                            type="button"
                            className={textureViewMode === "effective" ? "active" : ""}
                            aria-pressed={textureViewMode === "effective"}
                            onClick={() => setTextureViewMode("effective")}
                          >
                            유효 전체 (숨은 영역 포함)
                          </button>
                        </div>
                      )}
                      {tab === "advanced" && project && (
                        <ExposureWarningsPanel
                          parts={project.parts}
                          selected={selected}
                          exposureResult={
                            exposureData?.parts === project.parts ? exposureData.result : null
                          }
                          busy={!!busy}
                          textureViewMode={textureViewMode}
                          onTextureViewModeChange={setTextureViewMode}
                          activeWorstPoseId={activeWorstPoseId}
                          onApplyWorstPose={(preset: WorstPosePreset) => {
                            setParameters({ ...preset.parameters });
                            setPlaying(false);
                            setAdvancedPreview(true);
                            setActiveWorstPoseId(preset.id);
                          }}
                          onSelectPart={(id) => setSelected(id)}
                          onExportArtPsd={exportArtPsdForEdit}
                        />
                      )}
                      <details className="ux-more" open={tab === "advanced"}>
                      <summary>가림 보완 · 순서 · 합성</summary>
                      <div className="two-buttons">
                        <button disabled={!!busy} onClick={fillPart}>
                          <Sparkles size={14} />
                          가림 보완 ({defaultFillRadius(part)}px)
                        </button>
                        <button
                          disabled={!!busy}
                          onClick={() => partInput.current?.click()}
                        >
                          <Upload size={14} />
                          PNG 교체
                        </button>
                      </div>
                      <button
                        className="text-button small"
                        disabled={!!busy}
                        onClick={fillCriticalOcclusions}
                        style={{ marginTop: 4 }}
                      >
                        얼굴·목·뒷머리 가림 일괄 보완 (모션 비례)
                      </button>
                      {part.fillMask && (
                        <div className="analysis-banner status-model-missing">
                          <div>
                            <div>
                              <strong>가림 보완({part.fillKind ?? "neighbor"})</strong>{" "}
                              가시 마스크와 분리 저장됨
                            </div>
                            <small>
                              영역 유형: {fillRegionLabel(part.fillRegion)} · 숨은 색 합성:{" "}
                              {fillSynthLabel(part.fillSynth)} · 숨은 선화:{" "}
                              {fillLinesLabel(part.fillLines)}
                            </small>
                            {(part.id.startsWith("eye") ||
                              part.id.startsWith("mouth") ||
                              part.id.startsWith("hair")) && (
                              <small>
                                인접 픽셀 외삽만 적용되며 가려진 눈·입·머리카락 내부
                                디테일은 복원되지 않습니다.
                              </small>
                            )}
                            <button
                              className="text-button small"
                              disabled={!!busy}
                              onClick={clearFillMask}
                            >
                              보완 영역만 제거
                            </button>
                          </div>
                        </div>
                      )}
                      <div className="two-buttons compact">
                        <button disabled={!!busy} onClick={() => shiftPart(1)}>
                          <ArrowUp size={13} />
                          앞으로
                        </button>
                        <button disabled={!!busy} onClick={() => shiftPart(-1)}>
                          <ArrowDown size={13} />
                          뒤로
                        </button>
                      </div>
                      <label className="field-row" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 6, marginBottom: 6 }}>
                        <span className="tiny">합성 모드 (PSD는 일반만)</span>
                        <select
                          aria-label="레이어 합성 모드"
                          disabled={!!busy}
                          value={part.blendMode ?? "normal"}
                          onChange={(e) =>
                            patchPart({
                              blendMode: e.target.value as BlendMode,
                            })
                          }
                        >
                          <option value="normal">일반 (Normal)</option>
                          <option value="multiply">곱하기 (Multiply)</option>
                          <option value="additive">가산 (Additive)</option>
                        </select>
                      </label>
                      </details>
                    </>
                  ) : (
                    <div className="placeholder-info">
                      <MousePointer2 size={21} />
                      <p>
                        레이어를 선택하면
                        <br />
                        보정 도구가 표시됩니다.
                      </p>
                    </div>
                  )}
                </section>
                )}
                {tab === "advanced" && advancedPreview && (
                  <>
                    <section>
                  <div className="section-title">
                    <span>01</span>
                    <h2>기본 모션 테스트</h2>
                    <button
                      className="icon-button"
                      aria-label="파라미터 초기화"
                      onClick={() => setParameters({ ...REST })}
                    >
                      <RefreshCw size={13} />
                    </button>
                  </div>
                  <p className="muted">
                    작은 범위의 변형 초안입니다.
                    <br />
                    Cubism의 최종 키폼과 다를 수 있습니다.
                  </p>
                  <div
                    className="param-group-tabs"
                    role="tablist"
                    aria-label="파라미터 그룹 필터"
                  >
                    <button
                      type="button"
                      className={`param-group-tab ${paramGroupFilter === "all" ? "active" : ""}`}
                      onClick={() => setParamGroupFilter("all")}
                    >
                      전체
                      <span className="param-group-badge">
                        {PARAM_DEFS.length}
                      </span>
                    </button>
                    {PARAM_GROUPS.map((g) => (
                      <button
                        type="button"
                        key={g.id}
                        className={`param-group-tab ${paramGroupFilter === g.id ? "active" : ""}`}
                        onClick={() => setParamGroupFilter(g.id)}
                      >
                        {g.label === "XYZ" ? "고개" : g.label}
                        <span className="param-group-badge">
                          {PARAM_DEFS.filter((d) => d.groupId === g.id).length}
                        </span>
                      </button>
                    ))}
                  </div>
                  {(paramGroupFilter === "all"
                    ? PARAM_DEFS
                    : PARAM_DEFS.filter((d) => d.groupId === paramGroupFilter)
                  ).map((def) => (
                    <div className="parameter" key={def.key}>
                      <label htmlFor={def.key}>
                        {def.name}
                        <span>
                          {parameters[def.key].toFixed(def.max > 1 ? 0 : 2)}
                        </span>
                      </label>
                      <small>{def.id}</small>
                      <input
                        id={def.key}
                        type="range"
                        min={def.previewMin}
                        max={def.previewMax}
                        step={def.max > 1 ? 0.5 : 0.01}
                        value={parameters[def.key]}
                        onChange={(e) =>
                          setParameters((v) => ({
                            ...v,
                            [def.key]: +e.target.value,
                          }))
                        }
                      />
                      <div className="range-ends">
                        <span>{def.previewMin}</span>
                        <span>{def.previewMax}</span>
                      </div>
                    </div>
                  ))}
                  <button
                    className="full"
                    onClick={() => setPlaying((v) => !v)}
                  >
                    {playing ? <Pause size={15} /> : <Play size={15} />}자동
                    테스트 {playing ? "정지" : "재생"}
                  </button>
                </section>
                <section>
                  <h2>미리보기 확인 사항</h2>
                  <p className="muted">
                    눈을 감았을 때의 빈 영역, 입 주변 경계와 고개 회전 시 틈을
                    확인하세요. 보완한 파츠를 Cubism에서 정밀하게 마무리합니다.
                  </p>
                  {meshWarnings.length > 0 ? (
                    <div className="analysis-banner status-no-face">
                      <AlertCircle size={15} />
                      <div>
                        <strong>극단 포즈 · 메쉬 품질 경고 ({meshWarnings.length})</strong>
                        {meshWarnings.map((w) => (
                          <div key={w.partId} className="tiny">
                            {w.warnings.join(" / ")}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    meshes.size > 0 && (
                      <div className="analysis-banner status-detected">
                        <span>
                          극단 포즈(±30°) 및 구멍 횡단 메쉬 검증을 통과했습니다.
                        </span>
                      </div>
                    )
                  )}
                  <button
                    className="full"
                    onClick={() => {
                      setAdvancedPreview(false);
                      setPlaying(false);
                    }}
                  >
                    파츠 보정으로 돌아가기
                    <ChevronRight size={14} />
                  </button>
                </section>
              </>
            )}
            {tab === "advanced" && (
            <>
            <section className="handoff-card">
              <div className="section-title">
                <span>{advancedPreview ? "02" : "03"}</span>
                <h2>외부 편집기 왕복 (PhotoCraft · PSD)</h2>
              </div>
              <p className="muted tiny">
                숨은 영역이나 파츠 그림을 PhotoCraft 등 외부 편집기에서 수정한 뒤 다시 가져옵니다.
                기존 랜드마크와 리깅 설정은 유지됩니다.
              </p>
              <div className="two-buttons">
                <button
                  disabled={!total || !!busy}
                  onClick={exportArtPsdForEdit}
                >
                  <Upload size={14} />
                  외부 편집용 PSD 내보내기
                </button>
                <button
                  disabled={!total || !!busy}
                  onClick={() => reimportPsdInput.current?.click()}
                >
                  <RefreshCw size={14} />
                  수정된 PSD 다시 가져오기
                </button>
              </div>
            </section>
            <section className="handoff-card">
              <div className="section-title">
                <span>{advancedPreview ? "03" : "04"}</span>
                <h2>Cubism 내보내기 (고급)</h2>
              </div>
              <div className="export-item">
                <FileImage size={17} />
                <span>
                  레이어드 PSD<small>기준(Rest) 파츠 이미지 · 원본 위치</small>
                </span>
                <Check size={13} />
              </div>
              <div className="export-item">
                <Box size={17} />
                <span>
                  리깅 초안 + 작업 가이드
                  <small>메쉬 · 랜드마크 · 변형 샘플</small>
                </span>
                <Check size={13} />
              </div>
              <button
                className="full"
                disabled={!!busy}
                onClick={() => csvInput.current?.click()}
              >
                <FolderOpen size={14} />
                {csv ? "Cubism CSV 샘플 연결됨" : "Cubism CSV 샘플 연결"}
              </button>
              <p className="muted tiny">
                활성 대체 눈·입 모양 및 표정·물리 설정은 .flat2rig에 저장됩니다.
                기본 PSD에는 기준 파츠만 포함되며 메쉬·키폼은 Cubism에서 적용합니다.
              </p>
            </section>
            </>
            )}
            </>
            )}
                  </div>
                  <StepFooter
                    tab={tab}
                    hasParts={total > 0}
                    busy={!!busy}
                    onTab={changeTab}
                    onExport={() => setModal("export")}
                    onSave={save}
                    onGenerate={layerProject ? undefined : () => generate(undefined, undefined, false, "full")}
                  />
                </section>
              )}
              <section
                className={`ws-panel ws-layers${layersOpen ? "" : " is-collapsed"}`}
                aria-label="레이어 패널"
              >
                <div className="ws-panel-head">
                  <button
                    type="button"
                    className="ws-panel-toggle"
                    aria-expanded={layersOpen}
                    onClick={() => setLayersOpen((v) => !v)}
                  >
                    <ChevronRight size={13} className={layersOpen ? "is-open" : ""} />
                    <Layers size={14} />
                    레이어
                  </button>
                  <span className="badge">{total.toString().padStart(2, "0")}</span>
                </div>
                {layersOpen && (
                  <LayersPanel
                    rows={rows}
                    width={project?.width ?? 1}
                    height={project?.height ?? 1}
                    selected={selected}
                    editTarget={editTarget}
                    busy={!!busy}
                    hasProject={!!project}
                    partTextures={projectTextures.partTextures}
                    missingParts={project?.layerSource?.missingDefaultParts}
                    approved={total - remaining}
                    total={total}
                    onSelectRow={(row) => {
                      const next = selectLayerRow({ selected, editTarget }, row);
                      setSelected(next.selected);
                      setEditTarget(next.editTarget);
                    }}
                    onSelectThumb={(row, kind) => {
                      const next = selectLayerThumb({ selected, editTarget }, row, kind);
                      setSelected(next.selected);
                      setEditTarget(next.editTarget);
                    }}
                    onToggleVisible={toggleVisible}
                    onToggleGroup={toggleGroupVisible}
                    onNextUnreviewed={nextUnreviewed(rowParts, selected) ? goToUnreviewed : undefined}
                    onAddPart={addEmptyPart}
                    onAddDynamic={addDynamicLayer}
                  />
                )}
              </section>
            </div>
          )}
          <div className="ws-rail" role="toolbar" aria-orientation="vertical" aria-label="패널">
            <button
              type="button"
              className={`tb-tool${dockOpen && propsOpen ? " is-active" : ""}`}
              aria-label="속성 패널"
              aria-pressed={dockOpen && propsOpen}
              title="속성 패널 표시/숨김"
              onClick={() => {
                if (!dockOpen) {
                  setDockOpen(true);
                  setPropsOpen(true);
                } else setPropsOpen((v) => !v);
              }}
            >
              <SlidersHorizontal size={16} />
            </button>
            <button
              type="button"
              className={`tb-tool${dockOpen && layersOpen ? " is-active" : ""}`}
              aria-label="레이어 패널"
              aria-pressed={dockOpen && layersOpen}
              title="레이어 패널 펼치기/접기"
              onClick={() => {
                if (!dockOpen) {
                  setDockOpen(true);
                  setLayersOpen(true);
                } else setLayersOpen((v) => !v);
              }}
            >
              <Layers size={16} />
            </button>
            <button
              type="button"
              className="tb-tool"
              aria-label={dockOpen ? "도크 접기" : "도크 펼치기"}
              title={dockOpen ? "도크 접기" : "도크 펼치기"}
              onClick={() => setDockOpen((v) => !v)}
            >
              <ChevronRight size={16} className={dockOpen ? "" : "is-flipped"} />
            </button>
          </div>
        </aside>}
      </div>
      <StatusBar
        zoom={zoom}
        width={project?.width}
        height={project?.height}
        parts={total}
        vertices={[...meshes.values()].reduce((n, m) => n + m.vertices.length, 0)}
        meshing={meshing}
        message={message}
        error={error}
        busy={busy}
        progress={taskProgress}
        place={desktop ? "로컬 처리" : "브라우저 미리보기"}
        onFit={() => setZoom(1)}
      />
      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setModal(null);
              setPendingArtReimport(null);
            }
          }}
        >
          <div
            className={`modal${modal === "spriteGuide" ? " modal-wide" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-label={
              modal === "export"
                ? "내보내기"
                : modal === "help"
                  ? "사용 가이드"
                  : modal === "spriteGuide"
                    ? "권장 일러스트 및 텍스처 아틀라스 예시"
                    : modal === "reanalysis"
                      ? "랜드마크 재추출 확인"
                      : modal === "replaceWorkspace"
                        ? "워크스페이스 저장 확인"
                        : modal === "models"
                          ? "모델 관리"
                          : modal === "seethrough"
                            ? "See-through 외부 도구 설정"
                            : modal === "artReimport"
                              ? "수정된 PSD 다시 가져오기"
                              : modal === "updates"
                                ? "앱 자동 업데이트"
                                : "파츠 재생성"
            }
          >
            <button
              className="modal-close icon-button"
              aria-label="닫기"
              onClick={() => {
                setModal(null);
                setPendingArtReimport(null);
              }}
            >
              <X size={19} />
            </button>
            {modal === "export" ? (
              <>
                <h2>내보내기</h2>
                <p>현재 표정 이미지(PNG) 또는 후반 작업용 Cubism 자료를 내보냅니다.</p>
                <div className="export-summary">
                  <span>
                    {project?.width} × {project?.height}px
                  </span>
                  <span>{total}개 파츠</span>
                  <span>{approved}개 확인됨</span>
                </div>
                <button
                  className="export-choice is-main"
                  onClick={exportCurrentFramePng}
                >
                  <span className="choice-icon">
                    <FileImage size={22} />
                  </span>
                  <span>
                    <strong>현재 표정 PNG</strong>
                    <small>오버레이 제외 · 투명 배경 · 현재 자세/모양 반영</small>
                  </span>
                  <Download size={18} />
                </button>
                <h3 className="export-group">이어서 작업하기</h3>
                <button
                  className="export-choice"
                  onClick={exportArtPsdForEdit}
                >
                  <span className="choice-icon">
                    <Layers size={22} />
                  </span>
                  <span>
                    <strong>외부 편집용 PSD (PhotoCraft 왕복)</strong>
                    <small>
                      파츠 ID 레이어 보존 · 숨은 영역 포함 · 수정 후 다시 가져오기
                    </small>
                  </span>
                  <Upload size={18} />
                </button>
                <button
                  className="export-choice"
                  onClick={() => output("bundle")}
                >
                  <span className="choice-icon">
                    <Box size={22} />
                  </span>
                  <span>
                    <strong>Cubism 인계 패키지</strong>
                    <small>
                      PSD · 파츠 PNG · 프로젝트 · JSON · CSV · 가이드
                    </small>
                  </span>
                  <Download size={18} />
                </button>
                <button className="export-choice" onClick={() => output("psd")}>
                  <span className="choice-icon">
                    <FileImage size={22} />
                  </span>
                  <span>
                    <strong>레이어드 PSD만</strong>
                    <small>기준(Rest) 파츠 이미지 레이어 · normal 모드 · RGB 8bit</small>
                  </span>
                  <Download size={18} />
                </button>
                {remaining > 0 && (
                  <p className="export-warning">
                    확인하지 않은 파츠 {remaining}개의 상태는 작업 가이드에 기록합니다.
                  </p>
                )}
                <p className="muted tiny">
                  활성 대체 눈·입 모양 및 저장한 표정·물리 설정은 .flat2rig 프로젝트에만
                  저장됩니다. 기본 PSD에는 기준 원본 파츠만 포함되며, 자체 메쉬·변형 키는
                  저장되지 않습니다. 실제 Cubism Editor 가져오기 호환성은 별도 확인이
                  필요합니다.
                </p>
              </>
            ) : modal === "reanalysis" && pendingReanalysis && project ? (
              <>
                <h2>수동 보정한 랜드마크가 있습니다</h2>
                <p>
                  사용자가 직접 드래그한 좌표({pendingReanalysis.manualKeys.join(", ")})를
                  유지할지, 새 자동 예측으로 덮어쓸지 선택하세요.
                </p>
                <div className="reanalysis-diffs">
                  {(["eyeR", "eyeL", "mouth", "chin", "crown"] as LandmarkId[]).map((k) => {
                    const cur = project.landmarks[k];
                    const next = pendingReanalysis.response.rigLandmarks?.[k];
                    const diffPx = next
                      ? Math.hypot(cur.x - next.x, cur.y - next.y).toFixed(1)
                      : "0.0";
                    const isManual = pendingReanalysis.manualKeys.includes(k);
                    return (
                      <div key={k} className="diff-row">
                        <span>
                          <strong>{k}</strong>
                          {isManual && <em>수동</em>}
                        </span>
                        <span>차이 {diffPx}px</span>
                      </div>
                    );
                  })}
                </div>
                <div className="two-buttons">
                  <button
                    className="primary"
                    onClick={() => {
                      const next = applyAnalysisResponse(
                        project,
                        pendingReanalysis.response,
                        true,
                      );
                      commit(next, project);
                      setPendingReanalysis(null);
                      setModal(null);
                      notify("수동 보정 좌표를 보존하고 나머지 결과를 적용했습니다.");
                    }}
                  >
                    수동 수정 보존
                  </button>
                  <button
                    onClick={() => {
                      const next = applyAnalysisResponse(
                        project,
                        pendingReanalysis.response,
                        false,
                      );
                      commit(next, project);
                      setPendingReanalysis(null);
                      setModal(null);
                      notify(pendingReanalysis.response.message);
                    }}
                  >
                    모두 덮어쓰기
                  </button>
                </div>
                <button
                  className="text-button full"
                  onClick={() => {
                    setPendingReanalysis(null);
                    setModal(null);
                  }}
                >
                  취소하고 현재 좌표 유지
                </button>
              </>
            ) : modal === "replaceWorkspace" && pendingDrop ? (
              <>
                <h2>현재 워크스페이스를 저장할까요?</h2>
                <p>
                  새 파일(<strong>{pendingDrop.file.name}</strong>)을 열기 전에
                  현재 작업(<strong>{project?.name ?? "현재 프로젝트"}</strong>)을{" "}
                  <code>.flat2rig</code>로 저장하시겠습니까?
                  {dirty ? " 저장하지 않은 변경 사항이 있습니다." : ""}
                </p>
                <div className="two-buttons">
                  <button
                    className="primary"
                    onClick={() => {
                      const cur = projectRef.current;
                      const nextDrop = pendingDrop;
                      if (!cur) {
                        setPendingDrop(null);
                        setModal(null);
                        return;
                      }
                      void (async () => {
                        let savedOk = false;
                        await task("워크스페이스 저장 중", async () => {
                          const saved = await saveFile(
                            `${safeName(cur.name)}.flat2rig`,
                            await saveProject(cur, { skinning: skinningRef.current }),
                          );
                          if (saved) {
                            setDirty(false);
                            savedOk = true;
                          }
                        });
                        if (!savedOk) return;
                        setPendingDrop(null);
                        setModal(null);
                        if (nextDrop.kind === "project") {
                          openProjectFile(nextDrop.file, true);
                        } else if (nextDrop.kind === "psd") {
                          openPsd(nextDrop.file, true);
                        } else {
                          openImage(nextDrop.file, true);
                        }
                      })();
                    }}
                  >
                    <Save size={14} />
                    저장하고 열기
                  </button>
                  <button
                    onClick={() => {
                      const nextDrop = pendingDrop;
                      setPendingDrop(null);
                      setModal(null);
                      if (nextDrop.kind === "project") {
                        openProjectFile(nextDrop.file, true);
                      } else if (nextDrop.kind === "psd") {
                        openPsd(nextDrop.file, true);
                      } else {
                        openImage(nextDrop.file, true);
                      }
                    }}
                  >
                    저장하지 않고 열기
                  </button>
                </div>
                <button
                  className="text-button full"
                  onClick={() => {
                    setPendingDrop(null);
                    setModal(null);
                  }}
                >
                  취소하고 현재 작업 유지
                </button>
              </>
            ) : modal === "models" ? (
              <>
                <h2>ONNX 모델 관리 · SHA-256 검증</h2>
                <p>
                  models/manifest.json 기준으로 무결성을 검증하며 모든 추론은
                  로컬 기기에서 실행됩니다.
                </p>
                <div className="model-list">
                  {modelStatus.length === 0 ? (
                    <p className="muted tiny">
                      {desktop
                        ? "등록된 모델 상태를 불러오는 중입니다."
                        : "데스크톱 앱(tauri) 환경에서 로컬 ONNX 모델을 연결·검증할 수 있습니다."}
                    </p>
                  ) : (
                    modelStatus.map((entry) => {
                      const busySelf = modelBusyRole === entry.role;
                      const sizeMb = (entry.expectedBytes / (1024 * 1024)).toFixed(1);
                      return (
                        <div key={entry.role} className="model-row">
                          <div className="model-row-head">
                            <div>
                              <strong>{ROLE_LABELS[entry.role] ?? entry.role}</strong>
                              <small>
                                {entry.filename} · {sizeMb} MB · {entry.license}
                              </small>
                            </div>
                            <span
                              className={`prov-chip ${
                                entry.hashMatches
                                  ? "prov-manual"
                                  : entry.installed
                                    ? "prov-estimated"
                                    : "prov-danger"
                              }`}
                            >
                              {entry.hashMatches
                                ? "SHA-256 일치"
                                : entry.installed
                                  ? "해시 불일치"
                                  : "미설치"}
                            </span>
                          </div>
                          <div className="model-row-meta">
                            <code>sha256: {entry.expectedSha256.slice(0, 16)}…</code>
                            {entry.path && <span title={entry.path}>{entry.path}</span>}
                          </div>
                          {entry.error && !entry.hashMatches && (
                            <p className="tiny muted">{entry.error}</p>
                          )}
                          <div className="candidate-pills">
                            <button
                              className="compact-pill"
                              disabled={!desktop || !!busy || busySelf}
                              onClick={() => void linkModelRole(entry.role)}
                            >
                              <FolderOpen size={12} />
                              로컬 .onnx 연결
                            </button>
                            {entry.downloadUrl && !entry.hashMatches && (
                              <button
                                className="compact-pill active"
                                disabled={!desktop || !!busy || busySelf}
                                onClick={() => void downloadModelRole(entry.role)}
                              >
                                <Download size={12} />
                                {busySelf ? "다운로드 중…" : "자동 다운로드"}
                              </button>
                            )}
                            {!entry.downloadUrl && !entry.hashMatches && (
                              <span className="tiny muted">
                                python tools/model-export/export_models.py 실행 또는 파일 연결
                              </span>
                            )}
                            {entry.path && (
                              <button
                                className="compact-pill"
                                disabled={!desktop || !!busy || busySelf}
                                onClick={() => void unlinkModelRole(entry.role)}
                              >
                                연결 해제
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
                {desktop && (
                  <button
                    className="full"
                    disabled={!!modelBusyRole}
                    onClick={() => {
                      void getModelStatus()
                        .then(setModelStatus)
                        .catch((e) => setError(String(e)));
                    }}
                  >
                    <RefreshCw size={14} />
                    상태 새로고침
                  </button>
                )}
              </>
            ) : modal === "regenerate" ? (
              (() => {
                const hasPreservedParts =
                  project?.parts.some((t) => isPreservedPart(t)) ?? false;
                return (
                  <>
                    <h2>파츠 초안을 다시 만들까요?</h2>
                    <p>
                      {hasPreservedParts
                        ? "수동 편집하거나 확인함으로 표시한 파츠와 추가 머리카락은 유지한 채 나머지 파츠만 다시 생성하거나, 전체를 새로 초기화할 수 있습니다."
                        : "현재 마스크와 파츠 보완 이미지가 새 초안으로 바뀝니다. 작업 후 실행 취소로 복원할 수 있습니다."}
                    </p>
                    {hasPreservedParts && (
                      <button
                        className="primary full"
                        style={{ marginBottom: 10 }}
                        onClick={() =>
                          generate(undefined, undefined, true, "full")
                        }
                      >
                        수정·확인 파츠 유지 후 다시 생성
                      </button>
                    )}
                    <div className="two-buttons">
                      <button onClick={() => setModal(null)}>돌아가기</button>
                      <button
                        className={hasPreservedParts ? "" : "primary"}
                        onClick={() =>
                          generate(undefined, undefined, false, "full")
                        }
                      >
                        {hasPreservedParts ? "전체 초기화" : "다시 생성"}
                      </button>
                    </div>
                  </>
                );
              })()
            ) : modal === "spriteGuide" ? (
              <>
                <div className="sprite-guide-head-row">
                  <div>
                    <span className="eyebrow">TEXTURE ATLAS PREPARATION GUIDE</span>
                    <h2>권장 일러스트 구도 &amp; LD/SD 실루엣 21파츠 텍스처 아틀라스</h2>
                  </div>
                  <div className="sprite-guide-zoom-controls" role="group" aria-label="아틀라스 배율">
                    {(["fit", 100, 150, 200] as const).map((level) => (
                      <button
                        key={String(level)}
                        className={`compact-pill${guideZoom === level ? " active" : ""}`}
                        onClick={() => setGuideZoom(level)}
                      >
                        {level === "fit" ? "창 맞춤" : `${level}%`}
                      </button>
                    ))}
                  </div>
                </div>
                <p>
                  일반 등신(LD)과 SD 치비(2~3등신)를 자동 구분해 모션 예비 파츠(원형 동공·눈꺼풀·입안·뒷머리)까지 구성합니다. 배율 버튼이나 이미지를 클릭해 크게 확대해 확인하세요.
                </p>
                {spriteGuideUrl && (
                  <div className="sprite-guide-viewport">
                    <img
                      className="sprite-guide-modal-img"
                      style={
                        guideZoom === "fit"
                          ? { width: "100%", height: "auto" }
                          : {
                              width: `${Math.round(12.4 * guideZoom)}px`,
                              maxWidth: "none",
                              height: "auto",
                              cursor: guideZoom === 200 ? "zoom-out" : "zoom-in",
                            }
                      }
                      src={spriteGuideUrl}
                      alt="일러스트 구도 및 21개 파츠 텍스처 아틀라스 분해 예시"
                      onClick={() =>
                        setGuideZoom((z) => (z === "fit" ? 150 : z === 150 ? 200 : "fit"))
                      }
                      title="클릭하여 창 맞춤 / 150% / 200% 전환"
                    />
                  </div>
                )}
                <div className="two-buttons" style={{ marginTop: 14 }}>
                  <button onClick={() => setModal("help")}>
                    ← 사용 가이드로
                  </button>
                  <button
                    onClick={() => {
                      downloadSpriteGuide();
                      notify("텍스처 아틀라스 준비 가이드 PNG를 저장했습니다.");
                    }}
                  >
                    <Download size={14} />
                    고해상도 가이드 PNG 저장
                  </button>
                  <button
                    className="primary"
                    onClick={() => {
                      setModal(null);
                      void demoFile().then(openImage);
                    }}
                  >
                    샘플 일러스트로 체험
                  </button>
                </div>
              </>
            ) : modal === "updates" ? (
              <>
                <h2>앱 버전 및 자동 업데이트</h2>
                <p>
                  현재 설치된 버전은 <strong>v{appVersion}</strong>입니다. 서명 검증(Minisign)된 공식 업데이트 매니페스트만 자동 설치합니다.
                </p>
                <div className="update-box">
                  <div className="model-row-head">
                    <div>
                      <strong>
                        {updateInfo?.status === "available"
                          ? `새 버전 v${updateInfo.latestVersion ?? ""} 사용 가능`
                          : updateInfo?.status === "unsigned-release"
                            ? `릴리스 v${updateInfo.latestVersion ?? ""} (수동 다운로드 안내)`
                            : updateInfo?.status === "up-to-date"
                              ? "최신 버전 사용 중"
                              : checkingUpdate
                                ? "업데이트 확인 중…"
                                : "업데이트 상태"}
                      </strong>
                      <small>
                        {updateInfo?.message ??
                          "업데이트 확인 버튼을 눌러 최신 배포 버전을 조회하세요."}
                      </small>
                    </div>
                    <span
                      className={`prov-chip ${
                        updateInfo?.status === "available"
                          ? "prov-manual"
                          : updateInfo?.status === "up-to-date"
                            ? "prov-model"
                            : "prov-estimated"
                      }`}
                    >
                      {updateInfo?.status === "available"
                        ? "설치 가능"
                        : updateInfo?.status === "up-to-date"
                          ? "최신"
                          : updateInfo?.status === "unsigned-release"
                            ? "서명 미배포"
                            : "대기"}
                    </span>
                  </div>
                  {updateInfo?.notes && (
                    <pre className="update-notes">{updateInfo.notes}</pre>
                  )}
                  {installingUpdate && updateProgressPct !== null && (
                    <div className="update-progress">
                      <div
                        className="update-progress-bar"
                        style={{ width: `${updateProgressPct}%` }}
                      />
                    </div>
                  )}
                </div>
                <label className="style-preset-field" style={{ marginTop: 10 }}>
                  <span>업데이트 매니페스트 URL (선택 · 비우면 공식 GitHub Releases 사용)</span>
                  <input
                    type="url"
                    placeholder="https://github.com/jinhoOps/flat2rig/releases/latest/download/latest.json"
                    value={updateCustomUrl}
                    disabled={checkingUpdate || installingUpdate}
                    onChange={(e) => setUpdateCustomUrl(e.target.value)}
                  />
                </label>
                <div className="two-buttons" style={{ marginTop: 14 }}>
                  <button
                    disabled={checkingUpdate || installingUpdate}
                    onClick={() => void runUpdateCheck()}
                  >
                    <RefreshCw size={14} className={checkingUpdate ? "spin" : ""} />
                    {checkingUpdate ? "확인 중…" : "지금 다시 확인"}
                  </button>
                  {updateDownloaded ? (
                    <button className="primary" onClick={() => void relaunchApp()}>
                      앱 재시작하여 업데이트 적용
                    </button>
                  ) : updateInfo?.status === "available" ? (
                    <button
                      className="primary"
                      disabled={installingUpdate || !desktop}
                      onClick={() => void runUpdateInstall()}
                    >
                      <Download size={14} />
                      {installingUpdate
                        ? `설치 중 (${updateProgressPct ?? 0}%)`
                        : "지금 다운로드 및 설치"}
                    </button>
                  ) : (
                    <button onClick={() => setModal(null)}>닫기</button>
                  )}
                </div>
              </>
            ) : modal === "seethrough" ? (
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
            ) : modal === "artReimport" && pendingArtReimport ? (
              <>
                <h2>수정된 PSD 다시 가져오기</h2>
                <ArtPsdReimportModal
                  fileName={pendingArtReimport.fileName}
                  report={pendingArtReimport.report}
                  busy={!!busy}
                  onApply={confirmArtPsdReimport}
                  onCancel={() => {
                    setPendingArtReimport(null);
                    setModal(null);
                  }}
                />
              </>
            ) : (
              <>
                <h2>작업 순서</h2>
                <div className="modal-actions-row">
                  <button
                    className="primary"
                    onClick={() => {
                      setGuideZoom("fit");
                      setModal("spriteGuide");
                    }}
                  >
                    <CircleHelp size={15} />
                    권장 일러스트 · 텍스처 아틀라스 예시 확대 보기
                  </button>
                  <button
                    onClick={() => {
                      downloadSpriteGuide();
                      notify("텍스처 아틀라스 준비 가이드 PNG를 저장했습니다.");
                    }}
                  >
                    <Download size={14} />
                    가이드 PNG 저장
                  </button>
                </div>
                <ol className="help-list">
                  <li>
                    <strong>이미지 열기 (일반 LD / SD 치비)</strong>정면 흉상 PNG/JPEG를 준비합니다.
                    작업 해상도는 긴 변 최대 2,048px입니다. 일반 등신과 SD 치비는 자동 판별되며 실루엣 패널에서 수동 전환할 수 있습니다.
                  </li>
                  <li>
                    <strong>얼굴과 랜드마크 맞추기</strong>YOLOv3+HRNetV2가
                    얼굴과 28점 랜드마크를 자동 추출합니다. 다중 얼굴 후보를
                    전환하거나 F/L로 수동 수정하세요.
                  </li>
                  <li>
                    <strong>파츠 분리·클릭 보정</strong>MobileSAM과 랜드마크
                    하이브리드 분할을 실행하고 클릭 보정(P)·브러시(B/E)로
                    다듬습니다.
                  </li>
                  <li>
                    <strong>가림 보완·차이 확인</strong>가림 보완은 가시 마스크와
                    분리된 12px 인접색 외삽이며, 눈·입·머리카락 내부 디테일은
                    생성되지 않으므로 필요시 PNG로 교체하세요.
                  </li>
                  <li>
                    <strong>움직임 확인·내보내기</strong>윤곽·랜드마크 메쉬와
                    극단 포즈 경고를 점검한 뒤 Cubism용 PSD·패키지를 내보냅니다.
                  </li>
                </ol>
                <p className="muted tiny">
                  열기 Ctrl+O · 저장 Ctrl+S · 내보내기 Ctrl+E · 실행 취소 Ctrl+Z · 다시 실행
                  Ctrl+Shift+Z · 확대/축소 Ctrl+휠 · 맞춤 Ctrl+0 · 선택 V · 얼굴 F · 랜드마크 L · 클릭 보정 P · 브러시 B · 지우개 E
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
