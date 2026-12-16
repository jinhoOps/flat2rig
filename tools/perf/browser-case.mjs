// Runs the engine alone (no flat2rig) in Edge and measures it: cases D, E and F.
//   node browser-case.mjs <label> <engineDir> dev|prod <scenario> [--dist <dir>] [--camera <y4m>]
// scenario: stage   the page flat2rig frames, at flat2rig's canvas size
//           studio  LangCore's own studio page, as a user opens it
//           studio-track   studio with the webcam on
//           obs-track      one OBS page that tracks by itself
//           broadcast      studio tracking in a minimized window + the OBS page mirroring it
// --cap <fps> limits every page's requestAnimationFrame, as a browser source set to that rate would.
// The camera is always the fake one (--use-fake-device-for-media-stream); nothing is screenshotted.
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const [label, engine, serve, scenario] = process.argv.slice(2);
const opt = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
// The character to load: a pack id in the engine folder.
const id = process.env.PERF_CHARACTER || "sori";
const port = 17499;
const base = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const vite = ["node_modules/vite/bin/vite.js", ...(serve === "prod" ? ["preview", "--outDir", opt("--dist")] : []),
  "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"];
const server = spawn(process.execPath, vite, { cwd: engine, stdio: "ignore" });
for (let i = 0; i < 100 && !(await fetch(base).then((r) => r.ok, () => false)); i++) await sleep(200);

const minimized = scenario === "broadcast";
const args = [...(minimized ? [] : ["--disable-features=CalculateNativeWinOcclusion"]), "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--window-position=40,40", "--window-size=1500,1050"];
if (opt("--camera")) args.push(`--use-file-for-fake-video-capture=${opt("--camera")}`);
const browserServer = await chromium.launchServer({
  channel: "msedge", headless: false, args,
  // A minimized window must be throttled as it would be for a real user.
  ignoreDefaultArgs: minimized ? ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] : [],
});
const browser = await chromium.connect(browserServer.wsEndpoint());
const context = await browser.newContext({ viewport: null, permissions: ["camera"] });

function capFrames(gap) {
  const raf = window.requestAnimationFrame.bind(window);
  let last = 0;
  window.requestAnimationFrame = (callback) => raf(function frame(now) {
    if (now !== last && now - last < gap - 4) return void raf(frame);
    last = now;
    callback(now);
  });
}
async function open(query, size, own = context) {
  const page = await own.newPage();
  const cdp = await own.newCDPSession(page);
  if (opt("--cap")) await page.addInitScript(capFrames, 1000 / Number(opt("--cap")));
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  if (size) await page.setViewportSize(size);
  await page.goto(`${base}/?char=${id}${query}`);
  return { page, cdp, windowId };
}
const stageSize = { width: 1407, height: 1024 }; // the device pixels of flat2rig's live frame (1126x819 at 125 %)
const obsStage = "&obs=1&mode=manual&zoom=1&panX=0&panY=0";
const pages = {};
if (scenario === "stage") pages.stage = await open(obsStage, stageSize);
else if (scenario === "obs-track") pages.obs = await open("&obs=1&mode=webcam&source=webcam", stageSize);
else {
  pages.studio = await open("", { width: 1440, height: 880 });
  if (scenario !== "studio") {
    await sleep(4000);
    const panel = pages.studio.page.locator("[data-camera-panel]").first();
    await panel.click({ force: true, timeout: 10000 }).catch((e) => console.error("camera button:", e.message.split("\n")[0]));
    await sleep(8000);
    // Only the status text of the panel: whether a face is found decides how much work tracking does.
    console.error("camera panel:", await pages.studio.page.evaluate(() => document.querySelector("[data-camera-panel]")?.closest("section,aside,div[data-tour]")?.innerText.replace(/\s+/g, " ").slice(0, 300)));
  }
  if (scenario === "broadcast") pages.obs = await open("&obs=1", stageSize, await browser.newContext({ viewport: null }));
}
await sleep(10000);

const probe = (page) => page.evaluate(() => new Promise((resolve) => {
  let n = 0;
  const t0 = performance.now();
  const done = () => resolve({
    fps: +(n / ((performance.now() - t0) / 1000)).toFixed(1), hidden: document.hidden, dpr: devicePixelRatio,
    canvas: [...document.querySelectorAll("canvas")].filter((c) => c.width > 300).map((c) => `${c.width}x${c.height}`).join(" "),
    video: [...document.querySelectorAll("video")].map((v) => ({ live: !!v.srcObject, opacity: getComputedStyle(v).opacity, w: v.clientWidth })),
  });
  const tick = () => { n++; if (performance.now() - t0 < 3000) requestAnimationFrame(tick); else done(); };
  requestAnimationFrame(tick);
  setTimeout(done, 5000); // a hidden page gets no frames
}));
if (minimized) {
  const s = pages.studio;
  await s.cdp.send("Browser.setWindowBounds", { windowId: s.windowId, bounds: { windowState: "minimized" } }).catch((e) => console.error(e.message));
  // Playwright keeps a minimized page "visible"; a user's browser reports it hidden, which is what starts
  // LangCore's background ticker.
  await s.page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
// A minimized page gets no animation frames, so count what the studio actually sends to OBS.
const mirrorRate = () => new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/obs-mirror?role=obs`);
  let n = 0;
  ws.onmessage = (m) => { if (String(m.data).includes('"params"')) n++; };
  ws.onopen = () => setTimeout(() => { n = 0; setTimeout(() => { ws.close(); resolve(n / 3); }, 3000); }, 1000);
  ws.onerror = () => resolve(null);
});
const info = {};
for (const [name, p] of Object.entries(pages)) info[name] = await probe(p.page);
if (minimized) info.mirrorPerSecond = await mirrorRate();
console.error(JSON.stringify(info));

const out = path.resolve(here, "../../artifacts/perf-out", `${label}.json`);
const pid = browserServer.process().pid;
execFileSync("powershell", ["-NoProfile", "-File", path.join(here, "measure.ps1"), "-Case", label,
  "-Roots", `edge=${pid},srv=${server.pid}`, "-Warmup", "3", "-Out", out, ...(minimized ? [] : ["-TopmostPid", String(pid)])], { stdio: ["ignore", "ignore", "inherit"] });
const res = JSON.parse(fs.readFileSync(out, "utf8").replace(/^﻿/, ""));
res.pages = info;
res.after = {};
for (const [name, p] of Object.entries(pages)) res.after[name] = await probe(p.page);
if (minimized) res.mirrorPerSecond = await mirrorRate();
fs.writeFileSync(out, JSON.stringify(res, null, 1));
console.log(JSON.stringify(res));
await browser.close();
await browserServer.close();
server.kill();
process.exit(0);
