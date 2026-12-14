/** What the automatic pipeline needs from outside: the face detector and the two local image models. */
import type { FaceDetection } from "./face";
import type { Raster } from "./raster";

export interface DrawRequest {
  /** Pictures shown to the model, the one to edit first. */
  images: Raster[];
  prompt: string;
  width: number;
  height: number;
  seed: number;
}

export interface AutoDeps {
  /** Face box and 28 points of an opaque picture. Rejects when there is no face. */
  detect: (picture: Raster) => Promise<FaceDetection>;
  /** Ming-Image layer split of an opaque picture: the model's layers, front to back (no composite). */
  split: (picture: Raster, prompt: string, size: { width: number; height: number }) => Promise<Raster[]>;
  /** One Qwen-Image-Edit picture. */
  draw: (request: DrawRequest) => Promise<Raster>;
  log?: (message: string) => void;
}
