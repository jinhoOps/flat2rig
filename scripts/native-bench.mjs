import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, platform, release, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { initializeCanvas, readPsd, writePsdBuffer } from "ag-psd";
import WebSocket from "ws";

initializeCanvas(createCanvas);

const root = resolve(import.meta.dirname, "..");
const binary = resolve(
  root,
  process.env.FLAT2RIG_TEST_BINARY || "src-tauri/target/release/flat2rig.exe",
);
if (!existsSync(binary)) {
  throw new Error("Build the release desktop app first: npm run desktop:build");
}

const outDir = resolve("C:/Users/kjh/orca/flat2rig/artifacts/native-smoke");
mkdirSync(outDir, { recursive: true });

const himikanPsd = resolve("C:/Users/kjh/orca/flat2rig/ref/Himikan Live2D 입문강좌용 모델.psd");
if (!existsSync(himikanPsd)) {
  throw new Error(`Missing Himikan PSD: ${himikanPsd}`);
}

const durationMsTarget = Number(process.env.FLAT2RIG_BENCH_MS || 60000);
const tempWorkDir = mkdtempSync(join(tmpdir(), "flat2rig-bench-"));

function scaleLayerTree(layers, scale) {
  if (!layers) return undefined;
  return layers.map((layer) => {
    const next = { ...layer };
    if (typeof layer.left === "number") next.left = Math.round(layer.left * scale);
    if (typeof layer.top === "number") next.top = Math.round(layer.top * scale);
    if (typeof layer.right === "number") next.right = Math.round(layer.right * scale);
    if (typeof layer.bottom === "number") next.bottom = Math.round(layer.bottom * scale);
    if (layer.canvas && layer.canvas.width > 0 && layer.canvas.height > 0) {
      const w = Math.max(1, Math.round(layer.canvas.width * scale));
      const h = Math.max(1, Math.round(layer.canvas.height * scale));
      const c = createCanvas(w, h);
      const ctx = c.getContext("2d");
      ctx.drawImage(layer.canvas, 0, 0, w, h);
      next.canvas = c;
      next.right = (next.left ?? 0) + w;
      next.bottom = (next.top ?? 0) + h;
    }
    if (layer.children) {
      next.children = scaleLayerTree(layer.children, scale);
    }
    return next;
  });
}

function buildDownsampledPsd(srcPath, targetLongEdge, dstPath) {
  const buf = readFileSync(srcPath);
  const psd = readPsd(buf, { skipCompositeImageData: true, skipThumbnail: true });
  const longEdge = Math.max(psd.width, psd.height);
  const scale = targetLongEdge / longEdge;
  const width = Math.round(psd.width * scale);
  const height = Math.round(psd.height * scale);
  const scaled = {
    width,
    height,
    channels: psd.channels,
    bitsPerChannel: psd.bitsPerChannel,
    colorMode: psd.colorMode,
    children: scaleLayerTree(psd.children, scale),
  };
  const outBuf = writePsdBuffer(scaled);
  writeFileSync(dstPath, outBuf);
  return { width, height };
}

const himikan1024Psd = join(tempWorkDir, "himikan-1024.psd");
const scaledInfo = buildDownsampledPsd(himikanPsd, 1024, himikan1024Psd);
console.log(`Prepared Case A 1024px PSD: ${scaledInfo.width}x${scaledInfo.height} -> ${himikan1024Psd}`);

const port = 19229;
const userDataDir = mkdtempSync(join(tmpdir(), "flat2rig-bench-wv2-"));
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

let logs = "";
app.stderr.on("data", (d) => (logs += String(d)));
app.stdout.on("data", (d) => (logs += String(d)));

let socket;
let serial = 0;
const pending = new Map();
const exceptions = [];
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const rpc = (method, params = {}) =>
  new Promise((resolvePromise, rejectPromise) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectPromise(new Error(`Timeout: ${method}`));
    }, 180000);
    pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolvePromise(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        rejectPromise(e);
      },
    });
    socket.send(JSON.stringify({ id, method, params }));
  });

const evaluate = async (expression) => {
  const r = await rpc("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};

const waitFor = async (expression, maxTries = 240, stepMs = 250) => {
  for (let i = 0; i < maxTries; i++) {
    if (await evaluate(expression)) return;
    await delay(stepMs);
  }
  throw new Error(`UI timeout: ${expression}`);
};

const setFileInput = async (selector, filePath) => {
  const { root: docRoot } = await rpc("DOM.getDocument");
  const { nodeId } = await rpc("DOM.querySelector", {
    nodeId: docRoot.nodeId,
    selector,
  });
  if (!nodeId) throw new Error(`File input not found: ${selector}`);
  await rpc("DOM.setFileInputFiles", { nodeId, files: [filePath] });
  await delay(300);
  await evaluate(`(() => {
    const h2 = document.querySelector('.modal h2');
    if (h2 && h2.textContent?.includes('현재 워크스페이스를 저장할까요')) {
      const btn = [...document.querySelectorAll('.modal .two-buttons button')].find(
        b => !b.classList.contains('primary'),
      );
      btn?.click();
    }
  })()`);
};

async function runBenchmarkCase(label, psdPath) {
  const excBefore = exceptions.length;
  console.log(`\n--- Running ${label} (${psdPath}) ---`);
  await setFileInput('input[aria-label="레이어 PSD 파일 입력"]', psdPath);
  await waitFor(
    "Boolean([...document.querySelectorAll('button')].find(b => b.textContent?.includes('파츠 생성 ('))) && !document.querySelector('.busy-overlay')",
  );
  const mappedParts = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('파츠 생성 ('));
    const m = btn?.textContent?.match(/파츠 생성 \\((\\d+)\\)/);
    return m ? Number(m[1]) : 0;
  })()`);
  await evaluate(
    "[...document.querySelectorAll('button')].find(b => b.textContent?.includes('파츠 생성 ('))?.click()",
  );
  await waitFor("!document.querySelector('.busy-overlay') && !document.querySelector('.pm-panel')");

  // Switch to 4 재생
  await evaluate(
    "[...document.querySelectorAll('[role=tab]')].find(b => b.textContent?.includes('재생'))?.click()",
  );
  await waitFor(
    "!!document.querySelector('.canvas-frame.clean') && document.body.innerText.includes('라이브 재생 시작')",
  );

  // Start live playback
  await evaluate(
    "[...document.querySelectorAll('button')].find(b => b.textContent?.includes('라이브 재생 시작'))?.click()",
  );
  await waitFor("document.body.innerText.includes('일시정지')");
  await delay(500); // warm-up

  const metrics = await evaluate(`(async () => {
    const targetMs = ${durationMsTarget};
    const deltas = [];
    const heapSamples = [];
    const sampleHeap = (tSec) => {
      const m = performance.memory;
      heapSamples.push({
        tSec,
        usedJSHeapSize: m ? m.usedJSHeapSize : null,
        totalJSHeapSize: m ? m.totalJSHeapSize : null,
      });
    };
    const canvas = document.querySelector('.canvas-frame canvas') || document.querySelector('canvas');
    const canvasWidth = canvas ? canvas.width : 0;
    const canvasHeight = canvas ? canvas.height : 0;

    let glRenderer = null, glVendor = null;
    try {
      const tmp = document.createElement('canvas');
      const gl = tmp.getContext('webgl2') || tmp.getContext('webgl');
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        glRenderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        glVendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
      }
    } catch {}

    sampleHeap(0);
    let sampledMid = false;
    const start = performance.now();
    let prev = start;
    await new Promise((resolveLoop) => {
      function tick(now) {
        const dt = now - prev;
        prev = now;
        deltas.push(dt);
        const elapsed = now - start;
        if (!sampledMid && elapsed >= targetMs / 2) {
          sampledMid = true;
          sampleHeap(Math.round(elapsed / 1000));
        }
        if (elapsed >= targetMs) {
          sampleHeap(Math.round(elapsed / 1000));
          resolveLoop();
          return;
        }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });

    const durationMs = prev - start;
    const sorted = [...deltas].sort((a, b) => a - b);
    const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] || 0;
    const framesOver33Ms = deltas.filter((d) => d > 33.0).length;
    const p50Ms = pct(0.5);
    const p95Ms = pct(0.95);
    const p99Ms = pct(0.99);
    const maxMs = sorted[sorted.length - 1] || 0;
    const meanFps = deltas.length / (durationMs / 1000);
    return {
      totalFrames: deltas.length,
      durationMs: Math.round(durationMs * 100) / 100,
      meanFps: Math.round(meanFps * 100) / 100,
      p50Ms: Math.round(p50Ms * 100) / 100,
      p95Ms: Math.round(p95Ms * 100) / 100,
      p99Ms: Math.round(p99Ms * 100) / 100,
      maxMs: Math.round(maxMs * 100) / 100,
      framesOver33Ms,
      passP95Le33ms: p95Ms <= 33.0,
      canvasWidth,
      canvasHeight,
      glRenderer,
      glVendor,
      heapSamples,
    };
  })()`);

  // Pause playback
  await evaluate(
    "[...document.querySelectorAll('button')].find(b => b.textContent?.includes('일시정지'))?.click()",
  );

  const result = {
    label,
    partCount: mappedParts,
    runtimeExceptions: exceptions.length - excBefore,
    ...metrics,
  };
  console.log(`${label} result:`, JSON.stringify(result, null, 2));
  return result;
}

try {
  let page;
  for (let i = 0; i < 120; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      page = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
      if (page) break;
    } catch {}
    await delay(200);
  }
  if (!page) throw new Error(`WebView debug target unavailable. ${logs}`);
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    socket.once("open", r);
    socket.once("error", j);
  });
  socket.on("message", (data) => {
    const m = JSON.parse(String(data));
    if (m.method === "Runtime.exceptionThrown") exceptions.push(m.params);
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

  const caseA = await runBenchmarkCase("Case A: Himikan 1024px (683x1024)", himikan1024Psd);
  const caseB = await runBenchmarkCase("Case B: Himikan 2048px (1365x2048)", himikanPsd);

  const report = {
    timestamp: new Date().toISOString(),
    binary,
    durationMsTarget,
    environment: {
      os: `${platform()} ${release()}`,
      cpu: cpus()[0]?.model || "unknown",
      cpuCores: cpus().length,
      totalMemoryGB: Math.round((totalmem() / 1024 / 1024 / 1024) * 10) / 10,
      glRenderer: caseA.glRenderer || caseB.glRenderer,
      glVendor: caseA.glVendor || caseB.glVendor,
    },
    cases: [caseA, caseB],
    totalRuntimeExceptions: exceptions.length,
    passed: caseA.passP95Le33ms && caseB.passP95Le33ms && exceptions.length === 0,
  };

  const reportPath = resolve(outDir, "native-bench-report.json");
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved benchmark report to ${reportPath}`);
  if (exceptions.length > 0) {
    throw new Error(`Runtime exceptions during benchmark: ${JSON.stringify(exceptions)}`);
  }
} finally {
  socket?.close();
  app.kill();
  try {
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(tempWorkDir, { recursive: true, force: true });
  } catch {}
}
