// Drives the app's automatic character pipeline (src/autochar) until the screens exist.
//
//   node scripts/autochar.mjs <picture> <out dir> [--comfy http://127.0.0.1:8188] [--models <onnx dir>]
//                             [--id <pack id>] [--name <name>] [--stop split] [--engine <engine copy>]
//
// Every model call is cached in <out dir>/cache by its request, so a rerun only repeats what changed.
// The calls go through `autochar-cli`, which is the app's own Rust code
// (cargo build --release --bin autochar-cli).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const comfy = option("comfy", "http://127.0.0.1:8188");
const models = resolve(option("models", join(root, "models")));
const packId = option("id");
const packName = option("name");
const stop = option("stop");
const engine = option("engine");
const [pictureArg, outArg] = argv;
if (!pictureArg || !outArg) throw new Error("Usage: node scripts/autochar.mjs <picture> <out dir> [options]");
const picture = resolve(pictureArg);
const out = resolve(outArg);
const cacheDir = join(out, "cache");
mkdirSync(cacheDir, { recursive: true });
const cli = join(root, "src-tauri/target/release/autochar-cli.exe");
if (!existsSync(cli)) throw new Error(`${cli} is missing: cargo build --release --bin autochar-cli`);

globalThis.document = { createElement: () => createCanvas(1, 1) };
globalThis.ImageData = ImageData;
initializeCanvas((w, h) => createCanvas(w, h), (w, h) => new ImageData(w, h));

const times = [];
const log = (message) => {
  const line = `${new Date().toTimeString().slice(0, 8)} ${message}`;
  console.log(line);
  appendFileSync(join(out, "run.log"), `${line}\n`);
};
const run = (args) =>
  new Promise((done, fail) => {
    const child = spawn(cli, args, { windowsHide: true });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", fail);
    child.on("close", (code) =>
      code === 0 ? done(JSON.parse(stdout.trim().split("\n").pop())) : fail(new Error(stderr.trim().split("\n").pop())),
    );
  });

const vite = await createServer({
  root,
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
try {
  const load = (p) => vite.ssrLoadModule(p);
  const { encodePngRgba } = await load("/src/layerProject.ts");
  const { decodePngRgba } = await load("/src/projectReimport.ts");
  const pipeline = await load("/src/autochar/pipeline.ts");

  const png = (r) => encodePngRgba(r.data, r.width, r.height);
  const readPng = (path) => decodePngRgba(new Uint8Array(readFileSync(path)));
  const keyOf = (...parts) => {
    const h = createHash("sha256");
    for (const p of parts) h.update(p);
    return h.digest("hex").slice(0, 16);
  };
  /** Runs `make` once per key and remembers how long it took. */
  const cached = async (kind, key, make) => {
    const meta = join(cacheDir, `${kind}-${key}.json`);
    if (existsSync(meta)) {
      const saved = JSON.parse(readFileSync(meta, "utf8"));
      times.push({ ...saved.time, cached: true });
      return saved.result;
    }
    const started = Date.now();
    const result = await make();
    const time = { step: kind, seconds: Math.round((Date.now() - started) / 100) / 10 };
    times.push(time);
    writeFileSync(meta, JSON.stringify({ result, time }, null, 1));
    return result;
  };
  let status;
  const serverModels = async (kind) => {
    status ??= {};
    status[kind] ??= await run([`${kind}-check`, comfy]);
    if (!status[kind].ready) throw new Error(status[kind].message);
    return status[kind];
  };

  const deps = {
    log,
    detect: async (image) => {
      const bytes = png(image);
      const key = keyOf(bytes);
      return cached("face", key, async () => {
        const path = join(cacheDir, `face-${key}.png`);
        writeFileSync(path, bytes);
        return run(["face", path, models]);
      });
    },
    split: async (image, prompt, size) => {
      const bytes = png(image);
      const key = keyOf(bytes, prompt, JSON.stringify(size));
      const dir = join(cacheDir, `ming-${key}`);
      await cached("ming", key, async () => {
        const m = await serverModels("ming");
        const request = {
          serverUrl: comfy, imagePngBase64: Buffer.from(bytes).toString("base64"), prompt, ...size,
          layers: prompt.split("\n").filter((l) => /^Layer \d+:/.test(l)).length,
          seed: 42, steps: 12, cfg: 2.0, dit: m.dit, textEncoder: m.textEncoder, vae: m.vae,
        };
        const path = join(cacheDir, `ming-${key}.request.json`);
        writeFileSync(path, JSON.stringify(request));
        const result = await run(["ming", path, dir]);
        rmSync(path);
        return result;
      });
      return readdirSync(dir).filter((f) => f.endsWith(".png")).sort().slice(1).map((f) => readPng(join(dir, f)));
    },
    draw: async ({ images, prompt, width, height, seed }) => {
      const bytes = images.map(png);
      const key = keyOf(...bytes, prompt, `${width}x${height}:${seed}`);
      const file = join(cacheDir, `draw-${key}.png`);
      await cached("draw", key, async () => {
        const m = await serverModels("qwen");
        const request = {
          serverUrl: comfy, imagesPngBase64: bytes.map((b) => Buffer.from(b).toString("base64")),
          prompt, width, height, seed, models: m.models,
        };
        const path = join(cacheDir, `draw-${key}.request.json`);
        writeFileSync(path, JSON.stringify(request));
        writeFileSync(join(cacheDir, `draw-${key}.in.png`), bytes[0]);
        const result = await run(["qwen", path, file]);
        rmSync(path);
        return result;
      });
      return readPng(file);
    },
  };

  // A rerun replaces these; old names would otherwise stay beside the new ones.
  for (const dir of ["layers", "steps", "pack"]) rmSync(join(out, dir), { recursive: true, force: true });
  const source = await loadImage(readFileSync(picture));
  const canvas = createCanvas(source.width, source.height);
  const context = canvas.getContext("2d");
  context.drawImage(source, 0, 0);
  const input = { data: context.getImageData(0, 0, source.width, source.height).data, width: source.width, height: source.height };

  const save = (path, bytes) => {
    const target = resolve(out, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  };
  const writePng = (path, r) => save(path, png(r));
  const started = Date.now();
  const name = packName ?? packId ?? "auto";
  if (stop === "split") {
    const found = await pipeline.prepareOnly(deps, input);
    writePng("steps/figure.png", found.figure);
    for (const [tag, layer] of found.split) writePng("steps/split-" + tag.replace(/ /g, "-") + ".png", layer);
  } else {
    const character = await pipeline.buildCharacter(deps, input, name, {
      figure: (r) => writePng("steps/figure.png", r),
      split: (tag, r) => writePng("steps/split-" + tag.replace(/ /g, "-") + ".png", r),
      drawing: (n, r) => writePng("steps/draw-" + n + ".png", r),
    });
    for (const [i, layer] of character.assembly.layers.entries())
      writePng("layers/" + String(i).padStart(2, "0") + "-" + layer.id + ".png", layer.image);
    save(name + ".psd", character.psd);
    const { buildEnginePack } = await load("/src/engine-pack/index.ts");
    const packStarted = Date.now();
    const pack = await buildEnginePack(character.project, { packId: packId ?? undefined, maxCanvas: Math.max(character.project.width, character.project.height) });
    times.push({ step: "pack", seconds: (Date.now() - packStarted) / 1000 });
    const { capTurn } = await load("/src/autochar/pack.ts");
    pack.files = capTurn(pack.files, character.turn);
    for (const file of pack.files) {
      save(join("pack", file.path), file.bytes);
      if (engine) save(resolve(engine, file.path), file.bytes);
    }
    const sum = {};
    for (const t of times) sum[t.step] = Math.round(((sum[t.step] ?? 0) + t.seconds) * 10) / 10;
    save("report.json", JSON.stringify({
      picture, packId: pack.packId, canvas: [character.project.width, character.project.height],
      face: character.prepared.face, crops: character.prepared.crops,
      choices: Object.fromEntries(Object.entries(character.drawings.choices).map(([n, c]) => [n, { seed: c.chosen.seed, faults: c.faults, tried: c.tried }])),
      layers: character.assembly.layers.map((l) => l.id),
      findings: character.findings, restDifference: character.rest, packIssues: pack.issues, seconds: sum, calls: times,
    }, null, 1));
    for (const f of character.findings) log(f.level + ": " + f.text + (f.value === undefined ? "" : " (" + f.value + ")"));
    for (const i of pack.issues) log("pack " + i.severity + ": " + i.message);
    log("pack " + pack.packId + ": " + pack.files.length + " files");
  }
  log("done in " + Math.round((Date.now() - started) / 1000) + " s");
} finally {
  await vite.close();
}
