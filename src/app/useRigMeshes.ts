import { useEffect, useRef, useState } from "react";
import type { Mesh, Project } from "../types";
import { buildRig, type MeshQualityReport } from "../native";
import { type SkinningCache, skinningCacheFrom, skinningCacheMatches, usesAutoGlue } from "../rig/skinning";
import type { TaskRunner } from "./useTaskRunner";
import type { ProjectStore } from "./useProjectStore";

/** ArtMeshes and skinning of the current project, solved again when their inputs change. */
export function useRigMeshes(runner: TaskRunner, store: ProjectStore) {
  const { setError } = runner;
  const { project } = store;
  const [meshes, setMeshes] = useState<Map<string, Mesh>>(new Map());
  const [meshWarnings, setMeshWarnings] = useState<MeshQualityReport[]>([]);
  const [meshing, setMeshing] = useState(false);
  // Last solved rig with its inputs: skips re-solving while masks, order and landmarks are unchanged.
  const skinningRef = useRef<SkinningCache | undefined>(undefined);
  const resetRig = (p: Project) => {
    setMeshes(new Map());
    setMeshWarnings([]);
    skinningRef.current = p.skinningCache;
  };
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
      void buildRig(project.parts, project.width, project.height, project.landmarks, usesAutoGlue(project))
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
  return { meshes, meshWarnings, meshing, skinningRef, resetRig };
}

export type RigMeshes = ReturnType<typeof useRigMeshes>;
