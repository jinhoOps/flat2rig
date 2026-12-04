// B8: fuse a v3_ming_run.py output with its original into a PSD using the app's module (src/ming.ts).
//   node tools/evaluation/v3_ming_fuse.mjs --ming-dir artifacts/ming/out/himikan_s42 --out x.psd
//        [--image original.png] [--tags "front hair,eyelash,…,-"] [--json stats.json]
//        [--head-dir DIR [--head-box x0,y0,x1,y1] [--head-tags LIST]]  head-crop pass (box default:
//        mingHeadBox from the full pass's face layer, as the app does)
// Node ≥ 22.18 strips the TypeScript types of src/ming.ts itself.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { loadImage, createCanvas } from "@napi-rs/canvas";
import {
  alphaBox,
  fuseMingLayers,
  mergeHeadPass,
  mingDuplicateLayers,
  mingHeadBox,
  mingPsdBytes,
  parseMingPrompt,
} from "../../src/ming.ts";

const { values: a } = parseArgs({
  options: {
    "ming-dir": { type: "string" },
    image: { type: "string" },
    tags: { type: "string" },
    out: { type: "string" },
    json: { type: "string" },
    sigma: { type: "string" },
    "head-dir": { type: "string" },
    "head-box": { type: "string" },
    "head-tags": { type: "string" },
  },
});
if (!a["ming-dir"] || !a.out) {
  console.error(
    "usage: --ming-dir DIR --out OUT.psd [--image PNG] [--tags LIST] [--json STATS]",
  );
  process.exit(2);
}

async function rgba(path) {
  const img = await loadImage(readFileSync(path));
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  // Canvas image data is unpremultiplied RGBA.
  const d = ctx.getImageData(0, 0, img.width, img.height);
  return { width: img.width, height: img.height, data: d.data };
}

const dir = a["ming-dir"];
const run = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
let roles = parseMingPrompt(run.prompt);
let tags = roles.map((r) => r.tag);
if (a.tags) {
  const t = a.tags.split(",").map((s) => s.trim());
  if (t.length !== roles.length)
    throw new Error(
      `--tags has ${t.length} entries for ${roles.length} layers`,
    );
  tags = t.map((s) => (s === "-" ? null : s));
}
const original = await rgba(a.image ?? run.image);
const layers = [];
for (let k = 1; k <= roles.length; k++)
  layers.push(await rgba(join(dir, `layer_${String(k).padStart(2, "0")}.png`)));
let pass = { layers, tags };
let headBox = null;
if (a["head-dir"]) {
  const hdir = a["head-dir"];
  const hrun = JSON.parse(readFileSync(join(hdir, "run.json"), "utf8"));
  const hroles = parseMingPrompt(hrun.prompt);
  let htags = hroles.map((r) => r.tag);
  if (a["head-tags"]) htags = a["head-tags"].split(",").map((s) => (s.trim() === "-" ? null : s.trim()));
  const hlayers = [];
  for (let k = 1; k <= hroles.length; k++)
    hlayers.push(await rgba(join(hdir, `layer_${String(k).padStart(2, "0")}.png`)));
  if (a["head-box"]) {
    const [x0, y0, x1, y1] = a["head-box"].split(",").map(Number);
    headBox = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  } else {
    const fi = tags.indexOf("face");
    const fb = fi >= 0 ? alphaBox(layers[fi]) : null;
    if (!fb) throw new Error("no face layer for the head box");
    headBox = mingHeadBox(fb, { width: layers[0].width, height: layers[0].height }, original.width, original.height);
  }
  pass = mergeHeadPass(pass, { layers: hlayers, tags: htags }, headBox);
}
const t0 = performance.now();
const fused = fuseMingLayers({
  original,
  layers: pass.layers,
  tags: pass.tags,
  boxes: pass.boxes,
  ...(a.sigma ? { colourSigma: Number(a.sigma) } : {}),
});
const fuseMs = performance.now() - t0;
const bytes = mingPsdBytes(fused, {
  run: { seed: run.seed, workingSize: run.workingSize, dit: run.dit },
});
mkdirSync(dirname(a.out), { recursive: true });
writeFileSync(a.out, bytes);
const report = {
  mingDir: dir,
  size: [fused.width, fused.height],
  fuseMs: Math.round(fuseMs),
  headBox,
  stats: fused.stats,
  duplicates: mingDuplicateLayers(fused).map((d) => [fused.layers[d.a].name, fused.layers[d.b].name, +d.iou.toFixed(3), +d.contained.toFixed(3)]),
  layers: fused.layers.map((l) => ({
    name: l.name,
    source: l.sourceIndex + 1,
    box: [l.left, l.top, l.width, l.height],
    visiblePx: l.visiblePx,
    generatedPx: l.generatedPx,
  })),
};
if (a.json) writeFileSync(a.json, JSON.stringify(report, null, 1));
console.log(
  JSON.stringify({
    size: report.size,
    fuseMs: report.fuseMs,
    headBox,
    stats: report.stats,
    duplicates: report.duplicates,
  }),
);
