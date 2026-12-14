/** Input picture → working canvas with a cut-out figure, the face and the head split into visible layers. */
import { resizeRaster } from "../engine-pack/textures";
import { fuseMingLayers, parseMingPrompt, type MingFusedLayer } from "../ming";
import { mingWorkingSize } from "../mingFlow";
import { cutOut } from "./cutout";
import { cropsFor, faceFrom, figureCrown, type Crops, type Face } from "./face";
import { MING_CHARACTER_PROMPT } from "./prompts";
import { alphaMask, crop, enlarge, maskBounds, onColor, place, type Raster, type Rect } from "./raster";
import type { AutoDeps } from "./types";

/** The working canvas's long side: what the pack's textures are written at. */
export const CANVAS_LONG_SIDE = 3072;
const MAX_ENLARGE = 3.2;
const MARGIN = 0.04;

export interface Prepared {
  /** The cut-out figure on the working canvas. */
  figure: Raster;
  face: Face;
  bounds: Rect;
  crops: Crops;
  /** Working canvas pixels per input pixel. */
  scale: number;
  /** Visible pieces of the head by tag (`face`, `irides`, `eyewear`…), on the whole canvas. */
  split: Map<string, Raster>;
}

export async function prepareFigure(deps: AutoDeps, input: Raster): Promise<Omit<Prepared, "split">> {
  const cut = cutOut(input);
  const box = maskBounds(alphaMask(cut, 8));
  if (!box) throw new Error("그림에서 인물을 찾지 못했습니다.");
  const margin = Math.round(box.h * MARGIN);
  const framed = crop(cut, { x: box.x - margin, y: box.y - margin, w: box.w + 2 * margin, h: box.h + 2 * margin });
  const scale = Math.min(MAX_ENLARGE, CANVAS_LONG_SIDE / Math.max(framed.width, framed.height));
  const width = Math.round(framed.width * scale),
    height = Math.round(framed.height * scale);
  const figure = scale > 1 ? enlarge(framed, width, height) : resizeRaster(framed, width, height);

  const detection = await deps.detect(onColor(framed, [255, 255, 255]));
  const face = faceFrom(detection, scale);
  const bounds = maskBounds(alphaMask(figure, 8))!;
  const crops = cropsFor(bounds, face, figureCrown(figure, face));
  return { figure, face, bounds, crops, scale };
}

/** Splits the head crop with the layer model and puts the original's pixels back into its layers. */
export async function splitHead(deps: AutoDeps, figure: Raster, head: Rect): Promise<Map<string, Raster>> {
  const original = crop(figure, head);
  const layers = await deps.split(onColor(original, [255, 255, 255]), MING_CHARACTER_PROMPT, mingWorkingSize(head.w, head.h));
  const tags = parseMingPrompt(MING_CHARACTER_PROMPT).map((r) => r.tag);
  if (layers.length !== tags.length) throw new Error(`레이어 분해 결과가 ${layers.length}장입니다(${tags.length}장이어야 함).`);
  const fused = fuseMingLayers({ original, layers, tags });
  const out = new Map<string, Raster>();
  const figureAlpha = alphaMask(figure, 8);
  for (const layer of fused.layers as MingFusedLayer[]) {
    const tag = layer.name;
    if (!layer.width || !layer.height) continue;
    const full = place(
      { data: layer.rgba, width: layer.width, height: layer.height },
      { scale: 1, dx: head.x + layer.left, dy: head.y + layer.top },
      figure.width,
      figure.height,
    );
    for (let i = 0; i < figureAlpha.data.length; i++) if (!figureAlpha.data[i]) full.data[i * 4 + 3] = 0;
    out.set(tag, full);
  }
  return out;
}
