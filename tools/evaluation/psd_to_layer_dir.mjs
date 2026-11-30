#!/usr/bin/env node
/**
 * Converts a layered PSD into a `flat2rig-cli --from-layers` directory (`layers.json` + `<partId>.png`)
 * using the exact B1 + B5 TypeScript pipeline (`parsePsd` -> `suggestMapping` -> `buildLayerParts`).
 *
 * Usage:
 *   node tools/evaluation/psd_to_layer_dir.mjs --psd <path> --out <dir> [--max-edge 1024] [--apply-seethrough-order true|false] [--split-interleaved true|false] [--inspect]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { initializeCanvas } from "ag-psd";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

function parseArgs(argv) {
  const opts = {
    psd: null,
    out: null,
    maxEdge: 0,
    applySeeThroughOrder: true,
    splitInterleaved: true,
    inspect: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--psd") opts.psd = argv[++i];
    else if (a.startsWith("--psd=")) opts.psd = a.slice("--psd=".length);
    else if (a === "--out") opts.out = argv[++i];
    else if (a.startsWith("--out=")) opts.out = a.slice("--out=".length);
    else if (a === "--max-edge") opts.maxEdge = Number(argv[++i]);
    else if (a.startsWith("--max-edge=")) opts.maxEdge = Number(a.slice("--max-edge=".length));
    else if (a === "--apply-seethrough-order") {
      opts.applySeeThroughOrder = argv[++i] !== "false";
    } else if (a.startsWith("--apply-seethrough-order=")) {
      opts.applySeeThroughOrder = a.slice("--apply-seethrough-order=".length) !== "false";
    } else if (a === "--split-interleaved") {
      opts.splitInterleaved = argv[++i] !== "false";
    } else if (a.startsWith("--split-interleaved=")) {
      opts.splitInterleaved = a.slice("--split-interleaved=".length) !== "false";
    } else if (a === "--inspect") {
      opts.inspect = true;
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!opts.psd) {
    throw new Error(
      "Usage: node tools/evaluation/psd_to_layer_dir.mjs --psd <path> [--out <dir>] [--max-edge <n>] [--apply-seethrough-order true|false] [--split-interleaved true|false] [--inspect]",
    );
  }
  if (!opts.out && !opts.inspect) {
    throw new Error("Either --out <dir> or --inspect is required.");
  }
  return opts;
}

async function loadTsPipeline() {
  const cacheDir = path.join(REPO_ROOT, "node_modules", ".cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const tmpFile = path.join(cacheDir, `flat2rig-psd-pipeline-${process.pid}.mjs`);
  const entry = `
    export * from ${JSON.stringify(path.join(REPO_ROOT, "src", "psdLayers.ts"))};
    export * from ${JSON.stringify(path.join(REPO_ROOT, "src", "layerParts.ts"))};
  `;
  await build({
    stdin: {
      contents: entry,
      resolveDir: REPO_ROOT,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    outfile: tmpFile,
    logLevel: "silent",
  });
  try {
    return await import(pathToFileURL(tmpFile).href);
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
  }
}

function rgbaToPngBuffer(rgba, width, height) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toBuffer("image/png");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  initializeCanvas(
    (w, h) => createCanvas(w, h),
    (w, h) => new ImageData(w, h),
  );

  const pipeline = await loadTsPipeline();
  const {
    parsePsd,
    suggestMapping,
    missingDefaultParts,
    effectiveBlend,
    buildLayerParts,
    partCanvasRgba,
    workingSize,
  } = pipeline;

  const psdPath = path.resolve(opts.psd);
  const bytes = new Uint8Array(fs.readFileSync(psdPath));
  const psd = parsePsd(bytes, path.basename(psdPath));
  const suggestion = suggestMapping(psd);
  const byPath = new Map(psd.layers.map((l) => [l.path, l]));

  const blendWarnings = suggestion.warnings.filter((w) => w.kind === "blend");
  const variantWarnings = suggestion.warnings.filter((w) => w.kind === "variant");
  const excluded = [];
  const unmappedParts = [];
  for (const m of suggestion.mappings) {
    const node = byPath.get(m.path);
    if (!m.include) {
      excluded.push({
        path: m.path,
        name: node?.name ?? "",
        blendMode: node ? effectiveBlend(node) : "normal",
        hidden: Boolean(node?.effectiveHidden),
        guide: Boolean(node?.guide),
        variantExcluded: Boolean(m.note?.includes("대체 변형")),
        alphaSum: Math.round(node?.alphaSum ?? 0),
        note: m.note ?? "excluded",
      });
    } else if (!m.target) {
      unmappedParts.push({
        path: m.path,
        name: node?.name ?? "",
        blendMode: node ? effectiveBlend(node) : "normal",
        alphaSum: Math.round(node?.alphaSum ?? 0),
        centroidX: Number((node?.centroidX ?? 0).toFixed(1)),
        centroidY: Number((node?.centroidY ?? 0).toFixed(1)),
        note: m.note ?? "unmapped",
      });
    }
  }
  const missingDefaults = missingDefaultParts(suggestion.mappings);

  if (opts.inspect) {
    console.log(
      JSON.stringify(
        {
          sourcePsd: psdPath.replace(/\\/g, "/"),
          width: psd.width,
          height: psd.height,
          seeThrough: psd.seeThrough,
          totalLayers: psd.layers.length,
          midlineX: Number(suggestion.midlineX.toFixed(1)),
          midlineSource: suggestion.midlineSource,
          missingDefaultParts: missingDefaults,
          blendWarnings: blendWarnings.map((w) => ({ path: w.path, message: w.message })),
          variantWarnings: variantWarnings.map((w) => ({ path: w.path, message: w.message })),
          otherWarnings: suggestion.warnings
            .filter((w) => w.kind !== "blend" && w.kind !== "variant")
            .map((w) => ({ kind: w.kind, path: w.path, message: w.message })),
          seeThroughOrder: suggestion.seeThroughOrder ?? null,
          mapped: suggestion.mappings
            .filter((m) => m.include && m.target)
            .map((m) => {
              const n = byPath.get(m.path);
              return {
                path: m.path,
                target: m.target,
                source: m.source,
                blend: m.blend ?? "normal",
                lashSplit: Boolean(m.lashSplit),
                alphaSum: Math.round(n?.alphaSum ?? 0),
              };
            }),
          unmappedParts,
          excludedCount: excluded.length,
        },
        null,
        2,
      ),
    );
  }

  if (!opts.out) return;

  const size =
    opts.maxEdge > 0 ? workingSize(psd.width, psd.height, opts.maxEdge) : workingSize(psd.width, psd.height);
  const partOrder =
    opts.applySeeThroughOrder && suggestion.seeThroughOrder?.changed
      ? suggestion.seeThroughOrder.correctedOrder
      : undefined;

  const built = buildLayerParts(psd, suggestion.mappings, {
    width: size.width,
    height: size.height,
    midlineX: suggestion.midlineX,
    partOrder,
    splitInterleaved: opts.splitInterleaved,
  });

  const outDir = path.resolve(opts.out);
  fs.mkdirSync(outDir, { recursive: true });

  const partsMap = {};
  const order = [];
  for (const part of built.parts) {
    const file = `${part.id}.png`;
    const fullRgba = partCanvasRgba(part, built.width, built.height);
    fs.writeFileSync(path.join(outDir, file), rgbaToPngBuffer(fullRgba, built.width, built.height));
    partsMap[part.id] = file;
    order.push(part.id);
  }

  const manifest = {
    width: built.width,
    height: built.height,
    parts: partsMap,
    order,
    partMeta: built.parts.map((part) => ({
      id: part.id,
      ...(part.basePartId ? { basePartId: part.basePartId } : {}),
      ...(part.role ? { role: part.role } : {}),
      order: part.order,
      ...(part.blendMode ? { blendMode: part.blendMode } : {}),
      layers: part.layers,
    })),
    sourcePsd: psdPath.replace(/\\/g, "/"),
    seeThrough: psd.seeThrough,
    applySeeThroughOrderFix: Boolean(opts.applySeeThroughOrder && suggestion.seeThroughOrder?.changed),
    splitInterleaved: opts.splitInterleaved,
    splitBands: built.splitBands ?? [],
    midlineX: suggestion.midlineX,
    midlineSource: suggestion.midlineSource,
    blendWarnings: blendWarnings.map((w) => ({ path: w.path, message: w.message })),
    variantWarnings: variantWarnings.map((w) => ({ path: w.path, message: w.message })),
    buildWarnings: built.warnings ?? [],
    excluded,
    unmappedParts,
    missingDefaultParts: missingDefaults,
    interleaved: built.interleaved,
    maskSum: built.maskSum,
  };
  fs.writeFileSync(path.join(outDir, "layers.json"), JSON.stringify(manifest, null, 2) + "\n", "utf-8");

  if (!opts.inspect) {
    console.log(
      JSON.stringify(
        {
          out: outDir.replace(/\\/g, "/"),
          width: built.width,
          height: built.height,
          parts: order.length,
          order,
          seeThrough: psd.seeThrough,
          applySeeThroughOrderFix: manifest.applySeeThroughOrderFix,
          splitInterleaved: manifest.splitInterleaved,
          splitBands: manifest.splitBands,
          blendWarnings: blendWarnings.length,
          variantWarnings: variantWarnings.length,
          unmappedParts: unmappedParts.length,
          missingDefaultParts: missingDefaults,
        },
        null,
        2,
      ),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
