import { useEffect, useState } from "react";
import { PARAM_GROUPS, type Parameters, type Project, REST, type Tool } from "../types";
import { isExperimentalAutoProject } from "../workspace/layers";
import { type NavTool } from "../workspace/shortcuts";
import { type AppTab } from "./labels";
import { type TextureViewMode } from "../workspace/ExposureWarningsPanel";
import { renderSpriteGuideCanvas } from "../demo";
import { clamp } from "../engine";
import { DEFAULT_TRACKING_CONFIG, type TrackingConfig } from "../studio/faceTracker";

const THEME_KEY = "flat2rig.theme";
function loadTheme(): "dark" | "light" {
  try {
    return window.localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/** What is shown and how: steps, dialogs, tools, overlays, zoom, pose. */
export function useWorkspaceView() {
  const [selected, setSelected] = useState("face");
  const [tool, setToolState] = useState<Tool>("landmark");
  /** T11a: hand / zoom sit beside the edit tool; picking an edit tool leaves navigation mode. */
  const [navTool, setNavTool] = useState<NavTool | null>(null);
  const setTool = (t: Tool) => {
    setToolState(t);
    setNavTool(null);
  };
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
  const [tab, setTab] = useState<AppTab>("prepare");
  /** Steps opened and results saved since this project was loaded (step check marks). */
  const [visited, setVisited] = useState<ReadonlySet<AppTab>>(new Set());
  const [delivered, setDelivered] = useState(false);
  const [advancedPreview, setAdvancedPreview] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [radius, setRadius] = useState(18);
  const [tolerance, setTolerance] = useState(32);
  const [overlay, setOverlay] = useState(true);
  const [fillOverlay, setFillOverlay] = useState(true);
  const [compareDiff, setCompareDiff] = useState(false);
  const [wire, setWire] = useState(false);
  const [original, setOriginal] = useState(false);
  const [solo, setSolo] = useState(false);
  const [textureViewMode, setTextureViewMode] = useState<TextureViewMode>("effective");
  const [activeWorstPoseId, setActiveWorstPoseId] = useState<string | null>(null);
  const [parameters, setParameters] = useState<Parameters>({ ...REST });
  const [paramGroupFilter, setParamGroupFilter] = useState<string>(PARAM_GROUPS[0].id);
  const [playing, setPlaying] = useState(false);
  const [trackingConfig, setTrackingConfig] = useState<TrackingConfig>(DEFAULT_TRACKING_CONFIG);
  const [trackingNote, setTrackingNote] = useState<string | null>(null);
  const updateTrackingConfig = (patch: Partial<TrackingConfig>) =>
    setTrackingConfig((prev) => ({ ...prev, ...patch }));
  const [modal, setModal] = useState<
    | "export"
    | "regenerate"
    | "reanalysis"
    | "replaceWorkspace"
    | "models"
    | "seethrough"
    | "ming"
    | "artReimport"
    | "help"
    | "spriteGuide"
    | "updates"
    | "engine"
    | null
  >(null);
  const [guideZoom, setGuideZoom] = useState<"fit" | 100 | 150 | 200>("fit");
  const [spriteGuideUrl, setSpriteGuideUrl] = useState<string>("");
  useEffect(() => {
    setSpriteGuideUrl(renderSpriteGuideCanvas().toDataURL("image/png"));
  }, []);
  const isRigStage = tab === "expressions" || tab === "adjust" || tab === "play";
  const preview = isRigStage || (tab === "advanced" && advancedPreview);
  /** A fresh view for another project. */
  const resetView = (p: Project) => {
    setParameters({ ...(p.rigProfile?.neutralParameters ?? REST) });
    setPlaying(false);
    setTrackingConfig(DEFAULT_TRACKING_CONFIG);
    setTrackingNote(null);
    setZoom(1);
    setSolo(false);
    setOriginal(false);
    setCompareDiff(false);
    setTab("prepare");
    setVisited(new Set());
    setDelivered(false);
    setLayersOpen(p.parts.length > 0);
    if (!isExperimentalAutoProject(p)) {
      // A layered PSD opens as the plain artwork; the overlays stay one click away.
      setOverlay(false);
      setFillOverlay(false);
    }
    setAdvancedPreview(false);
    setTool(p.parts.length ? "select" : "face");
    setSelected(p.parts.find((t) => t.id === "face")?.id ?? p.parts[0]?.id ?? "face");
  };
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
  const zoomIn = () => setZoom((z) => clamp(z + 0.25, 0.25, 4));
  const zoomOut = () => setZoom((z) => clamp(z - 0.25, 0.25, 4));
  const openSpriteGuide = () => {
    setGuideZoom("fit");
    setModal("spriteGuide");
  };
  return {
    selected,
    setSelected,
    tool,
    setToolState,
    navTool,
    setNavTool,
    setTool,
    theme,
    setTheme,
    dockOpen,
    setDockOpen,
    propsOpen,
    setPropsOpen,
    layersOpen,
    setLayersOpen,
    tab,
    setTab,
    visited,
    setVisited,
    delivered,
    setDelivered,
    advancedPreview,
    setAdvancedPreview,
    zoom,
    setZoom,
    radius,
    setRadius,
    tolerance,
    setTolerance,
    overlay,
    setOverlay,
    fillOverlay,
    setFillOverlay,
    compareDiff,
    setCompareDiff,
    wire,
    setWire,
    original,
    setOriginal,
    solo,
    setSolo,
    textureViewMode,
    setTextureViewMode,
    activeWorstPoseId,
    setActiveWorstPoseId,
    parameters,
    setParameters,
    paramGroupFilter,
    setParamGroupFilter,
    playing,
    setPlaying,
    trackingConfig,
    setTrackingConfig,
    updateTrackingConfig,
    trackingNote,
    setTrackingNote,
    modal,
    setModal,
    guideZoom,
    setGuideZoom,
    spriteGuideUrl,
    setSpriteGuideUrl,
    isRigStage,
    preview,
    resetView,
    changeTab,
    zoomIn,
    zoomOut,
    openSpriteGuide,
  };
}

export type WorkspaceView = ReturnType<typeof useWorkspaceView>;
