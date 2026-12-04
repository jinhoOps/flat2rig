// Capture every built-in expression of a layered PSD from the desktop app (WebView2) so preset
// changes can be compared by eye. Usage:
//   node scripts/expression-shots.mjs OUT_DIR [PSD] [cropX0,cropY0,cropX1,cropY1 (fractions of the canvas)]
// Needs a debug build: npm run desktop:build -- --debug
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import WebSocket from "ws";

const root = resolve(import.meta.dirname, "..");
const binary = resolve(root, process.env.FLAT2RIG_TEST_BINARY || "src-tauri/target/debug/flat2rig.exe");
if (!existsSync(binary)) throw new Error("Build the desktop app first: npm run desktop:build -- --debug");
const outDir = resolve(process.argv[2] || "artifacts/expr/shots");
const psd = resolve(process.argv[3] || resolve(root, "ref/Himikan Live2D 입문강좌용 모델.psd"));
const crop = (process.argv[4] || "0.25,0.3,0.75,0.6").split(",").map(Number);
mkdirSync(outDir, { recursive: true });

const port = 19229;
const userDataDir = mkdtempSync(join(tmpdir(), "flat2rig-expr-"));
const app = spawn(binary, [], {
  cwd: root,
  windowsHide: true,
  env: {
    ...process.env,
    FLAT2RIG_HEADLESS_SMOKE: "1",
    WEBVIEW2_USER_DATA_FOLDER: userDataDir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  },
  stdio: "pipe",
});
let socket;
let serial = 0;
const pending = new Map();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const rpc = (method, params = {}) =>
  new Promise((ok, fail) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      fail(new Error(`Timeout: ${method}`));
    }, 120000);
    pending.set(id, {
      resolve: (v) => (clearTimeout(timer), ok(v)),
      reject: (e) => (clearTimeout(timer), fail(e)),
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => {
  const r = await rpc("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};
const waitFor = async (expression, tries = 480) => {
  for (let i = 0; i < tries; i++) {
    if (await evaluate(expression)) return;
    await delay(250);
  }
  throw new Error(`UI timeout: ${expression}`);
};

try {
  let page;
  for (let i = 0; i < 120 && !page; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      page = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
    } catch {}
    if (!page) await delay(200);
  }
  if (!page) throw new Error("WebView debug target unavailable");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => (socket.once("open", r), socket.once("error", j)));
  socket.on("message", (data) => {
    const m = JSON.parse(String(data));
    if (m.id && pending.has(m.id)) {
      const item = pending.get(m.id);
      pending.delete(m.id);
      m.error ? item.reject(new Error(JSON.stringify(m.error))) : item.resolve(m.result);
    }
  });
  await rpc("Runtime.enable");
  await rpc("Page.enable");
  await rpc("DOM.enable");
  await waitFor("Boolean(document.body?.innerText?.includes('레이어 PSD 열기'))");

  const { root: docRoot } = await rpc("DOM.getDocument");
  const { nodeId } = await rpc("DOM.querySelector", {
    nodeId: docRoot.nodeId,
    selector: 'input[aria-label="레이어 PSD 파일 입력"]',
  });
  await rpc("DOM.setFileInputFiles", { nodeId, files: [psd] });
  const build = "[...document.querySelectorAll('button')].find(b => b.textContent?.includes('파츠 생성 ('))";
  await waitFor(`Boolean(${build}) && !document.querySelector('.busy-overlay')`);
  await evaluate(`${build}?.click()`);
  await waitFor("!document.querySelector('.busy-overlay') && !document.querySelector('.pm-panel') && Boolean(document.querySelector('[role=tab]'))");
  await evaluate("[...document.querySelectorAll('[role=tab]')].find(b => b.textContent?.includes('표정'))?.click()");
  await waitFor("document.querySelectorAll('.rig-card').length >= 8 && !document.body.innerText.includes('메쉬 계산 중')", 2400);

  const names = await evaluate("[...document.querySelectorAll('.rig-card')].map(c => c.innerText.trim().split('\\n').pop())");
  const shots = [];
  for (let i = 0; i < names.length; i++) {
    await evaluate(`document.querySelectorAll('.rig-card')[${i}].click()`);
    await delay(900);
    const r = await evaluate(`(() => {
      const c = document.querySelector('canvas[aria-label="일러스트 편집 캔버스"]');
      const b = c.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height, scale: c.width / b.width };
    })()`);
    const clip = {
      x: r.x + r.w * crop[0],
      y: r.y + r.h * crop[1],
      width: r.w * (crop[2] - crop[0]),
      height: r.h * (crop[3] - crop[1]),
      scale: Math.min(2, r.scale),
    };
    const shot = await rpc("Page.captureScreenshot", { format: "png", clip });
    const file = resolve(outDir, `${String(i + 1).padStart(2, "0")}.png`);
    writeFileSync(file, Buffer.from(shot.data, "base64"));
    shots.push({ name: names[i], file });
  }
  writeFileSync(resolve(outDir, "shots.json"), JSON.stringify(shots, null, 2));
  console.log(JSON.stringify(shots.map((s) => s.name)));
} finally {
  socket?.close();
  app.kill();
  await delay(500);
  try {
    rmSync(userDataDir, { recursive: true, force: true });
  } catch {}
}
