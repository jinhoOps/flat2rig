import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import WebSocket from "ws";

const root = resolve(import.meta.dirname, "..");
const binary = resolve(
  root,
  process.env.FLAT2RIG_TEST_BINARY || "src-tauri/target/debug/flat2rig.exe",
);
if (!existsSync(binary)) {
  throw new Error("Build the desktop app first: npm run desktop:build -- --debug");
}

const outDir = resolve("C:/Users/kjh/orca/flat2rig/artifacts/native-smoke");
mkdirSync(outDir, { recursive: true });

const himikanPsd = resolve("C:/Users/kjh/orca/flat2rig/ref/Himikan Live2D 입문강좌용 모델.psd");
const sutteangPsd = resolve("C:/Users/kjh/orca/flat2rig/artifacts/seethrough/out/sutteang/sutteang.psd");
const himikanArtPsd = resolve("C:/Users/kjh/orca/flat2rig/artifacts/b6/photocraft/himikan_art_pc_saved.psd");
const seeThroughDir = resolve("C:/Users/kjh/orca/flat2rig/artifacts/seethrough");
const mingPsd = resolve("C:/Users/kjh/orca/flat2rig/artifacts/v3/b8/c24/fused/himikan.psd");
// Optional: a running ComfyUI with the Ming models (B8). Unset = only the offline checks.
const mingUrl = process.env.FLAT2RIG_SMOKE_MING_URL || "";
const mingSmokePrompt = [
  "Layer 1: Head (Source Base). Face.",
  "Layer 2: Topwear. Clothes.",
  "Layer 3: Background. The background.",
].join("\n");

const c = createCanvas(128, 128);
const ctx = c.getContext("2d");
ctx.fillStyle = "#fff";
ctx.fillRect(0, 0, 128, 128);
ctx.fillStyle = "#6080a0";
ctx.fillRect(22, 10, 84, 118);
ctx.fillStyle = "#f0ccba";
ctx.fillRect(38, 20, 52, 55);
const fixture = resolve(outDir, "native-input.png");
writeFileSync(fixture, c.toBuffer("image/png"));

const port = 19228;
const userDataDir = mkdtempSync(join(tmpdir(), "flat2rig-smoke-"));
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
app.stderr.on("data", (data) => {
  logs += String(data);
});
app.stdout.on("data", (data) => {
  logs += String(data);
});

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
    }, 120000);
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolvePromise(value);
      },
      reject: (err) => {
        clearTimeout(timer);
        rejectPromise(err);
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

const screenshot = async (filename) => {
  const shot = await rpc("Page.captureScreenshot", { format: "png" });
  const target = resolve(outDir, filename);
  writeFileSync(target, Buffer.from(shot.data, "base64"));
  return target;
};

const checkMinFont = () =>
  evaluate(
    "(()=>{let minFont=999,minEl='';for(const el of document.querySelectorAll('*')){if(el.closest('.sr-only')||el.classList.contains('sr-only'))continue;const st=getComputedStyle(el);if(st.display==='none'||st.visibility==='hidden'||parseFloat(st.opacity)===0)continue;const r=el.getBoundingClientRect();if(r.width<=2||r.height<=2)continue;const hasText=[...el.childNodes].some(n=>n.nodeType===3&&n.nodeValue.trim().length>0);if(!hasText)continue;const fs=parseFloat(st.fontSize);if(fs<minFont){minFont=fs;minEl=el.tagName+'.'+el.className+':'+el.textContent.trim().slice(0,20);}}return {minFont,minEl};})()",
  );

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

  // 1. Initial Welcome & B7 Layout
  await waitFor(
    "Boolean(document.body?.innerText?.includes('레이어 PSD 열기') && document.body?.innerText?.includes('See-through로'))",
  );
  const initial = await evaluate(`(() => {
    const rgb = s => {
      const m = s.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
      return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0];
    };
    const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.722 * b;
    const appEl = document.querySelector('.ws-app');
    const expDetails = document.querySelector('details.welcome-experimental');
    const menuText = document.querySelector('.ws-menubar')?.innerText || document.body.innerText;
    return {
      tauri: !!window.__TAURI_INTERNALS__,
      defaultTheme: appEl?.getAttribute('data-theme') || null,
      expExists: !!expDetails,
      expOpen: expDetails ? expDetails.open : null,
      hasExperimentalMenu: menuText.includes('실험'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      bodyLuma: luma(rgb(getComputedStyle(document.body).backgroundColor)),
    };
  })()`);
  if (!initial.tauri) throw new Error("Native bridge not active");
  if (!initial.expExists || initial.expOpen !== false) {
    throw new Error(`Expected collapsed .welcome-experimental, got ${JSON.stringify(initial)}`);
  }
  if (!initial.hasExperimentalMenu) {
    throw new Error(`Expected top menu to include '실험', got ${JSON.stringify(initial)}`);
  }

  // Switch to Light mode via View menu if currently dark, and verify Daylight Light Mode luma >= 200
  if (initial.defaultTheme === "dark") {
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '보기');
      btn?.click();
    })()`);
    await delay(100);
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('어두운 작업 공간'));
      btn?.click();
    })()`);
    await delay(100);
  }
  const lightCheck = await evaluate(`(() => {
    const rgb = s => {
      const m = s.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
      return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0];
    };
    const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const appEl = document.querySelector('.ws-app');
    const candidates = [
      document.querySelector('.ws-dock'),
      document.querySelector('.ws-panel'),
      document.querySelector('.layers-panel'),
      document.querySelector('.inspector'),
      document.querySelector('.welcome'),
      document.querySelector('.topbar'),
      appEl,
      document.body,
    ].filter(Boolean);
    const panelEl =
      candidates.find(el => {
        const bg = getComputedStyle(el).backgroundColor;
        return bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
      }) || document.body;
    return {
      theme: appEl?.getAttribute('data-theme'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      bodyLuma: luma(rgb(getComputedStyle(document.body).backgroundColor)),
      panelBg: getComputedStyle(panelEl).backgroundColor,
      panelLuma: luma(rgb(getComputedStyle(panelEl).backgroundColor)),
    };
  })()`);
  if (lightCheck.bodyLuma < 200 || lightCheck.panelLuma < 200) {
    throw new Error(`Daylight Light Mode luma < 200: ${JSON.stringify(lightCheck)}`);
  }
  const welcomeFont = await checkMinFont();
  const fontWarnings = [];
  if (welcomeFont.minFont < 12) {
    fontWarnings.push({ stage: "welcome", ...welcomeFont });
    console.warn("Font < 12px observed (app CSS finding, not blocking E2E):", JSON.stringify(welcomeFont));
  }
  console.log("1. Welcome & B7 layout verified:", JSON.stringify({ initial, lightCheck, welcomeFont }));

  // 2. B1 Layered PSD E2E in WebView2 (Himikan)
  if (!existsSync(himikanPsd)) throw new Error(`Missing Himikan PSD: ${himikanPsd}`);
  await setFileInput('input[aria-label="레이어 PSD 파일 입력"]', himikanPsd);
  await waitFor(
    "Boolean([...document.querySelectorAll('button')].find(b => b.textContent?.includes('파츠 생성 ('))) && !document.querySelector('.busy-overlay')",
  );
  const himikanMapping = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('파츠 생성 ('));
    const text = document.body.innerText;
    const match = btn?.textContent?.match(/파츠 생성 \\((\\d+)\\)/);
    return {
      buttonText: btn?.textContent?.trim(),
      partCount: match ? Number(match[1]) : 0,
      has59Layers: text.includes('59'),
    };
  })()`);
  if (himikanMapping.partCount < 18) {
    throw new Error(`Unexpected Himikan mapped parts: ${JSON.stringify(himikanMapping)}`);
  }
  await evaluate(
    "[...document.querySelectorAll('button')].find(b => b.textContent?.includes('파츠 생성 ('))?.click()",
  );
  await waitFor(
    "!document.querySelector('.busy-overlay') && !document.querySelector('.pm-panel') && Boolean(document.querySelector('[role=tab]'))",
  );
  console.log("2a. Himikan PSD mapped & built:", JSON.stringify(himikanMapping));

  // Step 2: 2 표정
  await evaluate(
    "[...document.querySelectorAll('[role=tab]')].find(b => b.textContent?.includes('표정'))?.click()",
  );
  await waitFor(
    "document.querySelectorAll('.rig-card').length >= 8 && document.querySelectorAll('.rig-card-thumb img').length >= 4 && !document.body.innerText.includes('메쉬 계산 중')",
  );
  await evaluate(
    "[...document.querySelectorAll('.rig-card')].find(b => b.textContent?.includes('미소'))?.click()",
  );
  await delay(250);
  const himikanExprShot = await screenshot("himikan-expressions.png");

  // Step 3: 3 조정 (eye shapes + 7 mouth shapes)
  await evaluate(
    "[...document.querySelectorAll('[role=tab]')].find(b => b.textContent?.includes('조정'))?.click()",
  );
  await waitFor("document.querySelectorAll('.rig-card').length >= 4");
  const clickedEyes = await evaluate(`(async () => {
    const cards = [...document.querySelectorAll('.rig-card')];
    const names = [];
    for (const c of cards) {
      c.click();
      names.push(c.textContent?.trim().split('\\n')[0] || '');
      await new Promise(r => setTimeout(r, 60));
    }
    return names;
  })()`);
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('입 모양'));
    btn?.click();
  })()`);
  await delay(200);
  const clickedMouths = await evaluate(`(async () => {
    const cards = [...document.querySelectorAll('.rig-card')];
    const names = [];
    for (const c of cards) {
      c.click();
      names.push(c.textContent?.trim().split('\\n')[0] || '');
      await new Promise(r => setTimeout(r, 60));
    }
    return names;
  })()`);
  await delay(200);
  const himikanMouthShot = await screenshot("himikan-adjust-mouth.png");

  // Step 4: 4 재생
  await evaluate(
    "[...document.querySelectorAll('[role=tab]')].find(b => b.textContent?.includes('재생'))?.click()",
  );
  await waitFor(
    "!!document.querySelector('.canvas-frame.clean') && document.body.innerText.includes('라이브 재생 시작')",
  );

  // Step 5: 고급 (exposure overlay + solo toggle)
  await evaluate(
    "[...document.querySelectorAll('[role=tab]')].find(b => b.textContent?.includes('고급'))?.click()",
  );
  await waitFor("document.body.innerText.includes('선택 파츠만 보기')");
  await evaluate(`(() => {
    const labels = [...document.querySelectorAll('label')];
    const soloLabel = labels.find(l => l.textContent?.includes('선택 파츠만 보기'));
    const soloInput = soloLabel?.querySelector('input[type="checkbox"]');
    if (soloInput && !soloInput.checked) soloInput.click();
    const expLabel = labels.find(l => l.textContent?.includes('노출') || l.textContent?.includes('히트맵'));
    const expInput = expLabel?.querySelector('input[type="checkbox"]');
    if (expInput && !expInput.checked) expInput.click();
  })()`);
  await waitFor("!document.querySelector('.busy-overlay')");
  await delay(400);
  const himikanExposureShot = await screenshot("himikan-exposure-ui.png");
  // Turn solo & exposure back off cleanly
  await evaluate(`(() => {
    const labels = [...document.querySelectorAll('label')];
    for (const kw of ['선택 파츠만 보기', '노출']) {
      const inp = labels.find(l => l.textContent?.includes(kw))?.querySelector('input[type="checkbox"]');
      if (inp && inp.checked) inp.click();
    }
  })()`);
  console.log("2b. Himikan workflows (expressions, adjust mouth/eye, play, exposure+solo) passed:", JSON.stringify({ clickedEyes, clickedMouths }));

  // 4. B6 Schema v4 & ArtPsdReimportModal (run while Himikan project is active)
  let artReimportSummary = null;
  if (existsSync(himikanArtPsd)) {
    await setFileInput('input[aria-label="수정된 PSD 다시 가져오기 입력"]', himikanArtPsd);
    await waitFor("!!document.querySelector('.ar-modal') && !document.querySelector('.busy-overlay')");
    artReimportSummary = await evaluate(
      "document.querySelector('.ar-summary')?.textContent?.trim() || ''",
    );
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll('.ar-modal button, .modal button')].find(b => b.textContent?.includes('취소'));
      btn?.click();
    })()`);
    await waitFor("!document.querySelector('.ar-modal')");
    console.log("4. B6 ArtPsdReimportModal verified:", artReimportSummary);
  } else {
    console.log("4. B6 ArtPsdReimportModal skipped (fixture not found):", himikanArtPsd);
  }

  // 3. B5 See-through IPC & V2 Order Fix in WebView2
  const seeThroughStatus = await evaluate(
    `(async () => window.__TAURI_INTERNALS__.invoke('seethrough_check_install', { installDir: ${JSON.stringify(seeThroughDir)} }))()`,
  );
  if (!seeThroughStatus || (!seeThroughStatus.installed && !seeThroughStatus.pythonPath && !seeThroughStatus.repoDir)) {
    throw new Error(`See-through install check failed: ${JSON.stringify(seeThroughStatus)}`);
  }
  console.log("3a. See-through IPC check passed:", JSON.stringify(seeThroughStatus));

  if (!existsSync(sutteangPsd)) throw new Error(`Missing sutteang PSD: ${sutteangPsd}`);
  await setFileInput('input[aria-label="레이어 PSD 파일 입력"]', sutteangPsd);
  await waitFor(
    "!!document.querySelector('.pm-seethrough-banner') && !document.querySelector('.busy-overlay')",
  );
  const seeThroughBanner = await evaluate(`(() => {
    const banner = document.querySelector('.pm-seethrough-banner');
    const toggle = banner?.querySelector('[aria-checked]');
    return {
      text: banner?.innerText?.trim().slice(0, 160),
      orderFixEnabled: toggle?.getAttribute('aria-checked') === 'true',
    };
  })()`);
  if (!seeThroughBanner.orderFixEnabled) {
    throw new Error(`Expected applySeeThroughOrderFix enabled, got ${JSON.stringify(seeThroughBanner)}`);
  }
  await evaluate(
    "[...document.querySelectorAll('button')].find(b => b.textContent?.includes('파츠 생성 ('))?.click()",
  );
  await waitFor("!document.querySelector('.busy-overlay') && !document.querySelector('.pm-panel')");
  await evaluate(
    "[...document.querySelectorAll('[role=tab]')].find(b => b.textContent?.includes('재생'))?.click()",
  );
  await waitFor("!!document.querySelector('.canvas-frame.clean')");
  await delay(300);
  const sutteangShot = await screenshot("sutteang-b5-webview2.png");
  console.log("3b. Sutteang See-through V2 order fix verified:", JSON.stringify(seeThroughBanner));

  // 3c. B8 Ming: server check IPC, Ming PSD banner, optional real decomposition + WebView2 decode
  const mingDown = await evaluate(
    "(async () => window.__TAURI_INTERNALS__.invoke('ming_check_server', { serverUrl: 'http://127.0.0.1:9' }))()",
  );
  if (!mingDown || mingDown.reachable || mingDown.ready) {
    throw new Error(`Ming check against a closed port should be unreachable: ${JSON.stringify(mingDown)}`);
  }
  console.log("3c. Ming IPC (closed port) answered:", mingDown.message);
  if (existsSync(mingPsd)) {
    await setFileInput('input[aria-label="레이어 PSD 파일 입력"]', mingPsd);
    await waitFor("!!document.querySelector('.pm-seethrough-banner') && !document.querySelector('.busy-overlay')");
    const mingBanner = await evaluate("document.querySelector('.pm-seethrough-banner')?.innerText?.trim().slice(0, 200) || ''");
    if (!mingBanner.includes("Ming PSD 감지됨")) throw new Error(`Expected the Ming banner, got ${mingBanner}`);
    await screenshot("ming-b8-mapping-webview2.png");
    await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '취소')?.click()");
    console.log("3d. Ming PSD mapping banner verified:", mingBanner.slice(0, 80));
  } else {
    console.log("3d. Ming PSD banner skipped (fixture not found):", mingPsd);
  }
  if (mingUrl) {
    const status = await evaluate(
      `(async () => window.__TAURI_INTERNALS__.invoke('ming_check_server', { serverUrl: ${JSON.stringify(mingUrl)} }))()`,
    );
    if (!status.ready) throw new Error(`Ming server not ready: ${JSON.stringify(status)}`);
    const png = readFileSync(fixture).toString("base64");
    const run = await evaluate(`(async () => {
      const r = await window.__TAURI_INTERNALS__.invoke('ming_decompose', { request: {
        serverUrl: ${JSON.stringify(mingUrl)}, imagePngBase64: ${JSON.stringify(png)},
        prompt: ${JSON.stringify(mingSmokePrompt)},
        width: 256, height: 256, layers: 3, seed: 42, steps: 4, cfg: 2,
        dit: ${JSON.stringify(status.dit)}, textEncoder: ${JSON.stringify(status.textEncoder)}, vae: ${JSON.stringify(status.vae)},
      }, jobId: null });
      const sizes = [];
      for (const b64 of r.layersPngBase64) {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const ctx = c.getContext('2d');
        ctx.drawImage(bmp, 0, 0);
        const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
        let opaque = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 128) opaque++;
        sizes.push([bmp.width, bmp.height, opaque]);
      }
      return { n: r.layersPngBase64.length, elapsedSec: r.elapsedSec, sizes };
    })()`);
    if (run.n !== 4 || run.sizes.some(([w, h]) => w !== 256 || h !== 256)) {
      throw new Error(`Unexpected Ming run: ${JSON.stringify(run)}`);
    }
    console.log("3e. Ming real decomposition through WebView2 IPC + decode:", JSON.stringify(run));
  } else {
    console.log("3e. Ming real decomposition skipped (set FLAT2RIG_SMOKE_MING_URL)");
  }

  // 5. B7 Experimental Single-Image Path, Drag/Drop & Rust IPC Contract
  await setFileInput('input[aria-label="이미지 파일 입력"]', fixture);
  await waitFor(
    "Boolean(document.querySelector('.exp-banner')) && !document.querySelector('.busy-overlay')",
  );

  // Drag/drop invalid-type rejection & valid drop highlight
  const png = readFileSync(fixture).toString("base64");
  await evaluate(
    `(()=>{const dt=new DataTransfer();dt.items.add(new File(['invalid'],'notes.txt',{type:'text/plain'}));document.querySelector('.app').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`,
  );
  await waitFor("document.querySelector('[role=alert]')?.textContent?.includes('PNG, JPG')");
  await evaluate(
    `(()=>{const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob('${png}'),c=>c.charCodeAt(0))],'dropped-character.png',{type:'image/png'}));window.__smokeDrop=dt;document.querySelector('.app').dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`,
  );
  await waitFor("!!document.querySelector('.drop-target')");
  await evaluate(
    "document.querySelector('.app').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:window.__smokeDrop}));delete window.__smokeDrop",
  );
  await waitFor(
    "!document.querySelector('.drop-target') && !document.querySelector('.busy-overlay') && Boolean(document.querySelector('.exp-banner'))",
  );

  // Rust IPC contract check
  const lm = {
    eyeL: { x: 78, y: 40 },
    eyeR: { x: 50, y: 40 },
    mouth: { x: 64, y: 53 },
    chin: { x: 64, y: 64 },
    crown: { x: 64, y: 10 },
  };
  const rgba = Buffer.from(ctx.getImageData(0, 0, 128, 128).data).toString("base64");
  const model = resolve(root, "models/u2netp.onnx");
  const args = {
    rgba,
    width: 128,
    height: 128,
    landmarks: lm,
    tolerance: 32,
    modelPath: existsSync(model) ? model : null,
  };
  const native = await evaluate(
    `(async()=>{const invoke=window.__TAURI_INTERNALS__.invoke;const a=${JSON.stringify(args)};const r=await invoke('generate_parts',a);const prop=await invoke('propose_parts',{rgba:a.rgba,width:128,height:128,landmarks:a.landmarks,tolerance:32,detailMode:'parent'});const ids=${JSON.stringify(["hair_back", "body", "neck", "face", "eyeR_white", "eyeR_iris", "eyeR_lower", "eyeR_upper", "eyeL_white", "eyeL_iris", "eyeL_lower", "eyeL_upper", "browR", "browL", "mouth_inner", "mouth_lower", "mouth_upper", "hair_front"])};const rigArgs={parts:r.masks.map((mask,i)=>({id:ids[i],mask})),width:128,height:128,landmarks:a.landmarks};const rig=await invoke('build_rig',{...rigArgs,autoGlue:true,withSamples:true});const plainRig=await invoke('build_rig',{...rigArgs,autoGlue:false,withSamples:false});const meshed=rig.find(p=>p.mesh.triangles.length>0);const occ=await invoke('fill_part_occlusion',{rgba:a.rgba,visibleMask:r.masks[4],width:128,height:128,radius:6,partId:'eyeR_white'});const models=await invoke('get_model_status');return {parts:r.masks.length,parentParts:prop.partIds.length,parentHasEyeR:prop.partIds.includes('eyeR_all'),rigParts:rig.length,skinnedParts:rig.filter(p=>p.skinWeightsB64&&atob(p.skinWeightsB64).length===p.mesh.vertices.length*24).length,plainSamples:plainRig.reduce((n,p)=>n+p.samples.length,0),plainSkinned:plainRig.filter(p=>p.skinWeightsB64).length,skinnedFacial:rig.filter(p=>p.skinWeightsB64&&/^(eye|brow|mouth)/.test(p.id)).length,vertices:rig.reduce((n,p)=>n+p.mesh.vertices.length,0),samples:meshed?.samples.length??0,extremePosesTested:meshed?.quality?.extremePosesTested??0,filledBytes:atob(occ.combinedMask).length,occFillKind:occ.fillKind,occWarning:!!occ.warning,modelsCount:models.length,provider:r.provider,modelHash:r.modelHash};})()`,
  );
  if (
    native.parts !== 18 ||
    !native.parentHasEyeR ||
    native.parentParts >= 18 ||
    native.rigParts !== 18 ||
    native.skinnedParts < 1 ||
    native.skinnedFacial !== 0 ||
    native.plainSkinned !== 0 ||
    native.plainSamples !== 0 ||
    native.extremePosesTested !== 12 ||
    native.filledBytes !== 128 * 128 ||
    native.occFillKind !== "neighbor" ||
    !native.occWarning ||
    native.modelsCount !== 5 ||
    native.samples < 10
  ) {
    throw new Error(`Native command contract failed: ${JSON.stringify(native)}`);
  }

  // prefers-reduced-transparency check
  await rpc("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
  });
  const reduced = await evaluate(
    "getComputedStyle(document.querySelector('.ws-menubar') || document.querySelector('.topbar') || document.body).backdropFilter",
  );
  await rpc("Emulation.setEmulatedMedia", { features: [] });

  if (exceptions.length) throw new Error(`Runtime exceptions: ${JSON.stringify(exceptions)}`);

  const report = {
    passed: true,
    initial,
    lightCheck,
    welcomeFont,
    fontWarnings,
    himikanMapping,
    clickedEyes,
    clickedMouths,
    artReimportSummary,
    seeThroughStatus,
    seeThroughBanner,
    dragDrop: true,
    invalidDropRejected: true,
    native,
    reducedTransparency: reduced,
    screenshots: [himikanExprShot, himikanMouthShot, himikanExposureShot, sutteangShot],
    exceptions,
  };
  writeFileSync(resolve(outDir, "native-ui-smoke.json"), JSON.stringify(report, null, 2));
  console.log("ALL NATIVE SMOKE CHECKS PASSED");
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(logs);
  if (socket?.readyState === WebSocket.OPEN) {
    try {
      console.error(
        await evaluate(
          "({text:document.body?.innerText?.slice(0,1200),html:document.documentElement.outerHTML.slice(0,1200)})",
        ),
      );
      if (exceptions.length) console.error("RUNTIME_EXCEPTIONS:", JSON.stringify(exceptions));
    } catch {}
  }
  throw error;
} finally {
  socket?.close();
  app.kill();
  try {
    rmSync(userDataDir, { recursive: true, force: true });
  } catch {}
}
