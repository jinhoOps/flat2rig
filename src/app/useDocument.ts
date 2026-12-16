import { useRef, useState } from "react";
import {
  buildPsdParts,
  landmarkMidlinePsd,
  openPsdSession,
  projectFromLayerBuild,
  type PsdSession,
  splitChangesWithMidline,
  withRebuiltLayerParts,
} from "../layerProject";
import { PART_DEFS, type Project } from "../types";
import { loadProject } from "../io";
import { loadImage, pixels, readImage } from "../images";
import { synthesizeShapeAssetsForProject } from "../rig/shapes";
import { analyzeFace } from "../native";
import { MAX_PSD_BYTES } from "../psdLayers";
import { demoFile } from "../demo";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";
import type { RigMeshes } from "./useRigMeshes";
import type { Prompts } from "./usePrompts";
import { applyAnalysisResponse } from "./landmarks";
import { faceFromLayers } from "../layerLandmarks";
import type { AutoSeparation } from "./autoSeparation/useAutoSeparation";
import type { Library } from "./useLibrary";
import { type LibraryMeta, type LibrarySource, loadFromLibrary } from "../library/api";

/** What waits while the open work is saved, and how to open it afterwards. */
interface PendingDrop {
  name: string;
  open: () => void;
}

/** Opening projects, layered PSDs and illustrations. */
export function useDocument(
  runner: TaskRunner,
  store: ProjectStore,
  view: WorkspaceView,
  rig: RigMeshes,
  prompts: Prompts,
  autoSeparation: AutoSeparation,
  library: Library,
) {
  const { setDoneNotice, task, notify, analysisJobSeq, celebrate, setError } = runner;
  const { replaceProject, setDirty, update, projectRef, dirty, project } = store;
  const { resetView, setPlaying, setModal, changeTab } = view;
  const { resetRig } = rig;
  const { resetPrompts } = prompts;
  const { loadSettings } = autoSeparation;
  const [pendingDrop, setPendingDrop] = useState<PendingDrop | null>(null);
  /** B1: an opened layered PSD waiting on the mapping screen (null = none). */
  const [psdSession, setPsdSession] = useState<PsdSession | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  const psdInput = useRef<HTMLInputElement>(null);
  const openInput = useRef<HTMLInputElement>(null);
  const partInput = useRef<HTMLInputElement>(null);
  /** A save before switching projects is on its way. */
  const switching = useRef(false);
  /** Shows another project with everything that belonged to the previous one cleared. */
  const reset = (p: Project, from: { source: LibrarySource | string; id?: string }) => {
    replaceProject(p, from);
    resetView(p);
    resetRig(p);
    resetPrompts();
    loadSettings(p);
    setDoneNotice(null);
  };
  /**
   * True when `open` has to wait: the desktop app first saves the open work into the library and
   * asks only when that fails; the web build asks whether to download it.
   */
  const asksBeforeReplacing = (name: string, open: () => void) => {
    const cur = projectRef.current;
    if (!cur) return false;
    const ask = () => {
      setPendingDrop({ name, open });
      setModal("replaceWorkspace");
    };
    if (library.available) {
      if (!store.dirtyRef.current) return false;
      if (!switching.current) {
        switching.current = true;
        void library.flush().then((saved) => {
          switching.current = false;
          if (saved) open();
          else ask();
        });
      }
      return true;
    }
    if (!(dirty || cur.parts.length > 0)) return false;
    ask();
    return true;
  };
  const openProjectFile = (file?: File, force = false) => {
    if (!file || (!force && asksBeforeReplacing(file.name, () => openProjectFile(file, true)))) return;
    setPendingDrop(null);
    void task("프로젝트 불러오는 중", async (signal) => {
      const loaded = loadProject(new Uint8Array(await file.arrayBuffer()));
      const img = await loadImage(loaded.source);
      signal.throwIfAborted();
      const prepared =
        loaded.parts.length > 0
          ? synthesizeShapeAssetsForProject(loaded, pixels(img, loaded.width, loaded.height), false)
          : loaded;
      reset(prepared, { source: "file" });
      // A file from disk is copied into the library; the file itself is left alone.
      if (library.available) setDirty(true);
      notify("프로젝트를 불러왔습니다.");
    });
  };
  const openFromLibrary = (meta: LibraryMeta, force = false) => {
    if (project && library.openId === meta.id) return;
    if (!force && asksBeforeReplacing(meta.name, () => openFromLibrary(meta, true))) return;
    setPendingDrop(null);
    void task("프로젝트 불러오는 중", async (signal) => {
      const loaded = { ...loadProject(await loadFromLibrary(meta.id)), name: meta.name };
      const img = await loadImage(loaded.source);
      signal.throwIfAborted();
      const prepared =
        loaded.parts.length > 0
          ? synthesizeShapeAssetsForProject(loaded, pixels(img, loaded.width, loaded.height), false)
          : loaded;
      reset(prepared, { id: meta.id, source: meta.source });
      library.noteSaved(meta.id, meta.updatedAt);
    });
  };
  const openImage = (file?: File, force = false, source: LibrarySource = "image") => {
    if (!file || (!force && asksBeforeReplacing(file.name, () => openImage(file, true, source)))) return;
    setPendingDrop(null);
    const jobId = ++analysisJobSeq.current;
    void task("이미지 준비 · 얼굴 검출 중", async (signal, report) => {
      report(0, 2, "이미지 준비");
      const p = await readImage(file);
      signal.throwIfAborted();
      reset(p, { source });
      setDirty(true);
      const data = pixels(await loadImage(p.source), p.width, p.height);
      report(1, 2, "얼굴 검출");
      const res = await analyzeFace(data, p.width, p.height, null, jobId, signal);
      signal.throwIfAborted();
      const current = projectRef.current;
      if (!current || jobId !== analysisJobSeq.current || current.source !== p.source) return;
      const updated = applyAnalysisResponse(current, res, false);
      update(updated);
      notify(res.message);
    });
  };
  const openPsd = (file?: File, force = false) => {
    if (!file || (!force && asksBeforeReplacing(file.name, () => openPsd(file, true)))) return;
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
      // Whatever is still unsaved in the project this one replaces.
      if (library.available) await library.flush();
      reset(next, { source: "psd" });
      setDirty(true);
      report(1, steps, "얼굴 검출 (합성 이미지)");
      const res = await analyzeFace(build.composite, build.width, build.height, null, jobId, signal);
      signal.throwIfAborted();
      if (jobId !== analysisJobSeq.current) return;
      next = applyAnalysisResponse(next, res, false);
      // With the face read off the layers, a missing detector is nothing the user has to fix.
      const fromLayers = faceFromLayers(next.landmarkProvenance);
      const faceNote = fromLayers && res.status !== "detected" ? "얼굴 위치는 레이어에서 잡았습니다." : res.message;
      if (fromLayers && res.status !== "detected") next = { ...next, analysisStatus: "idle", analysisNote: undefined };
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
      const missing = (next.layerSource?.missingDefaultParts ?? []).map(
        (id) => PART_DEFS.find((d) => d[0] === id)?.[1] ?? id,
      );
      notify(
        `레이어로 파츠 ${build.parts.length}개를 만들었습니다. ${faceNote}${missing.length ? ` 레이어가 없는 기본 파츠: ${missing.join(", ")} (자동으로 채우지 않음).` : ""}`,
      );
      celebrate(
        `${next.name} · 파츠 ${build.parts.length}개 완성`,
        `눈 · 입 모양과 표정 ${next.expressions.length}종을 준비했습니다`,
        {
          label: "움직임 보기",
          onSelect: () => {
            changeTab("play");
            setPlaying(true);
          },
        },
      );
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
    if (!/^image\/(png|jpeg)$/.test(file.type) && !/\.(png|jpe?g)$/i.test(file.name)) {
      setError("PNG, JPG 이미지, 레이어 PSD 또는 .flat2rig 파일만 불러올 수 있습니다.");
      return;
    }
    openImage(file);
  };
  /** Opens the file that waited behind the save dialog. */
  const openPendingDrop = () => {
    const drop = pendingDrop;
    setPendingDrop(null);
    setModal(null);
    if (!drop) return;
    drop.open();
  };
  /** Start screen or PSD mapping: one task fills the window, so the editing panels stay away. */
  const focusMode = !project || !!psdSession;
  const openSample = () => {
    void demoFile().then((file) => openImage(file, false, "sample"));
  };
  return {
    pendingDrop,
    setPendingDrop,
    psdSession,
    setPsdSession,
    input,
    projectInput,
    psdInput,
    openInput,
    partInput,
    openProjectFile,
    openFromLibrary,
    openImage,
    openPsd,
    generateFromPsd,
    asksBeforeReplacing,
    clearPendingDrop: () => setPendingDrop(null),
    /** Shows a project built elsewhere in place of the open one. */
    showProject: (p: Project, source: LibrarySource) => reset(p, { source }),
    openIncomingFile,
    openPendingDrop,
    focusMode,
    openSample,
  };
}

export type Document = ReturnType<typeof useDocument>;
