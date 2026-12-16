import type { LandmarkId, LandmarkProvenance, Project } from "../types";
import type { FaceAnalysisResponse } from "../native";

const LANDMARK_IDS: readonly LandmarkId[] = ["eyeL", "eyeR", "mouth", "chin", "crown"];
const ESTIMATED: LandmarkProvenance = {
  eyeL: "estimated",
  eyeR: "estimated",
  mouth: "estimated",
  chin: "estimated",
  crown: "estimated",
};

export function landmarkProvenance(p: Project): LandmarkProvenance {
  return p.landmarkProvenance ?? ESTIMATED;
}

export function manualLandmarks(p: Project): LandmarkId[] {
  return LANDMARK_IDS.filter((k) => p.landmarkProvenance?.[k] === "manual");
}

/** Applies a detection; `preserveManual` keeps landmarks the user placed. */
export function applyAnalysisResponse(
  base: Project,
  res: FaceAnalysisResponse,
  preserveManual: boolean,
): Project {
  const prevProv = landmarkProvenance(base);
  const nextLandmarks = { ...base.landmarks };
  const nextProvenance: LandmarkProvenance = { ...prevProv };
  if (res.rigLandmarks) {
    for (const id of LANDMARK_IDS) {
      if (preserveManual && prevProv[id] === "manual") continue;
      // The drawn layers place the face better than a detector guessing from the picture.
      if (prevProv[id] === "layer") continue;
      nextLandmarks[id] = res.rigLandmarks[id];
      nextProvenance[id] = res.rigProvenance?.[id] ?? "model";
    }
  }
  return {
    ...base,
    imageHash: res.imageHash || base.imageHash,
    faceCandidates: res.candidates.length ? res.candidates : base.faceCandidates,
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
}
