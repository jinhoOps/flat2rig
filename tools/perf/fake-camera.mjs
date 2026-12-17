// Writes a still picture, swaying a little with --sway, as a looping fake camera (y4m) for --use-file-for-fake-video-capture,
// so tracking can be measured without any real camera: node fake-camera.mjs picture.png out.y4m [--sway]
import { createCanvas, loadImage } from "@napi-rs/canvas";
import fs from "node:fs";
const [src, out, sway] = process.argv.slice(2);
// Sway: a two second loop, so that tracked points keep changing as a moving head's would.
const w = 640, h = 480, frames = sway ? 60 : 1;
const canvas = createCanvas(w, h), ctx = canvas.getContext("2d");
const img = await loadImage(fs.readFileSync(src));
const chunks = [];
for (let n = 0; n < frames; n++) {
const turn = (2 * Math.PI * n) / frames;
const dx = sway ? 16 * Math.sin(turn) : 0, dy = sway ? 6 * Math.sin(2 * turn) : 0;
ctx.fillStyle = "#d8d8d8";
ctx.fillRect(0, 0, w, h);
const s = (h * 0.95) / img.height;
ctx.drawImage(img, (w - img.width * s) / 2 + dx, (h - img.height * s) / 2 + dy, img.width * s, img.height * s);
const rgba = ctx.getImageData(0, 0, w, h).data;
const y = Buffer.alloc(w * h), u = Buffer.alloc((w * h) / 4, 128), v = Buffer.alloc((w * h) / 4, 128);
for (let j = 0; j < h; j++)
  for (let i = 0; i < w; i++) {
    const p = (j * w + i) * 4, [r, g, b] = [rgba[p], rgba[p + 1], rgba[p + 2]];
    y[j * w + i] = 16 + 0.257 * r + 0.504 * g + 0.098 * b;
    if (!(i & 1) && !(j & 1)) {
      const q = (j / 2) * (w / 2) + i / 2;
      u[q] = 128 - 0.148 * r - 0.291 * g + 0.439 * b;
      v[q] = 128 + 0.439 * r - 0.368 * g - 0.071 * b;
    }
  }
chunks.push(Buffer.from("FRAME\n"), y, u, v);
}
fs.writeFileSync(out, Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${h} F30:1 Ip A1:1 C420jpeg\n`), ...chunks, ...(sway ? [] : Array(29).fill(chunks).flat())]));
