/**
 * Phase 2: Studio rig.json (schema 2) + .exp3.json expression pack exporter.
 *
 * Honest export boundary (`AGENTS.md §5`):
 * - Exports clean-room `rig.json` (schema 2), standard `.exp3.json` parameter delta presets,
 *   and `qa-report.json`. Does not emit proprietary `.moc3` binaries.
 */
import { strToU8, zipSync, type Zippable } from "fflate";
import { PARAM_DEFS, REST, type ExpressionPreset, type Parameters, type Part, type Project } from "../types";
import { resolveStudioGroup, resolveStudioRole } from "./partHierarchy";
import { analyzeStudioRigQa, deriveStudioPivotsFromProject } from "./rigQa";
import type { StudioPartRole, StudioPartSpec, StudioRigManifest } from "./types";

function defaultMeshForRole(role: StudioPartRole): [number, number] {
  switch (role) {
    case "body_inner":
      return [16, 36];
    case "back_hair":
    case "bangs":
      return [16, 16];
    case "skirt":
    case "face_base":
      return [14, 14];
    case "side_hair_L":
    case "side_hair_R":
    case "jacket_torso":
      return [12, 14];
    case "arm_L":
    case "arm_R":
      return [10, 14];
    case "nose":
      return [2, 2];
    default:
      return [8, 6];
  }
}

function resolveClipById(role: StudioPartRole, activeIds: ReadonlySet<string>): string | undefined {
  if (
    role === "eye_iris_L" ||
    role === "eye_highlight_main_L" ||
    role === "eye_highlight_sub_L" ||
    role === "eye_starry_L"
  ) {
    if (activeIds.has("eye_L_sclera")) return "eye_L_sclera";
    if (activeIds.has("eyeL_white")) return "eyeL_white";
  }
  if (
    role === "eye_iris_R" ||
    role === "eye_highlight_main_R" ||
    role === "eye_highlight_sub_R" ||
    role === "eye_starry_R"
  ) {
    if (activeIds.has("eye_R_sclera")) return "eye_R_sclera";
    if (activeIds.has("eyeR_white")) return "eyeR_white";
  }
  if (role === "mouth_tongue" || role === "mouth_teeth") {
    if (activeIds.has("mouth_cavity")) return "mouth_cavity";
    if (activeIds.has("mouth_inner")) return "mouth_inner";
  }
  if (role === "neck_shadow") {
    if (activeIds.has("body_inner")) return "body_inner";
    if (activeIds.has("neck")) return "neck";
    if (activeIds.has("body")) return "body";
  }
  return undefined;
}

function computePartBounds(part: Part, width: number, height: number) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if ((part.mask[i] ?? 0) > 6 || (part.fillMask?.[i] ?? 0) > 6) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return undefined;
  return {
    x: minX,
    y: minY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}

/**
 * Generates an `.exp3.json` expression preset document mapped to official `PARAM_DEFS` IDs.
 */
export function buildExp3Json(
  expression: ExpressionPreset,
  neutral: Parameters = REST,
): {
  Type: "Live2D Expression";
  FadeInTime: number;
  FadeOutTime: number;
  Parameters: Array<{ Id: string; Value: number; Blend: "Add" }>;
} {
  const fadeSec = Math.max(0.05, Math.min(3, (expression.transitionMs || 180) / 1000));
  const strength = Number.isFinite(expression.strength) ? expression.strength : 1;
  const paramsOut: Array<{ Id: string; Value: number; Blend: "Add" }> = [];

  for (const def of PARAM_DEFS) {
    const rawTarget = expression.parameters[def.key];
    if (typeof rawTarget !== "number" || !Number.isFinite(rawTarget)) continue;
    const baseVal = neutral[def.key] ?? def.value;
    const delta = Number(((rawTarget - baseVal) * strength).toFixed(4));
    if (Math.abs(delta) > 1e-4) {
      paramsOut.push({ Id: def.id, Value: delta, Blend: "Add" });
    }
  }

  return {
    Type: "Live2D Expression",
    FadeInTime: Number(fadeSec.toFixed(3)),
    FadeOutTime: Number(fadeSec.toFixed(3)),
    Parameters: paramsOut,
  };
}

/**
 * Converts a `flat2rig` project into a clean-room `StudioRigManifest` (`schema: 2`).
 */
export function buildStudioRigManifest(project: Project): StudioRigManifest {
  const ordered = [...project.parts]
    .map((part, idx) => ({ part, idx }))
    .sort((a, b) => (a.part.compositeOrder ?? a.idx) - (b.part.compositeOrder ?? b.idx));

  const activeIds = new Set(
    ordered.filter(({ part }) => part.visible && part.status !== "missing").map(({ part }) => part.id),
  );

  const parts: StudioPartSpec[] = ordered.map(({ part, idx }, zIdx) => {
    const role = resolveStudioRole(part.id, part.role);
    const group = resolveStudioGroup(role);
    const [meshCols, meshRows] = defaultMeshForRole(role);
    const clipTarget =
      project.rigProfile?.clippingTargets?.[part.id] ?? resolveClipById(role, activeIds);
    const bounds = computePartBounds(part, project.width, project.height);
    return {
      id: part.id,
      label: part.name,
      role,
      group,
      zIndex: part.compositeOrder ?? idx ?? zIdx,
      meshCols,
      meshRows,
      blendMode: part.blendMode ?? "normal",
      ...(clipTarget && activeIds.has(clipTarget) ? { clipBy: clipTarget } : {}),
      ...(bounds ? { bounds } : {}),
      visible: part.visible && part.status !== "missing",
      opacity: 1,
      ...(part.role ? { legacyRole: part.role } : {}),
    };
  });

  return {
    schema: 2,
    modelName: project.name,
    canvasWidth: project.width,
    canvasHeight: project.height,
    pivots: deriveStudioPivotsFromProject(project),
    parts,
  };
}

/**
 * Packages `rig.json` (schema 2), `.exp3.json` presets, and `qa-report.json` as a clean-room MIT ZIP.
 */
export async function exportStudioPackZip(project: Project): Promise<Uint8Array> {
  const manifest = buildStudioRigManifest(project);
  const qa = analyzeStudioRigQa(project);
  const neutral = project.rigProfile?.neutralParameters ?? REST;

  const files: Zippable = {};
  files["rig.json"] = strToU8(JSON.stringify(manifest, null, 2));
  files["qa-report.json"] = strToU8(JSON.stringify(qa, null, 2));

  for (const exp of project.expressions) {
    const safeId = exp.id.replace(/[^A-Za-z0-9_-]/g, "_") || "expr";
    const exp3 = buildExp3Json(exp, neutral);
    files[`expressions/${safeId}.exp3.json`] = strToU8(JSON.stringify(exp3, null, 2));
  }

  files["README-studio.txt"] = strToU8(
    [
      `flat2rig Clean-Room Studio Pack — ${project.name}`,
      `Canvas: ${project.width}x${project.height}`,
      `Tier: ${qa.capabilities.tier} (${qa.capabilities.partCount} parts)`,
      `QA Score: ${qa.score}/100`,
      "",
      "Notice:",
      "- rig.json uses flat2rig clean-room schema v2 (MIT).",
      "- expressions/*.exp3.json contain standard parameter-delta expression presets.",
      "- Proprietary Live2D Cubism .moc3 binaries are NOT generated by this exporter.",
    ].join("\n"),
  );

  return zipSync(files, { level: 6 });
}
