import { useRef, useState } from "react";
import { folderKind, type FolderKind } from "../engine-live/folderKind";
import { loadImage, pixels } from "../images";
import { analyzeFace } from "../native";
import { synthesizeShapeAssetsForProject } from "../rig/shapes";
import { faceFrom, figureCrown } from "../sheets/face";
import { figureOf, type Pictures } from "../sheets/folder";
import { TURN } from "../sheets/pack";
import { buildProject, restComposite } from "../sheets/project";
import { onColor, type Raster } from "../sheets/raster";
import type { Finding } from "../sheets/selfcheck";
import type { SheetsReply, SheetsRequest } from "../sheets/sheets.worker";
import { parseSpec, type SheetName } from "../sheets/spec";
import type { useDocument } from "./useDocument";
import type { ProjectStore } from "./useProjectStore";
import type { TaskRunner } from "./useTaskRunner";
import type { WorkspaceView } from "./useWorkspaceView";

export async function rasterOf(source: Blob | string): Promise<Raster> {
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  try {
    const image = await loadImage(url);
    const width = image.naturalWidth,
      height = image.naturalHeight;
    return { data: pixels(image, width, height), width, height };
  } finally {
    if (typeof source !== "string") URL.revokeObjectURL(url);
  }
}

function cutInWorker(request: SheetsRequest, signal: AbortSignal) {
  const worker = new Worker(new URL("../sheets/sheets.worker.ts", import.meta.url), { type: "module" });
  return new Promise<Exclude<SheetsReply, { error: string }>>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("CANCELLED")), { once: true });
    worker.onmessage = ({ data }: MessageEvent<SheetsReply>) => ("error" in data ? reject(new Error(data.error)) : resolve(data));
    worker.onerror = (e) => reject(new Error(e.message || "파츠 시트를 자르지 못했습니다. 그림을 확인하고 다시 열어 주세요."));
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}

/** The part-sheet folder an AI agent made (`skills/live2d-character`) → a project. */
export function useSheets(runner: TaskRunner, store: ProjectStore, view: WorkspaceView, doc: ReturnType<typeof useDocument>) {
  const { task, notify, analysisJobSeq } = runner;
  const sheetsInput = useRef<HTMLInputElement>(null);
  const [sheetFindings, setSheetFindings] = useState<Finding[]>([]);
  const [wrongFolder, setWrongFolder] = useState<FolderKind | null>(null);

  const openSheets = (files: File[], force = false) => {
    // The folder's own `sheets.json`, and the pictures beside it.
    const own = files
      .filter((f) => f.name === "sheets.json")
      .sort((a, b) => a.webkitRelativePath.length - b.webkitRelativePath.length)[0];
    if (!own) {
      const kind = folderKind(files);
      const character = kind.packs.length > 0 || !!kind.nested;
      const other = character || kind.projects.length > 0 || kind.psd.length > 0;
      runner.setError(
        character
          ? "완성된 캐릭터 폴더는 「캐릭터 폴더 열기」로 여세요."
          : other
            ? "파츠 그림 폴더가 아닙니다. 안내 창에서 여는 방법을 확인하세요."
            : "파츠 그림 폴더가 아닙니다. 「AI로 파츠 그림 만들기」(1단계)로 만든 폴더를 고르세요.",
      );
      if (other) {
        setWrongFolder(kind);
        view.setModal("wrongFolder");
      }
      return;
    }
    if (!force && doc.asksBeforeReplacing(own.name, () => openSheets(files, true))) return;
    doc.clearPendingDrop();
    const jobId = ++analysisJobSeq.current;
    void task("파츠 시트 자르는 중", async (signal, report) => {
      report(0, 3, "그림 읽기");
      const spec = parseSpec(await own.text());
      const folder = own.webkitRelativePath.slice(0, -own.name.length);
      const pictures: Pictures = {};
      for (const [name, sheet] of Object.entries(spec.sheets)) {
        const file = files.find((f) => f.name === sheet.file && f.webkitRelativePath === folder + sheet.file);
        if (!file) throw new Error(`폴더에 ${sheet.file} 그림이 없습니다. 그림을 만든 AI에게 빠진 그림을 받아 주세요.`);
        pictures[name as SheetName] = await rasterOf(file);
      }
      report(1, 3, "앞 그림에서 얼굴 찾기");
      const figure = figureOf(spec, pictures);
      const seen = await analyzeFace(onColor(figure, [255, 255, 255]).data, figure.width, figure.height, null, jobId, signal);
      if (seen.status !== "detected" || !seen.rigLandmarks) throw new Error(seen.message);
      const found = faceFrom({ bbox: [0, 0, 0, 0], score: seen.bestRawScore, points: seen.points28, landmarks: seen.rigLandmarks });
      const face = { ...found, crown: { x: found.mid.x, y: figureCrown(figure, found) } };
      report(2, 3, "파츠 자르고 맞추기");
      const cut = await cutInWorker({ spec, pictures, face }, signal);
      signal.throwIfAborted();
      const { width, height } = figure;
      let project = buildProject(spec.name, face, cut.layers, width, height);
      if (cut.turn < TURN.full) project.engineExport = { headTurn: "soft" };
      project = synthesizeShapeAssetsForProject(project, restComposite(cut.layers, width, height).data, true);
      doc.showProject(project, "sheets");
      store.setDirty(true);
      setSheetFindings(cut.findings);
      view.setModal("sheetReport");
      notify(`파츠 ${cut.layers.length}개를 만들었습니다.`);
    });
  };

  return { sheetsInput, openSheets, sheetFindings, wrongFolder };
}
