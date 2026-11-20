import { unzlibSync } from "fflate";
import { readPsd, writePsdUint8Array, type BlendMode, type Layer } from "ag-psd";
import {
  describeDynamicPart,
  inferPartRole,
  type ArtPsdPartMeta,
  type BlendMode as FlatBlendMode,
  type Part,
  type Project,
} from "./types";
import { pngDataUrl } from "./layerProject";
import { blendStraightPixel, splitVisibleFill } from "./layerParts";

// ---------------------------------------------------------------------------------------------
// Pure-JS PNG RGBA decoder & DataURL helpers (works in both Browser and Node/Vitest)
// ---------------------------------------------------------------------------------------------

export function dataUrlToBytes(dataUrl: string): { mime: string; bytes: Uint8Array } {
  const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw new Error("잘못된 이미지 Data URL 형식입니다.");
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime: m[1], bytes };
}

export function bytesToDataUrl(bytes: Uint8Array, mime = "image/png"): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return `data:${mime};base64,${btoa(text)}`;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePngRgba(pngBytes: Uint8Array): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} {
  if (
    pngBytes.length < 24 ||
    pngBytes[0] !== 137 ||
    pngBytes[1] !== 80 ||
    pngBytes[2] !== 78 ||
    pngBytes[3] !== 71
  ) {
    throw new Error("유효한 PNG 파일이 아닙니다.");
  }
  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Uint8Array[] = [];

  while (pos + 8 <= pngBytes.length) {
    const len = dv.getUint32(pos);
    const type = String.fromCharCode(
      pngBytes[pos + 4],
      pngBytes[pos + 5],
      pngBytes[pos + 6],
      pngBytes[pos + 7],
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > pngBytes.length) break;

    if (type === "IHDR") {
      width = dv.getUint32(dataStart);
      height = dv.getUint32(dataStart + 4);
      bitDepth = pngBytes[dataStart + 8];
      colorType = pngBytes[dataStart + 9];
    } else if (type === "IDAT") {
      idatChunks.push(pngBytes.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    pos = dataEnd + 4;
  }

  if (!width || !height || bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`지원하지 않는 PNG 형식입니다 (${width}x${height}, bit=${bitDepth}, color=${colorType}).`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const totalIdat = idatChunks.reduce((s, c) => s + c.length, 0);
  const compressed = new Uint8Array(totalIdat);
  let off = 0;
  for (const c of idatChunks) {
    compressed.set(c, off);
    off += c.length;
  }
  const raw = unzlibSync(compressed);
  const stride = width * bpp;
  const reconRow = new Uint8Array(stride);
  const prevRow = new Uint8Array(stride);
  const out = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const a = x >= bpp ? reconRow[x - bpp] : 0;
      const b = y > 0 ? prevRow[x] : 0;
      const c = y > 0 && x >= bpp ? prevRow[x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paeth(a, b, c)) & 0xff;
      reconRow[x] = recon;
    }
    prevRow.set(reconRow);
    const rowOut = y * width * 4;
    if (bpp === 4) {
      out.set(reconRow, rowOut);
    } else {
      for (let x = 0, si = 0, di = rowOut; x < width; x++, si += 3, di += 4) {
        out[di] = reconRow[si];
        out[di + 1] = reconRow[si + 1];
        out[di + 2] = reconRow[si + 2];
        out[di + 3] = 255;
      }
    }
  }

  return { width, height, data: out };
}

export function partRgbaFromTexture(part: Part, width: number, height: number): Uint8ClampedArray {
  if (!part.texture) return new Uint8ClampedArray(width * height * 4);
  const { bytes } = dataUrlToBytes(part.texture);
  const decoded = decodePngRgba(bytes);
  if (decoded.width !== width || decoded.height !== height) {
    throw new Error(`파츠 ${part.id} 텍스처 크기가 캔버스(${width}x${height})와 다릅니다.`);
  }
  return decoded.data;
}

// ---------------------------------------------------------------------------------------------
// Fingerprinting for external art.psd change detection
// ---------------------------------------------------------------------------------------------

function fnv1aHex(bytes: Uint8Array | Uint8ClampedArray, mask?: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  if (mask) {
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] === 0) continue;
      const k = i * 4;
      h1 = Math.imul(h1 ^ mask[i], 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ bytes[k] ^ (bytes[k + 1] << 8) ^ (bytes[k + 2] << 16) ^ (bytes[k + 3] << 24), 0x01000193) >>> 0;
    }
  } else {
    for (let i = 0; i < bytes.length; i += 4) {
      if (bytes[i + 3] === 0) continue;
      h1 = Math.imul(h1 ^ (i >>> 2), 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ bytes[i] ^ (bytes[i + 1] << 8) ^ (bytes[i + 2] << 16) ^ (bytes[i + 3] << 24), 0x01000193) >>> 0;
    }
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function computeArtPsdMeta(
  project: Project,
  partRgbas?: Map<string, Uint8ClampedArray>,
): ArtPsdPartMeta[] {
  const ordered = [...project.parts].sort(
    (a, b) => (a.compositeOrder ?? 0) - (b.compositeOrder ?? 0),
  );
  return ordered.map((p) => {
    const rgba = partRgbas?.get(p.id) ?? partRgbaFromTexture(p, project.width, project.height);
    let visiblePx = 0;
    for (let i = 0; i < p.mask.length; i++) {
      if (p.mask[i] > 0) visiblePx++;
    }
    return {
      id: p.id,
      layerName: p.id,
      visibleHash: fnv1aHex(rgba, p.mask),
      effectiveHash: fnv1aHex(rgba),
      visiblePx,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// art.psd export (v4 internal & external editable PSD)
// ---------------------------------------------------------------------------------------------

function toPsdBlendMode(mode?: FlatBlendMode): BlendMode {
  if (mode === "multiply") return "multiply";
  if (mode === "additive") return "linear dodge";
  return "normal";
}

function fromPsdBlendMode(mode?: BlendMode): { flat: FlatBlendMode; supported: boolean } {
  if (!mode || mode === "normal") return { flat: "normal", supported: true };
  if (mode === "multiply") return { flat: "multiply", supported: true };
  if (mode === "linear dodge" || mode === "screen") return { flat: "additive", supported: true };
  return { flat: "normal", supported: false };
}

export function exportEditableArtPsd(
  project: Project,
  partRgbas?: Map<string, Uint8ClampedArray>,
): Uint8Array {
  const ordered = [...project.parts].sort(
    (a, b) => (a.compositeOrder ?? 0) - (b.compositeOrder ?? 0),
  );
  const children: Layer[] = [];
  const composite = new Uint8ClampedArray(project.width * project.height * 4);
  for (const p of ordered) {
    if (p.status === "missing") continue;
    const rgba = partRgbas?.get(p.id) ?? partRgbaFromTexture(p, project.width, project.height);
    for (let k = 0; k < rgba.length; k += 4) {
      if (rgba[k + 3] > 0) {
        blendStraightPixel(composite, k, rgba[k], rgba[k + 1], rgba[k + 2], rgba[k + 3]);
      }
    }
    children.push({
      name: p.id,
      left: 0,
      top: 0,
      right: project.width,
      bottom: project.height,
      blendMode: toPsdBlendMode(p.blendMode),
      hidden: false,
      imageData: {
        width: project.width,
        height: project.height,
        data: rgba,
      },
    });
  }
  return writePsdUint8Array(
    {
      width: project.width,
      height: project.height,
      imageData: {
        width: project.width,
        height: project.height,
        data: composite,
      },
      children,
    },
    { trimImageData: false, noBackground: true, generateThumbnail: false },
  );
}

// ---------------------------------------------------------------------------------------------
// External art.psd reimport analysis & application
// ---------------------------------------------------------------------------------------------

export type ReimportPartStatus =
  | "unchanged"
  | "hiddenOnlyChanged"
  | "visibleChanged"
  | "added"
  | "removed";

export interface ReimportPartReport {
  id: string;
  layerName: string;
  status: ReimportPartStatus;
  changedVisiblePx: number;
  changedVisibleRatio: number;
  blendMode: FlatBlendMode;
  warnings: string[];
}

export interface ArtPsdReimportReport {
  parts: ReimportPartReport[];
  warnings: string[];
  hasVisibleChanges: boolean;
  hasBlendWarnings: boolean;
  hasUnsupportedBlendModes: boolean;
}

interface LeafEntry {
  layer: Layer;
  opacity: number;
}

function collectLeafLayers(
  layers: Layer[] | undefined,
  parentHidden = false,
  parentOpacity = 1,
  out: LeafEntry[] = [],
): LeafEntry[] {
  if (!layers) return out;
  for (const layer of layers) {
    const effectiveHidden = parentHidden || Boolean(layer.hidden);
    if (effectiveHidden) continue;
    const effectiveOpacity =
      parentOpacity * (layer.opacity ?? 1) * (layer.fillOpacity ?? 1);
    if (layer.children && layer.children.length > 0) {
      collectLeafLayers(layer.children, effectiveHidden, effectiveOpacity, out);
    } else {
      out.push({ layer, opacity: effectiveOpacity });
    }
  }
  return out;
}

export function extractLayerCanvasRgba(
  layer: Layer,
  width: number,
  height: number,
  opacity = 1,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const img = layer.imageData;
  if (!img || !img.data || opacity <= 0) return out;
  const iw = img.width;
  const ih = img.height;
  if (!iw || !ih) return out;
  const left = Math.round(layer.left ?? 0);
  const top = Math.round(layer.top ?? 0);
  const src = img.data;
  const scaleA = opacity < 1 ? opacity : 1;

  if (scaleA >= 1 && left === 0 && top === 0 && iw === width && ih === height) {
    out.set(src);
    return out;
  }

  const sx0 = Math.max(0, -left);
  const sy0 = Math.max(0, -top);
  const sx1 = Math.min(iw, width - left);
  const sy1 = Math.min(ih, height - top);
  if (sx0 >= sx1 || sy0 >= sy1) return out;

  if (scaleA >= 1) {
    for (let sy = sy0; sy < sy1; sy++) {
      const srcStart = (sy * iw + sx0) * 4;
      const srcEnd = (sy * iw + sx1) * 4;
      const dstStart = ((top + sy) * width + (left + sx0)) * 4;
      out.set(src.subarray(srcStart, srcEnd), dstStart);
    }
    return out;
  }

  for (let sy = sy0; sy < sy1; sy++) {
    const dy = top + sy;
    const srcRow = sy * iw;
    const dstRow = dy * width + left;
    for (let sx = sx0; sx < sx1; sx++) {
      const si = (srcRow + sx) * 4;
      const di = (dstRow + sx) * 4;
      out[di] = src[si];
      out[di + 1] = src[si + 1];
      out[di + 2] = src[si + 2];
      out[di + 3] = Math.round(src[si + 3] * scaleA);
    }
  }
  return out;
}

function matchLayerPartId(layerName: string, existingIds: Set<string>): string {
  const trimmed = layerName.trim();
  if (existingIds.has(trimmed)) return trimmed;
  const prefix = trimmed.split(" · ")[0].trim();
  if (existingIds.has(prefix)) return prefix;
  return trimmed.replace(/[^\w-]/g, "_").slice(0, 80) || "layer";
}

function buildReimportInternal(project: Project, editedPsdBytes: Uint8Array) {
  const psd = readPsd(editedPsdBytes, {
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
  });
  if (psd.width !== project.width || psd.height !== project.height) {
    throw new Error(
      `PSD 캔버스 크기(${psd.width}x${psd.height})가 프로젝트(${project.width}x${project.height})와 일치하지 않습니다.`,
    );
  }

  const leaves = collectLeafLayers(psd.children);
  const existingById = new Map(project.parts.map((p) => [p.id, p]));
  const existingIds = new Set(existingById.keys());
  const w = project.width;
  const h = project.height;
  const nPx = w * h;

  const usedIds = new Set<string>();
  const duplicateWarnings: string[] = [];
  const parsedLayers = leaves.map(({ layer, opacity }, idx) => {
    const rawName = layer.name || `layer_${idx}`;
    const baseId = matchLayerPartId(rawName, existingIds);
    let id = baseId;
    if (usedIds.has(id)) {
      let n = 2;
      while (usedIds.has(`${baseId}_${n}`)) n++;
      id = `${baseId}_${n}`;
      duplicateWarnings.push(
        `중복 레이어 ID '${baseId}'가 감지되어 '${id}'로 고유화했습니다.`,
      );
    }
    usedIds.add(id);
    const rgba = extractLayerCanvasRgba(layer, w, h, opacity);
    const { flat: blendMode, supported } = fromPsdBlendMode(layer.blendMode);
    return {
      id,
      layerName: rawName,
      rgba,
      blendMode,
      rawBlendMode: layer.blendMode ?? "normal",
      blendSupported: supported,
    };
  });

  // Recompute alpha-weighted visible mask + fillMask via shared splitVisibleFill (AGENTS.md §2)
  const alphas = parsedLayers.map((l) => {
    const a = new Uint8Array(nPx);
    for (let k = 0; k < nPx; k++) a[k] = l.rgba[k * 4 + 3];
    return a;
  });
  const { masks, fills } = splitVisibleFill(alphas, nPx);

  const reports: ReimportPartReport[] = [];
  const warnings: string[] = [...duplicateWarnings];
  let hasVisibleChanges = false;
  let hasBlendWarnings = false;
  let hasUnsupportedBlendModes = false;
  const seenIds = new Set<string>();
  const newParts: Part[] = [];
  const rgbaMap = new Map<string, Uint8ClampedArray>();

  for (let i = 0; i < parsedLayers.length; i++) {
    const item = parsedLayers[i];
    seenIds.add(item.id);
    rgbaMap.set(item.id, item.rgba);
    const prev = existingById.get(item.id);
    const mask = masks[i];
    const fill = fills[i];
    let hasFill = false;
    for (let k = 0; k < nPx; k++) {
      if (fill[k] > 0) {
        hasFill = true;
        break;
      }
    }

    const partWarnings: string[] = [];
    if (!item.blendSupported) {
      hasBlendWarnings = true;
      hasUnsupportedBlendModes = true;
      const msg = `파츠 '${item.id}'의 블렌드 모드 '${item.rawBlendMode}'는 지원되지 않는 합성 모드입니다 (normal/multiply/additive만 지원).`;
      partWarnings.push(msg);
      warnings.push(msg);
    } else if (item.blendMode !== (prev?.blendMode ?? "normal")) {
      hasBlendWarnings = true;
      const msg = `파츠 '${item.id}'의 블렌드 모드가 '${item.rawBlendMode}'입니다. 비 normal 블렌드는 Cubism 내보내기 시 지원되지 않으므로 확인이 필요합니다.`;
      partWarnings.push(msg);
      warnings.push(msg);
    }

    if (!prev) {
      const msg = `새 파츠 '${item.id}'가 외부 PSD에서 추가되었습니다.`;
      partWarnings.push(msg);
      warnings.push(msg);
      hasVisibleChanges = true;
      reports.push({
        id: item.id,
        layerName: item.layerName,
        status: "added",
        changedVisiblePx: 0,
        changedVisibleRatio: 1,
        blendMode: item.blendMode,
        warnings: partWarnings,
      });
      const desc = describeDynamicPart(item.id);
      newParts.push({
        id: item.id,
        name: desc.name,
        group: desc.group,
        color: desc.color,
        role: inferPartRole(item.id),
        visible: true,
        status: "draft",
        mask,
        ...(hasFill ? { fillMask: fill } : {}),
        texture: pngDataUrl(item.rgba, w, h),
        provenance: "manual",
        fillKind: hasFill ? "manual" : "none",
        blendMode: item.blendMode,
        compositeOrder: i,
      });
      continue;
    }

    const prevRgba = partRgbaFromTexture(prev, w, h);
    let prevVisiblePx = 0;
    let changedVisiblePx = 0;
    let hiddenChanged = false;

    for (let k = 0; k < nPx; k++) {
      const pVis = prev.mask[k];
      const nVis = mask[k];
      if (pVis > 0) prevVisiblePx++;
      const ki = k * 4;
      const visDiff =
        pVis !== nVis ||
        (nVis > 0 &&
          (prevRgba[ki] !== item.rgba[ki] ||
            prevRgba[ki + 1] !== item.rgba[ki + 1] ||
            prevRgba[ki + 2] !== item.rgba[ki + 2]));
      if (visDiff) {
        changedVisiblePx++;
      } else if (
        prevRgba[ki + 3] !== item.rgba[ki + 3] ||
        (item.rgba[ki + 3] > 0 &&
          (prevRgba[ki] !== item.rgba[ki] ||
            prevRgba[ki + 1] !== item.rgba[ki + 1] ||
            prevRgba[ki + 2] !== item.rgba[ki + 2]))
      ) {
        hiddenChanged = true;
      }
    }

    const changedVisibleRatio = prevVisiblePx > 0 ? changedVisiblePx / prevVisiblePx : changedVisiblePx > 0 ? 1 : 0;
    let status: ReimportPartStatus = "unchanged";
    if (changedVisiblePx > 0) {
      status = "visibleChanged";
      hasVisibleChanges = true;
      const pct = (changedVisibleRatio * 100).toFixed(2);
      const msg = `파츠 '${item.id}'의 가시 영역이 ${changedVisiblePx}px (${pct}%) 변경되었습니다.`;
      partWarnings.push(msg);
      warnings.push(msg);
    } else if (hiddenChanged) {
      status = "hiddenOnlyChanged";
    }

    reports.push({
      id: item.id,
      layerName: item.layerName,
      status,
      changedVisiblePx,
      changedVisibleRatio,
      blendMode: item.blendMode,
      warnings: partWarnings,
    });

    const isModified = status !== "unchanged";
    newParts.push({
      ...prev,
      mask,
      ...(hasFill ? { fillMask: fill } : { fillMask: undefined }),
      texture: isModified ? pngDataUrl(item.rgba, w, h) : prev.texture,
      provenance: isModified ? "manual" : prev.provenance,
      fillKind: isModified ? (hasFill ? "manual" : "none") : prev.fillKind,
      blendMode: item.blendMode,
      compositeOrder: i,
    });
  }

  for (const prev of project.parts) {
    if (!seenIds.has(prev.id)) {
      let prevVisiblePx = 0;
      for (let k = 0; k < prev.mask.length; k++) {
        if (prev.mask[k] > 0) prevVisiblePx++;
      }
      if (prevVisiblePx > 0) hasVisibleChanges = true;
      const msg = `기존 파츠 '${prev.id}'가 외부 PSD에서 제거되었습니다.`;
      warnings.push(msg);
      reports.push({
        id: prev.id,
        layerName: prev.id,
        status: "removed",
        changedVisiblePx: prevVisiblePx,
        changedVisibleRatio: prevVisiblePx > 0 ? 1 : 0,
        blendMode: prev.blendMode ?? "normal",
        warnings: [msg],
      });
    }
  }

  return {
    report: {
      parts: reports,
      warnings,
      hasVisibleChanges,
      hasBlendWarnings,
      hasUnsupportedBlendModes,
    } satisfies ArtPsdReimportReport,
    newParts,
    rgbaMap,
  };
}

export function analyzeArtPsdReimport(
  project: Project,
  editedPsdBytes: Uint8Array,
): ArtPsdReimportReport {
  return buildReimportInternal(project, editedPsdBytes).report;
}

export function applyArtPsdReimport(
  project: Project,
  editedPsdBytes: Uint8Array,
  options?: { allowUnsupportedBlendFallback?: boolean },
): { project: Project; report: ArtPsdReimportReport } {
  const { report, newParts, rgbaMap } = buildReimportInternal(project, editedPsdBytes);
  if (report.hasUnsupportedBlendModes && !options?.allowUnsupportedBlendFallback) {
    throw new Error(
      `지원하지 않는 블렌드 모드가 포함되어 있어 가져오기를 중단했습니다: ${report.warnings.join(" ")}`,
    );
  }
  const updated: Project = {
    ...project,
    parts: newParts,
    revision: project.revision + 1,
    artPsdMeta: computeArtPsdMeta({ ...project, parts: newParts }, rgbaMap),
  };
  return { project: updated, report };
}
