#!/usr/bin/env node
// A sheet folder (skills/live2d-character) → an engine pack, a PSD and the list of what was missing.
//   node scripts/sheet-import.mjs <sheet folder> <out dir> [--models <onnx dir>] [--id <pack id>]
// The face is found on the front picture by `face-cli` (cargo build --release --bin face-cli).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createCanvas, ImageData, loadImage } from "@napi-rs/canvas";
import { initializeCanvas } from "ag-psd";
import { createServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? fallback : argv.splice(i, 2)[1];
};
const models = resolve(option("models", join(root, "models")));
const packId = option("id");
const [folderArg, outArg] = argv;
if (!outArg) throw new Error("Usage: node scripts/sheet-import.mjs <sheet folder> <out dir> [--models <dir>] [--id <id>]");
const folder = resolve(folderArg),
  out = resolve(outArg);
const cli = join(root, "src-tauri/target/release/face-cli.exe");
if (!existsSync(cli)) throw new Error(`${cli} is missing: cargo build --release --bin face-cli`);

globalThis.document = { createElement: () => createCanvas(1, 1) };
globalThis.ImageData = ImageData;
initializeCanvas((w, h) => createCanvas(w, h), (w, h) => new ImageData(w, h));

const vite = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
try {
  const load = (p) => vite.ssrLoadModule(p);
  const { parseSpec } = await load("/src/sheets/spec.ts");
  const { importSheets, figureOf } = await load("/src/sheets/folder.ts");
  const { faceFrom, figureCrown } = await load("/src/sheets/face.ts");
  const { buildProject, psdBytes } = await load("/src/sheets/project.ts");
  const { onColor } = await load("/src/sheets/raster.ts");
  const { selfCheck } = await load("/src/sheets/selfcheck.ts");
  const { capTurn } = await load("/src/sheets/pack.ts");
  const { buildEnginePack } = await load("/src/engine-pack/index.ts");
  const { encodePngRgba } = await load("/src/layerProject.ts");

  const save = (path, bytes) => {
    const target = join(out, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  };
  const png = (r) => encodePngRgba(r.data, r.width, r.height);
  const spec = parseSpec(readFileSync(join(folder, "sheets.json"), "utf8"));
  const pictures = {};
  for (const [name, sheet] of Object.entries(spec.sheets)) {
    const picture = await loadImage(readFileSync(join(folder, sheet.file)));
    const context = createCanvas(picture.width, picture.height).getContext("2d");
    context.drawImage(picture, 0, 0);
    pictures[name] = { data: context.getImageData(0, 0, picture.width, picture.height).data, width: picture.width, height: picture.height };
  }
  const figure = figureOf(spec, pictures);
  save("steps/figure-on-white.png", png(onColor(figure, [255, 255, 255])));
  const detection = JSON.parse(execFileSync(cli, [join(out, "steps/figure-on-white.png"), models], { windowsHide: true, encoding: "utf8" }).trim().split("\n").pop());
  const found = faceFrom(detection);
  const face = { ...found, crown: { x: found.mid.x, y: figureCrown(figure, found) } };

  const started = Date.now();
  const result = importSheets(spec, pictures, face);
  const { width, height } = figure;
  for (const [i, layer] of result.layers.entries()) save(`layers/${String(i).padStart(2, "0")}-${layer.id}.png`, png(layer.image));
  const project = buildProject(spec.name, face, result.layers, width, height);
  if (result.turn < 0.5) project.engineExport = { ...project.engineExport, headTurn: "soft" };
  save(`${packId ?? "character"}.psd`, psdBytes(result.layers, width, height));
  const pack = await buildEnginePack(project, { packId, maxCanvas: Math.max(width, height) });
  for (const file of capTurn(pack.files, result.turn)) save(join("pack", file.path), file.bytes);
  const findings = selfCheck(result.layers, face, result.notes);
  save("report.json", JSON.stringify({ packId: pack.packId, canvas: [width, height], face, turn: result.turn, layers: result.layers.map((l) => l.id), findings, packIssues: pack.issues }, null, 1));
  for (const f of findings) console.log(`${f.level}: ${f.text}`);
  for (const i of pack.issues) console.log(`pack ${i.severity}: ${i.message}`);
  console.log(`pack ${pack.packId} · ${Math.round((Date.now() - started) / 1000)} s`);
} finally {
  await vite.close();
}
