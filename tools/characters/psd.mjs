// PSD <-> per-layer PNGs for the pack builder.
//   node tools/characters/psd.mjs extract <in.psd> <outDir>       -> <outDir>/<name>.png (full canvas) + layers.json
//   node tools/characters/psd.mjs write <manifest.json> <out.psd> -> manifest {width,height,layers:[{name,png}]} bottom first
import fs from "node:fs";
import path from "node:path";
import { initializeCanvas, readPsd, writePsdUint8Array } from "ag-psd";
import { createCanvas, loadImage, ImageData } from "@napi-rs/canvas";

initializeCanvas(createCanvas, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const [mode, input, output] = process.argv.slice(2);

if (mode === "extract") {
  const psd = readPsd(fs.readFileSync(input), { useImageData: true, skipThumbnail: true, skipCompositeImageData: true });
  fs.mkdirSync(output, { recursive: true });
  const names = [];
  const walk = (list) => {
    for (const l of list) {
      if (l.children) walk(l.children);
      else if (l.imageData?.width) {
        const layer = createCanvas(l.imageData.width, l.imageData.height);
        layer.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(l.imageData.data), l.imageData.width, l.imageData.height), 0, 0);
        const full = createCanvas(psd.width, psd.height);
        full.getContext("2d").drawImage(layer, l.left ?? 0, l.top ?? 0);
        let name = l.name.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "layer";
        while (names.includes(name)) name += "_2";
        names.push(name);
        fs.writeFileSync(path.join(output, `${name}.png`), full.toBuffer("image/png"));
      }
    }
  };
  walk(psd.children ?? []);
  fs.writeFileSync(path.join(output, "layers.json"), JSON.stringify({ width: psd.width, height: psd.height, order: names }));
  console.log(names.join(", "));
} else if (mode === "write") {
  const m = JSON.parse(fs.readFileSync(input, "utf8"));
  const children = [];
  for (const l of m.layers) {
    const img = await loadImage(fs.readFileSync(path.resolve(path.dirname(input), l.png)));
    const c = createCanvas(img.width, img.height);
    c.getContext("2d").drawImage(img, 0, 0);
    const data = c.getContext("2d").getImageData(0, 0, img.width, img.height);
    children.push({ name: l.name, left: 0, top: 0, imageData: { width: img.width, height: img.height, data: data.data }, hidden: !!l.hidden });
  }
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, writePsdUint8Array({ width: m.width, height: m.height, children }, { trimImageData: true, noBackground: true }));
  console.log(`wrote ${output} (${children.length} layers)`);
} else {
  console.error("usage: extract <psd> <dir> | write <manifest.json> <psd>");
  process.exit(2);
}
