import { useRef, useState } from "react";
import {
  analyzeArtPsdReimport,
  applyArtPsdReimport,
  type ArtPsdReimportReport,
  type CsvTemplate,
  exportBundle,
  exportEditableArtPsd,
  exportPsd,
  safeName,
  saveProject,
} from "../io";
import {
  buildAllPartMeshes,
  buildAllPartTextures,
  buildProjectSubstituteTextures,
  renderDeterministicSnapshot,
} from "../rig/render";
import { loadImage, pixels } from "../images";
import { saveFile } from "../native";
import { exportStudioPackZip } from "../studio/manifestExport";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";
import type { WorkspaceView } from "./useWorkspaceView";
import type { RigMeshes } from "./useRigMeshes";

/** Saving, exporting and the external PSD round trip. */
export function useExports(runner: TaskRunner, store: ProjectStore, view: WorkspaceView, rig: RigMeshes) {
  const { task, notify, celebrate, setError } = runner;
  const { projectRef, projectTextures, setDirty, project, commit } = store;
  const { setModal, parameters, setDelivered } = view;
  const { meshes, skinningRef } = rig;
  const [csv, setCsv] = useState<CsvTemplate | null>(null);
  const [pendingArtReimport, setPendingArtReimport] = useState<{
    fileName: string;
    bytes: Uint8Array;
    report: ArtPsdReimportReport;
  } | null>(null);
  const reimportPsdInput = useRef<HTMLInputElement>(null);
  const csvInput = useRef<HTMLInputElement>(null);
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
      const blob = await new Promise<Blob | null>((resolve) => snap.canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("PNG 생성에 실패했습니다.");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const expTag = safeName(p.activeExpressionId || "neutral");
      const saved = await saveFile(`${safeName(p.name)}_${expTag}.png`, bytes, "image/png");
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
  const output = (kind: "bundle" | "psd") => {
    if (!project) return;
    setModal(null);
    void task(kind === "bundle" ? "Cubism 인계 패키지 생성 중" : "레이어드 PSD 생성 중", async (signal) => {
      const bytes = kind === "bundle" ? await exportBundle(project, csv) : await exportPsd(project);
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
    });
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
  const exportStudioPack = () => {
    const cur = projectRef.current;
    if (!cur || !cur.parts.length) return;
    setModal(null);
    void task("스튜디오 팩 생성 중", async (signal) => {
      const bytes = await exportStudioPackZip(cur);
      signal.throwIfAborted();
      const saved = await saveFile(`${safeName(cur.name)}_studio_pack.zip`, bytes);
      if (saved) {
        setDelivered(true);
        notify("47파츠 스튜디오 팩(rig.json · .exp3.json · QA 리포트)을 내보냈습니다.");
        celebrate(
          "스튜디오 팩을 내보냈습니다",
          `표정 ${cur.expressions.length}종 (.exp3.json) · rig.json v2 · qa-report.json`,
        );
      }
    });
  };
  return {
    csv,
    setCsv,
    pendingArtReimport,
    setPendingArtReimport,
    reimportPsdInput,
    csvInput,
    exportCurrentFramePng,
    save,
    output,
    exportStudioPack,
    exportArtPsdForEdit,
    inspectArtPsdReimport,
    confirmArtPsdReimport,
  };
}

export type Exports = ReturnType<typeof useExports>;
