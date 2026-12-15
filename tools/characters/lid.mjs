// Play a timed list of parameter requests in a running LangCore stage and keep every frame the page draws (30 fps film).
//   node tools/characters/lid.mjs --engine <dir> --char f2r-sutteang-v6 --seq seq.json --out <dir> [--size 1200x1500] [--gl d3d11]
//   seq.json: [{ "t": seconds, "params": {...} }, ...]; frame k of the film is the last frame drawn by k/30 s -> <out>/f30/NNNN.jpg
import fs from "node:fs";
import path from "node:path";
import { startEngine } from "./engine-server.mjs";
import { chromium } from "playwright-core";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, a) => (v.startsWith("--") ? [...acc, [v.slice(2), a[i + 1]]] : acc), []),
);
const url = args.url ?? "http://127.0.0.1:17451";
const server = args.engine ? await startEngine(args.engine, url) : null;
const out = args.out;
fs.mkdirSync(out, { recursive: true });
const [width, height] = (args.size ?? "1200x1500").split("x").map(Number);

export const NEUTRAL = {
  ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0,
  ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamMouthOpenY: 0,
};
export const POSES = {
  rest: {},
  "x-30": { ParamAngleX: -30 },
  "x+30": { ParamAngleX: 30 },
  "y-30": { ParamAngleY: -30 },
  "y+30": { ParamAngleY: 30 },
  "z-30": { ParamAngleZ: -30 },
  "z+30": { ParamAngleZ: 30 },
  "combo-A": { ParamAngleX: 25, ParamAngleZ: 18, ParamBodyAngleX: 8, ParamBodyAngleZ: 8 },
  "combo-B": { ParamAngleX: -25, ParamAngleY: 15, ParamAngleZ: -18, ParamBodyAngleX: -8, ParamBodyAngleZ: -8 },
  "eyes-closed": { ParamEyeLOpen: 0, ParamEyeROpen: 0 },
  "wink-L": { ParamEyeLOpen: 0 },
  "eyes-half": { ParamEyeLOpen: 0.5, ParamEyeROpen: 0.5 },
  "mouth-half": { ParamMouthOpenY: 0.5 },
  "mouth-full": { ParamMouthOpenY: 1 },
  "closed+open": { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamMouthOpenY: 1 },
};

const poses = args.poses ? JSON.parse(fs.readFileSync(args.poses, "utf8")) : POSES;

const post = async (body) => {
  const r = await fetch(`${url}/api/agent/state`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`state ${r.status} ${await r.text()}`);
};

// Draw on the GPU: software rendering reaches about 7 frames a second, and the engine eases parameter changes frame by
// frame, so a recording made that way shows every blink and expression change many times slower than the app does.
const gl = args.gl ?? (process.platform === "win32" ? "d3d11" : "swiftshader");
const glArgs = gl === "swiftshader" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : [`--use-angle=${gl}`, "--enable-gpu", "--ignore-gpu-blocklist"];
const browser = await chromium.launch({ channel: "msedge", headless: true, args: glArgs });
const ctx = await browser.newContext({
  viewport: { width, height },
  deviceScaleFactor: Number(args.scale ?? 1),
  ...(args.record ? { recordVideo: { dir: out, size: { width, height } } } : {}),
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("requestfailed", (r) => errors.push(`failed ${r.url()}`));
const loaded = new Set();
page.on("requestfinished", (r) => loaded.add(new URL(r.url()).pathname));
await page.goto(`${url}/?obs=1&mode=${args.mode ?? "manual"}`, { waitUntil: "load", timeout: 120000 });
// Let the default character finish first; switching while it still loads can leave the default on screen.
await page.waitForTimeout(8000);
await post(args.bare ? { characterId: args.char } : { characterId: args.char, params: NEUTRAL });
for (let i = 0; i < 120 && !loaded.has(`/characters/${args.char}/rig.json`); i++) await page.waitForTimeout(500);
if (!loaded.has(`/characters/${args.char}/rig.json`)) throw new Error(`${args.char} did not load\n${errors.join("\n")}\n${[...loaded].filter((p) => p.includes("characters")).slice(0, 8)}`);
await page.waitForTimeout(5000);


const seq = JSON.parse(fs.readFileSync(args.seq, "utf8"));
const cast = [];
const session = await ctx.newCDPSession(page);
fs.mkdirSync(path.join(out, "cast"), { recursive: true });
session.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
  const file = `cast/${String(cast.length).padStart(5, "0")}.jpg`;
  fs.writeFileSync(path.join(out, file), Buffer.from(data, "base64"));
  cast.push({ file, t: metadata.timestamp });
  session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
});
await session.send("Page.startScreencast", { format: "jpeg", quality: 95, everyNthFrame: 1 });
const sent = [];
const start = Date.now();
const end = seq[seq.length - 1].t;
for (const step of seq) {
  while ((Date.now() - start) / 1000 < step.t) await new Promise((r) => setTimeout(r, 2));
  await post(step.expression ? { expression: step.expression, params: step.params } : { params: step.params });
  sent.push({ t: (Date.now() - start) / 1000, want: step.t });
}
await page.waitForTimeout(300);
await session.send("Page.stopScreencast");
fs.mkdirSync(path.join(out, "f30"), { recursive: true });
const t0 = cast[0].t;
for (let k = 0, i = 0; k < Math.round(end * 30); k++) {
  while (i + 1 < cast.length && cast[i + 1].t - t0 <= k / 30) i++;
  fs.copyFileSync(path.join(out, cast[i].file), path.join(out, "f30", `${String(k).padStart(4, "0")}.jpg`));
}
console.log("cast", cast.length, "frames", (cast.at(-1).t - t0).toFixed(2), "s; requests late by max", Math.max(...sent.map((s) => s.t - s.want)).toFixed(3));
fs.writeFileSync(path.join(out, "sent.json"), JSON.stringify({ sent, cast: cast.map((c) => c.t - t0) }));
await post({ params: NEUTRAL });
await ctx.close();
await browser.close();
server?.stop();
if (errors.length) console.log("errors:\n" + [...new Set(errors)].slice(0, 20).join("\n"));
