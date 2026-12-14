/** Assembled layers → an app project (for the pack exporter) and a layered PSD with the same ids. */
import { writePsdUint8Array, type Layer as PsdLayer } from "ag-psd";
import { encodePngRgba, pngDataUrl } from "../layerProject";
import { createDefaultProjectRigState, type Part, type Project } from "../types";
import { alphaBounds, cropRaster } from "../engine-pack/textures";
import type { Layer } from "./layers";
import type { Face } from "./face";
import { alphaMask, maskBounds, createRaster, drawOver, type Raster } from "./raster";

export function restComposite(layers: readonly Layer[], width: number, height: number): Raster {
  const out = createRaster(width, height);
  for (const layer of layers) if (!layer.state) drawOver(out, layer.image);
  return out;
}

export function buildProject(name: string, face: Face, layers: readonly Layer[], width: number, height: number): Project {
  const composite = restComposite(layers, width, height);
  const source = pngDataUrl(composite.data, width, height);
  const parts: Part[] = [];
  const stateLayers: NonNullable<Project["stateLayers"]> = [];
  for (const layer of layers) {
    const texture = `data:image/png;base64,${toBase64(encodePngRgba(layer.image.data, width, height))}`;
    if (layer.state) {
      // The exporter puts a state layer right after the part named here.
      stateLayers.push({ id: layer.id, after: parts.length ? parts[parts.length - 1].id : null, texture, ...(layer.smile ? { smile: true } : {}) });
      continue;
    }
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i++) mask[i] = layer.image.data[i * 4 + 3];
    parts.push({
      id: layer.id,
      name: layer.id,
      group: "auto",
      color: "#888888",
      visible: true,
      status: "draft",
      mask,
      texture,
      provenance: "layer",
      fillKind: "external",
      confidence: 1,
      compositeOrder: parts.length,
    });
  }
  const { eyeL, eyeR, chin, crown } = face;
  // The engine opens the mouth about this point, so it is where the drawn mouth lies: the detector's can be well off.
  const closed = layers.find((l) => l.id === "mouth_closed" && !l.state);
  const lips = closed && maskBounds(alphaMask(closed.image, 40));
  const mouth = lips ? { x: lips.x + lips.w / 2, y: lips.y + lips.h / 2 } : face.mouth;
  return {
    schemaVersion: 3,
    name,
    width,
    height,
    originalWidth: width,
    originalHeight: height,
    source,
    original: source,
    workToOriginalTransform: { matrix2: [1, 0, 0, 1], translation: [0, 0] },
    landmarks: { eyeL, eyeR, mouth, chin, crown },
    landmarkProvenance: { eyeL: "model", eyeR: "model", mouth: "model", chin: "model", crown: "estimated" },
    parts,
    revision: 0,
    provider: "layers",
    analysisStatus: "idle",
    detailMode: "detail",
    ...createDefaultProjectRigState("ld"),
    createdAt: new Date().toISOString(),
    stateLayers,
  };
}

function toBase64(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
}

/** One PSD layer per part, bottom → top; closed eyes and the open mouth are hidden layers. */
export function psdBytes(layers: readonly Layer[], width: number, height: number): Uint8Array {
  const children: PsdLayer[] = [];
  for (const layer of layers) {
    const box = alphaBounds(layer.image);
    if (!box) continue;
    const piece = cropRaster(layer.image, box);
    children.push({
      // A smile drawing keeps the name the app knows it by when the PSD is opened again.
      name: layer.smile ? `눈웃음 ${/^eye([LR])/.exec(layer.id)![1]}` : layer.id,
      left: box.x,
      top: box.y,
      right: box.x + box.w,
      bottom: box.y + box.h,
      hidden: !!layer.state,
      blendMode: "normal",
      imageData: { width: box.w, height: box.h, data: piece.data } as ImageData,
    });
  }
  const composite = restComposite(layers, width, height);
  return writePsdUint8Array(
    { width, height, imageData: { width, height, data: composite.data } as ImageData, children },
    { noBackground: true, generateThumbnail: false },
  );
}
