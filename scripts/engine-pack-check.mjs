// Export layered PSDs as engine packs, load them in a real LangCore Live2D Studio checkout and
// screenshot each pose next to the flattened original. The engine is used as a black box; only our
// own pack folders are written there, and they are removed afterwards.
//
//   node scripts/engine-pack-check.mjs ENGINE_DIR [OUT_DIR] [PSD ...]
//
// Landmarks are estimated from the mapped parts (the app would use face analysis).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { initializeCanvas } from "ag-psd";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const [engineArg, outArg, ...psdArgs] = process.argv.slice(2);
if (!engineArg) throw new Error("Usage: node scripts/engine-pack-check.mjs ENGINE_DIR [OUT_DIR] [PSD ...]");
const engine = resolve(engineArg);
const outDir = resolve(outArg || join(root, "artifacts/engine-pack"));
const psds = (psdArgs.length ? psdArgs : [join(root, "ref/Himikan Live2D 입문강좌용 모델.psd")]).map((p) => resolve(p));
const port = 17441;
const base = `http://127.0.0.1:${port}`;

globalThis.document = {
  createElement: (tag) => {
    if (tag !== "canvas") throw new Error(`Unexpected element ${tag}`);
    return createCanvas(1, 1);
  },
};
globalThis.ImageData = ImageData;
initializeCanvas(
  (w, h) => createCanvas(w, h),
  (w, h) => new ImageData(w, h),
);

function box(parts, width, test) {
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (const p of parts.filter((p) => test(p.id))) {
    for (let i = 0; i < p.mask.length; i++) {
      if (p.mask[i] < 64 && !(p.fillMask?.[i] >= 64)) continue;
      const x = i % width, y = Math.floor(i / width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  return x1 < 0 ? undefined : { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

function estimateLandmarks({ parts, width, landmarks }) {
  const eye = (s) =>
    box(parts, width, (id) => id === `eye${s}_white`) ?? box(parts, width, (id) => id.startsWith(`eye${s}`));
  const l = eye("L"), r = eye("R");
  const face = box(parts, width, (id) => id === "face");
  const mouth = box(parts, width, (id) => /^mouth_(upper|lower|all)$/.test(id)) ?? box(parts, width, (id) => id.startsWith("mouth"));
  const hair = box(parts, width, (id) => id.startsWith("hair") || id === "face");
  if (!l || !r || !face) return landmarks;
  const mx = (l.cx + r.cx) / 2;
  return {
    eyeL: { x: l.cx, y: l.cy },
    eyeR: { x: r.cx, y: r.cy },
    mouth: mouth ? { x: mouth.cx, y: mouth.cy } : { x: mx, y: face.y1 - (face.y1 - l.cy) * 0.35 },
    chin: { x: mx, y: face.y1 },
    crown: { x: mx, y: hair.y0 },
  };
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const vite = await createServer({
  root,
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const written = [];
let server, browser;
try {
  const { openPsdSession, buildPsdParts, projectFromLayerBuild } = await vite.ssrLoadModule("/src/layerProject.ts");
  const { synthesizeShapeAssetsForProject } = await vite.ssrLoadModule("/src/rig/shapes.ts");
  const { buildEnginePack } = await vite.ssrLoadModule("/src/engine-pack/index.ts");
  mkdirSync(outDir, { recursive: true });
  const packs = [];
  for (const [n, path] of psds.entries()) {
    const session = await openPsdSession(new Uint8Array(readFileSync(path)), path.split(/[\\/]/).pop());
    const build = buildPsdParts(session);
    let project = projectFromLayerBuild(session, build);
    project.landmarks = estimateLandmarks(project);
    project.landmarkProvenance = { eyeL: "manual", eyeR: "manual", mouth: "manual", chin: "manual", crown: "manual" };
    project = synthesizeShapeAssetsForProject(project, build.composite, true);
    const started = Date.now();
    const pack = await buildEnginePack(project, { packId: `f2r-check-${n + 1}` });
    const report = {
      psd: path,
      packId: pack.packId,
      canvas: [project.width, project.height],
      ms: Date.now() - started,
      parts: project.parts.map((p) => p.id),
      files: pack.files.map((f) => [f.path, f.bytes.length]),
      issues: pack.issues,
    };
    writeFileSync(join(outDir, `${n + 1}-report.json`), JSON.stringify(report, null, 2));
    writeFileSync(join(outDir, `${n + 1}-original.png`), Buffer.from(project.source.split(",")[1], "base64"));
    // ENGINE_PACK_DUMP=1 keeps a copy of the pack next to the screenshots for inspection.
    if (process.env.ENGINE_PACK_DUMP) {
      mkdirSync(join(outDir, `pack-${n + 1}`), { recursive: true });
      for (const file of pack.files) writeFileSync(join(outDir, `pack-${n + 1}`, file.path.split("/").pop()), file.bytes);
    }
    console.log(`#${n + 1} ${path}\n  parts: ${report.parts.join(" ")}\n  layers: ${pack.files
      .filter((f) => f.path.includes("/parts/"))
      .map((f) => f.path.split("/").pop().replace(".png", ""))
      .join(" ")}\n  issues: ${pack.issues.map((i) => `${i.severity}:${i.code}`).join(" ")}`);
    if (!pack.files.length) continue;
    for (const dir of [`src/characters/${pack.packId}`, `public/characters/${pack.packId}`]) {
      if (existsSync(join(engine, dir))) throw new Error(`${dir} already exists in the engine folder`);
      written.push(join(engine, dir));
    }
    for (const file of pack.files) {
      const target = join(engine, file.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.bytes);
    }
    packs.push({ n: n + 1, id: pack.packId });
  }

  server = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { cwd: engine, stdio: "ignore", windowsHide: true },
  );
  const api = async (path, body) => {
    const res = await fetch(`${base}/api/agent/${path}`, body
      ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      : undefined);
    return res.json();
  };
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {}
    if (i > 150) throw new Error("Engine did not start");
    await delay(200);
  }
  browser = await chromium.launch({
    channel: "msedge",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  // The first load waits for the dev server to pre-bundle dependencies.
  await page.goto(`${base}/?obs=1&mode=manual`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await delay(4000);
  const rest = {
    ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamMouthOpenY: 0,
  };
  const poses = {
    rest: {},
    left: { ParamAngleX: -30 },
    right: { ParamAngleX: 30 },
    tilt: { ParamAngleZ: 20, ParamAngleY: -20 },
    closed: { ParamEyeLOpen: 0, ParamEyeROpen: 0 },
    wink: { ParamEyeLOpen: 0 },
    mouth: { ParamMouthOpenY: 1 },
  };
  for (const pack of packs) {
    await api("state", { characterId: pack.id });
    await delay(5000);
    const status = await api("status");
    console.log(`#${pack.n} active character: ${status.clients?.map((c) => c.characterId).join(",")}`);
    for (const [name, params] of Object.entries(poses)) {
      await api("state", { params: { ...rest, ...params } });
      await delay(2500);
      await page.screenshot({ path: join(outDir, `${pack.n}-${name}.png`) });
      if (name === "mouth") console.log(`#${pack.n} status at end: ${(await api("status")).clients?.map((c) => c.characterId).join(",")}`);
    }
  }
  if (errors.length) console.log(`page errors:\n  ${[...new Set(errors)].slice(0, 20).join("\n  ")}`);
} finally {
  await browser?.close();
  server?.kill();
  await vite.close();
  for (const dir of written) rmSync(dir, { recursive: true, force: true });
}
