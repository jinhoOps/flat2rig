// Capture posed screenshots of packs in a running LangCore stage (black-box: URL + HTTP API only).
//   node tools/characters/shots.mjs [--engine <engine dir>] [--url http://127.0.0.1:17451] --char f2r-sutteang --out <dir> [--poses poses.json] [--size 1200x1500] [--scale 2 (device scale of the stills)] [--settle ms before each still] [--record 1] [--motion seconds | --timeline keys.json]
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

const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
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
await page.goto(`${url}/?obs=1&mode=manual`, { waitUntil: "load", timeout: 120000 });
// Let the default character finish first; switching while it still loads can leave the default on screen.
await page.waitForTimeout(8000);
await post({ characterId: args.char, params: NEUTRAL });
for (let i = 0; i < 120 && !loaded.has(`/characters/${args.char}/rig.json`); i++) await page.waitForTimeout(500);
if (!loaded.has(`/characters/${args.char}/rig.json`)) throw new Error(`${args.char} did not load\n${errors.join("\n")}\n${[...loaded].filter((p) => p.includes("characters")).slice(0, 8)}`);
await page.waitForTimeout(5000);

// --motion <seconds>: sweep the head, body, eyes and mouth at 30 Hz instead of taking stills (use with --record).
if (args.motion) {
  const total = Number(args.motion);
  const start = Date.now();
  let t = 0;
  while (t < total) {
    const wave = (period, phase = 0) => Math.sin(((t + phase) / period) * 2 * Math.PI);
    const blink = t % 3.2 < 0.16 ? 0 : 1;
    await post({ params: { ...NEUTRAL, ParamAngleX: 24 * wave(6), ParamAngleY: 14 * wave(4.3, 1), ParamAngleZ: 24 * wave(8, 2),
      ParamBodyAngleX: 6 * wave(7), ParamBodyAngleZ: 5 * wave(8, 2), ParamEyeLOpen: blink, ParamEyeROpen: blink,
      ParamMouthOpenY: t % 8 > 4 ? Math.abs(wave(0.7)) * 0.8 : 0 } });
    await page.waitForTimeout(33);
    t = (Date.now() - start) / 1000;
  }
}
// --timeline <file>: play scripted keys [{t, params, expression, talk}] at 30 Hz (use with --record). Values ease from one key
// to the next, the expression holds from its key on, and "talk": true moves the mouth until the next key.
const keys = args.timeline ? JSON.parse(fs.readFileSync(args.timeline, "utf8")) : null;
if (keys) {
  const start = Date.now();
  const end = keys[keys.length - 1].t;
  for (let t = 0; t < end; t = (Date.now() - start) / 1000) {
    const i = keys.findLastIndex((k) => k.t <= t);
    const from = keys[i], to = keys[i + 1] ?? from;
    const f = (t - from.t) / (to.t - from.t || 1);
    const a = { ...NEUTRAL, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ...from.params };
    const b = { ...NEUTRAL, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ...to.params };
    const params = Object.fromEntries(Object.keys(a).map((n) => [n, a[n] + (b[n] - a[n]) * f]));
    if (from.talk) params.ParamMouthOpenY = 0.8 * Math.abs(Math.sin((t / 0.7) * 2 * Math.PI));
    await post({ expression: from.expression ?? "neutral", params });
    await page.waitForTimeout(33);
  }
}
for (const [name, params] of Object.entries(args.motion || keys ? {} : poses)) {
  const { expression, ...values } = params;
  await post({ expression: expression ?? "neutral", params: { ...NEUTRAL, ...values } });
  await page.waitForTimeout(Number(args.settle ?? 1600));
  // The engine blinks on its own: open eyes carry more detail, so the largest of a few stills is the one without a blink.
  let best = null;
  for (let i = 0; i < 3; i++) {
    const shot = await page.screenshot({ omitBackground: true });
    if (!best || shot.length > best.length) best = shot;
    await page.waitForTimeout(350);
  }
  fs.writeFileSync(path.join(out, `${name}.png`), best);
}
await post({ params: NEUTRAL });

await ctx.close();
await browser.close();
server?.stop();
if (errors.length) console.log("errors:\n" + [...new Set(errors)].slice(0, 20).join("\n"));
console.log("done", Object.keys(poses).length, "poses ->", out);
