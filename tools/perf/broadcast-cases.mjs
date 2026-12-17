// The broadcast case on a desktop build of flat2rig (own identifier and engine port, fake camera only):
//   node broadcast-cases.mjs <flat2rig.exe> <suffix> <case,case,...>
// cases: A  home screen, engine off
//        B  broadcast screen, engine on, no tracking, OBS stand-in
//        C  B + face tracking (fake camera)
//        D  C + arm tracking
//        E  C with the app window minimized
//        H  C with the app window covered by another window
//        F  C with the pet window up and the main window minimized
//        after C: P preview capped at 30 fps, O preview switched off, Q camera window capped at 30 fps,
//        R camera at 15 fps
// The app's own window is read through WebView2's debugging port (own port, own profile folder); the
// OBS stand-in is a separate Edge started here that loads the address `OBS에 추가` gives, at 720x1080.
// No camera picture is read or saved: only counters of animation frames and process load.
//   env: PERF_FAKE_Y4M (looped still, see fake-camera.mjs), PERF_ENGINE_PORT (default 17631),
//        PERF_OBS_FPS (default 30, OBS's browser-source default; 0 = uncapped), PERF_SECONDS (default 60),
//        PERF_LIMIT_CAMERA=1 (turn the 30 fps camera setting on), PERF_SHOTS (folder for two screenshots
//        of the app's window: the note about saving CPU, and the camera setting)
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const [exe, suffix, caseList = "B,C,D,E"] = process.argv.slice(2);
const seconds = Number(process.env.PERF_SECONDS || 60);
const enginePort = process.env.PERF_ENGINE_PORT || "17631";
const obsFps = Number(process.env.PERF_OBS_FPS ?? 30);
const outDir = path.resolve(here, "../../artifacts/perf-out");
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (file, ...args) => execFileSync("powershell", ["-NoProfile", "-File", path.join(here, file), ...args], { encoding: "utf8" });

// The test identifier keeps this build's data apart; a fresh main-window profile each run. (No
// WEBVIEW2_USER_DATA_FOLDER: it would put the camera window into the main window's profile, which fails.)
const appData = path.join(process.env.LOCALAPPDATA, "studio.flat2rig.perfload");
fs.rmSync(path.join(appData, "EBWebView"), { recursive: true, force: true });
const app = spawn(path.resolve(exe), [], {
  stdio: "ignore",
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0 --remote-allow-origins=*",
    FLAT2RIG_ENGINE_PORT: enginePort,
    FLAT2RIG_FAKE_CAMERA: process.env.PERF_FAKE_Y4M || "1",
  },
});

/** Counts animation frames the page actually draws, per frame (iframe), into window.__f2rFrames. */
function countFrames() {
  if (window.__f2rCounting) return;
  window.__f2rCounting = true;
  window.__f2rFrames = 0;
  const raf = window.requestAnimationFrame.bind(window);
  let drawn = 0;
  // Several loops share a frame: count frames, not callbacks.
  window.requestAnimationFrame = (cb) => raf((t) => { if (t !== drawn) { drawn = t; window.__f2rFrames++; } cb(t); });
}

/** Connects to the browser of one WebView2 profile: port 0 makes each write its own port there. */
async function connect(folder) {
  const file = path.join(appData, folder, "DevToolsActivePort");
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (!fs.existsSync(file)) continue;
    const found = await chromium.connectOverCDP(`http://127.0.0.1:${fs.readFileSync(file, "utf8").split("\n")[0]}`).catch(() => undefined);
    if (found) return found;
  }
  throw new Error(`no debugging connection to ${folder}`);
}
let tracker;
class Done extends Error {}
/** The camera window's page. Only text and numbers are ever read from it, never pictures. */
const trackerPage = () => tracker?.contexts()[0].pages().find((p) => /127\.0\.0\.1/.test(p.url()));
const trackerState = () =>
  trackerPage()?.evaluate(() => {
    const v = document.querySelector("video");
    return { title: document.title.slice(0, 300), video: v ? [v.videoWidth, v.videoHeight, v.readyState] : null, button: !!document.querySelector("button[data-camera-panel]") };
  }) ?? "no camera window";
try {
  const browser = await connect("EBWebView");
  const context = browser.contexts()[0];
  const main = context.pages().find((p) => /tauri|localhost/.test(p.url())) ?? context.pages()[0];
  await main.waitForLoadState("domcontentloaded");
  await sleep(3000);

  const measure = (c) => {
    const out = path.join(outDir, `bc-${c}-${suffix}.json`);
    execFileSync("powershell", ["-NoProfile", "-File", path.join(here, "measure.ps1"), "-Case", `${c}-${suffix}`,
      "-Roots", `f2r=${app.pid}`, "-Seconds", String(seconds), "-Warmup", "8", "-Out", out], { stdio: ["ignore", "ignore", "inherit"] });
    console.log("done", c);
  };
  if (caseList.split(",").includes("A")) measure("A");
  if (caseList === "A") throw new Done();

  // To the broadcast screen.
  await main.getByRole("button", { name: /방송하기/ }).first().click().catch(() => {});
  await sleep(1500);
  await main.locator('[data-action="cast-engine-start"]').click();
  await main.locator('[data-action="cast-engine-stop"]').waitFor({ timeout: 120000 });
  await sleep(4000);
  // The app's window never holds a camera picture; checked all the same before it is photographed.
  const windowShot = async (name) => {
    if (!process.env.PERF_SHOTS) return;
    for (const f of main.frames()) {
      const videos = await f.evaluate(() => [...document.querySelectorAll("video")].map((v) => ({ frame: location.pathname + location.search, stream: !!v.srcObject, src: v.currentSrc, w: v.videoWidth, h: v.getBoundingClientRect().width })));
      if (videos.length) console.log(name, "video elements:", JSON.stringify(videos));
      if (videos.some((v) => v.stream || v.w)) throw new Error("a video with a picture in the app window");
    }
    fs.mkdirSync(process.env.PERF_SHOTS, { recursive: true });
    await main.screenshot({ path: path.join(process.env.PERF_SHOTS, `${name}.png`) });
  };
  const hintClose = main.locator('[data-action="cast-hint-close"]');
  if (await hintClose.count()) {
    await windowShot("a-hint");
    await hintClose.click();
  }
  if (process.env.PERF_LIMIT_CAMERA === "1") await main.locator('[data-setting="limit-camera"]').check();
  const url = await main.getByLabel("OBS 주소").inputValue();
  console.log("obs url", url.replace(/\?.*/, "?…"));

  // OBS stand-in: its own Edge, not the owner's.
  const obsServer = await chromium.launchServer({ channel: "msedge", headless: true, args: ["--window-size=720,1080"] });
  const obsBrowser = await chromium.connect(obsServer.wsEndpoint());
  const obsPage = await (await obsBrowser.newContext({ viewport: { width: 720, height: 1080 } })).newPage();
  if (obsFps > 0) {
    await obsPage.addInitScript((gap) => {
      const raf = window.requestAnimationFrame.bind(window);
      let last = 0;
      window.requestAnimationFrame = (cb) => raf(function frame(now) {
        if (now !== last && now - last < gap - 4) return void raf(frame);
        last = now;
        cb(now);
      });
    }, 1000 / obsFps);
  }
  await obsPage.addInitScript(countFrames);
  // Socket messages of each page, by type: only the type and size are kept, never the payload.
  let sent = {};
  const watch = async (page, who) => {
    const cdp = await (page.context ? page.context() : page.page().context()).newCDPSession(page);
    const note = (way) => ({ response }) => {
      let type = "?";
      try { type = JSON.parse(response.payloadData).type ?? "?"; } catch { /* binary */ }
      const entry = (sent[`${who} ${way} ${type}`] ??= { n: 0, bytes: 0 });
      entry.n++;
      entry.bytes += response.payloadData.length;
    };
    cdp.on("Network.webSocketFrameSent", note("sent"));
    cdp.on("Network.webSocketFrameReceived", note("got"));
    await cdp.send("Network.enable");
  };
  await watch(obsPage, "obs");
  await obsPage.goto(url);
  // The app's own preview is another OBS page, in a frame of the main window.
  const preview = main.frames().find((f) => /127\.0\.0\.1/.test(f.url()));
  if (preview) await watch(preview, "preview").catch((e) => console.log("no preview watch:", e.message.split("\n")[0]));
  const obsPid = obsServer.process().pid;
  console.log("obs renderer:", await obsPage.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    return gl?.getParameter(gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  }));
  await sleep(5000);

  const frameCount = async (page) => {
    let total = 0;
    const parts = {};
    for (const [i, f] of page.frames().entries()) {
      try { parts[`${i}:${new URL(f.url()).host || "main"}`] = await f.evaluate(() => window.__f2rFrames ?? null); } catch { /* gone */ }
    }
    return parts;
  };
  const diff = (a, b, s) => Object.fromEntries(Object.keys(b).map((k) => [k, a[k] == null || b[k] == null ? null : Math.round(((b[k] - a[k]) / s) * 10) / 10]));
  const setupCounting = async () => {
    for (const f of main.frames()) await f.evaluate(countFrames).catch(() => {});
  };

  // Choices left to the owner, tried on the running pages without a rebuild (cases P, O, Q, R).
  const capFrames = (fps) => {
    window.__f2rRaf ??= window.requestAnimationFrame;
    const raf = window.__f2rRaf.bind(window), gap = 1000 / fps;
    let next = 0, frame = -1, run = false;
    window.requestAnimationFrame = fps ? (cb) => raf(function tick(now) {
      if (now !== frame) { frame = now; run = now >= next - 2; if (run) next = Math.max(next + gap, now); }
      if (run) cb(now); else raf(tick);
    }) : raf;
  };
  const previewFrame = () => main.frames().find((f) => /127\.0\.0\.1/.test(f.url()));
  const cameraRate = (frameRate) => trackerPage().evaluate((r) => document.querySelector("video").srcObject.getVideoTracks()[0].applyConstraints({ width: { ideal: 640 }, height: { ideal: 480 }, frameRate: r }), frameRate);
  for (const c of caseList.split(",").filter((x) => x !== "A")) {
    let cover;
    const shown = main.getByLabel("캐릭터 보기", { exact: true });
    if (c === "P") await previewFrame().evaluate(capFrames, 30);
    if (c === "O") await shown.click();
    if (c === "Q") await trackerPage().evaluate(capFrames, 30);
    if (c === "R") await cameraRate(15);
    if ("POQR".includes(c)) await sleep(5000);
    if (c === "C" || c === "D") {
      const camera = main.locator('[data-action="cast-camera"]');
      const arms = main.locator('[data-setting="arms"]');
      const isOn = async () => !(await camera.textContent()).includes("켜기");
      // A change of the arms setting opens a new camera window: camera off first, so it is opened once.
      if ((await arms.isChecked()) !== (c === "D")) {
        if (await isOn()) await camera.click();
        await arms.click();
        await tracker?.close().catch(() => {});
        tracker = undefined;
        await sleep(2000);
      }
      if (!(await isOn())) await camera.click();
      await main.locator('[data-camera="on"]').waitFor({ timeout: 60000 }).catch(async (e) => {
        console.log("camera status:", await main.locator("[data-camera]").first().textContent().catch(() => "?"), "|", await main.locator(".cast-warn,[role=alert]").allTextContents());
        throw e;
      });
      if (!tracker) {
        tracker = await connect(path.join("tracker-webview", "EBWebView"));
        await watch(trackerPage(), "camera");
      }
      await sleep(10000);
      const limit = main.locator('[data-setting="limit-camera"]');
      if (await limit.count()) {
        await limit.scrollIntoViewIfNeeded();
        await windowShot("b-camera-setting");
      }
    }
    if (c === "E") {
      ps("minimize.ps1", "-Id", String(app.pid));
      await sleep(5000);
    }
    if (c === "H") {
      cover = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "cover.ps1"), "-Id", String(app.pid)], { stdio: "ignore" });
      await sleep(8000);
    }
    if (c === "F") {
      await main.evaluate(() => window.__TAURI_INTERNALS__.invoke("open_pet_window", { width: null, height: null }));
      await sleep(10000);
      ps("minimize.ps1", "-Id", String(app.pid));
      await sleep(5000);
    }
    await setupCounting();
    await trackerPage()?.evaluate(countFrames).catch(() => {});
    sent = {};
    const before = {
      main: await frameCount(main),
      obs: await frameCount(obsPage),
      tracker: trackerPage() ? await frameCount(trackerPage()) : {},
    };
    // Utilization in percent says little without the card's clock: log both, where there is nvidia-smi.
    const card = [];
    const smi = spawn("nvidia-smi", ["--query-gpu=utilization.gpu,clocks.sm,power.draw", "--format=csv,noheader,nounits", "-l", "2"]);
    smi.on("error", () => {});
    smi.stdout.on("data", (d) => card.push(...String(d).trim().split("\n").map((l) => l.split(",").map(Number))));
    // The preview before it is put away and after it is back: the character only, never the camera.
    const shot = (name) => main.locator(".cast-view").screenshot({ path: path.join(outDir, `preview-${name}-${suffix}.png`) }).catch(() => {});
    if (c === "C") await shot("before-rest");
    const t0 = Date.now();
    const out = path.join(outDir, `bc-${c}-${suffix}.json`);
    execFileSync("powershell", ["-NoProfile", "-File", path.join(here, "measure.ps1"), "-Case", `${c}-${suffix}`,
      "-Roots", `f2r=${app.pid},obs=${obsPid}`, "-Seconds", String(seconds), "-Warmup", "0", "-Out", out], { stdio: ["ignore", "ignore", "inherit"] });
    const s = (Date.now() - t0) / 1000;
    const after = {
      main: await frameCount(main),
      obs: await frameCount(obsPage),
      tracker: trackerPage() ? await frameCount(trackerPage()) : {},
    };
    const result = JSON.parse(fs.readFileSync(out, "utf8").replace(/^\uFEFF/, ""));
    smi.kill();
    const mean = (i) => (card.length ? Math.round(card.reduce((n, r) => n + r[i], 0) / card.length) : null);
    result.card = { utilPct: mean(0), clockMHz: mean(1), watts: mean(2) };
    result.fps = { main: diff(before.main, after.main, s), obs: diff(before.obs, after.obs, s), tracker: diff(before.tracker, after.tracker, s) };
    result.camera = await trackerState();
    result.socketPerSecond = Object.fromEntries(Object.entries(sent).map(([k, v]) => [k, { n: Math.round((v.n / s) * 10) / 10, kB: Math.round(v.bytes / s / 1024) }]));
    result.trackerText = await main.locator('[data-camera]').first().textContent().catch(() => "");
    fs.writeFileSync(out, JSON.stringify(result, null, 2));
    console.log("done", c, JSON.stringify(result.fps), "cpu", result.cpuTotalPct, "gpu", result.gpuTotalPct);
    if (c === "P") await previewFrame().evaluate(capFrames, 0);
    if (c === "O") { await shown.click(); await sleep(5000); }
    if (c === "Q") await trackerPage().evaluate(capFrames, 0);
    if (c === "R") await cameraRate(30);
    cover?.kill();
    if (c === "F") await main.evaluate(() => window.__TAURI_INTERNALS__.invoke("close_pet_window"));
    if (c === "E" || c === "F") {
      ps("minimize.ps1", "-Id", String(app.pid), "-Restore");
      await sleep(5000);
      if (c === "E") await shot("after-rest");
    }
  }
  await obsBrowser.close().catch(() => {});
  await obsServer.close().catch(() => {});
} catch (e) {
  if (!(e instanceof Done)) throw e;
} finally {
  app.kill();
  spawn("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
}
