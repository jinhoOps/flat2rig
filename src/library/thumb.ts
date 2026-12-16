import { loadImage } from "../images";

/** A small PNG of the project's picture for the library list; empty when it cannot be drawn. */
export async function thumbnail(source: string, size = 256): Promise<Uint8Array> {
  try {
    const image = await loadImage(source);
    const scale = Math.min(1, size / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array();
  } catch {
    return new Uint8Array();
  }
}
