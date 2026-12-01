// Local DOM regression check of the browser build, for behaviour-preserving UI changes.
//   node scripts/ui-regression.mjs record | check
// Drives the app in Edge through every tab, modal and the main edits, and compares the DOM of each
// state. Uses private artwork under ref/, so it never runs in CI.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const home = resolve(root, "artifacts/regression/ui");
const psd = resolve(root, "ref/Himikan Live2D 입문강좌용 모델.psd");
const mode = process.argv[2];
if (mode !== "record" && mode !== "check") {
  console.error("Usage: node scripts/ui-regression.mjs record|check");
  process.exit(2);
}
if (!existsSync(psd)) {
  console.log("SKIP: the reference PSD is missing");
  process.exit(0);
}
mkdirSync(home, { recursive: true });

const server = await createServer({ root, server: { port: 1431, strictPort: true, hmr: false }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
const exceptions = [];
page.on("pageerror", (e) => exceptions.push(String(e)));
await page.addInitScript(() => {
  // Deterministic ids and an idle clock for the toast timers.
  let n = 0;
  Math.random = () => ((n = (n * 16807 + 11) % 2147483647) / 2147483647);
});

const states = {};
async function snap(name) {
  await page.waitForTimeout(350);
  // Thumbnails are drawn when idle.
  await page
    .waitForFunction(() => !document.querySelector(".rig-thumb-placeholder, .sb-mesh .spin"), null, { timeout: 8000 })
    .catch(() => {});
  const html = await page.evaluate(() => {
    const root = document.querySelector("#root").cloneNode(true);
    // Toasts close on a timer and thumbnails are redrawn lazily: neither belongs to the comparison.
    root.querySelectorAll(".done-toast, [class*='toast']").forEach((e) => e.remove());
    return root.innerHTML
      .replace(/(data|blob):[^"')\s]+/g, (m) => `${m.slice(0, 16)}…`)
      .replace(/></g, ">\n<");
  });
  states[name] = html;
}
async function busyGone() {
  await page.waitForTimeout(700);
  await page.waitForSelector(".busy-overlay", { state: "detached", timeout: 180000 });
}
const byText = (text) => page.locator("button", { hasText: text }).first();
const menu = async (title, item) => {
  await page.locator(".mb-menu > button", { hasText: title }).first().click();
  await page.waitForTimeout(80);
  await page.locator(".mb-pop button", { hasText: item }).first().click();
};
const tab = async (label) => {
  await page.locator(`.ws-doctabs button`, { hasText: label }).first().click();
};
const closeModal = async () => {
  await page.locator(".modal-close").click();
};

try {
  await page.goto("http://127.0.0.1:1431/");
  await page.waitForSelector(".welcome");
  await snap("00-welcome");
  for (const [key, title, item] of [
    ["help", "도움말", "사용 가이드"],
    ["sprite-guide", "도움말", "권장 일러스트"],
    ["models", "도움말", "ONNX 모델"],
    ["updates", "도움말", "업데이트"],
    ["seethrough", "파일", "See-through 외부"],
  ]) {
    await menu(title, item);
    await snap(`01-modal-${key}`);
    await closeModal();
  }

  await page.setInputFiles("input[aria-label='레이어 PSD 파일 입력']", psd);
  await busyGone();
  await snap("02-mapping");
  await byText("파츠 생성").click();
  await busyGone();
  await page.waitForTimeout(4000);
  await snap("03-prepare");
  for (const label of ["표정", "조정", "재생", "고급", "준비"]) {
    await tab(label);
    await snap(`04-tab-${label}`);
  }
  // Review, undo / redo, visibility, part list.
  const rows = page.locator(".lp-row");
  const count = await rows.count();
  for (const i of [0, Math.floor(count / 2), count - 1]) {
    await rows.nth(i).click();
    await snap(`05-part-${i}`);
  }
  await page.keyboard.press("b");
  const box = await page.locator(".stage").boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.42, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(1500);
  await snap("06-painted");
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(1500);
  await snap("06-undone");
  await page.keyboard.press("Control+Shift+z");
  await page.waitForTimeout(1500);
  await snap("06-redone");
  await page.keyboard.press("Control+z");

  await tab("고급");
  await byText("메쉬 · 파라미터 확인").click();
  await snap("07-advanced-preview");
  await byText("파츠 · 마스크 보정").click();
  await snap("07-advanced-parts");
  await tab("표정");
  for (const key of ["2", "3", "1"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(600);
    await snap(`08-expression-${key}`);
  }
  await page.keyboard.press("Control+e");
  await snap("09-modal-export");
  await closeModal();
  await page.setInputFiles(
    "input[aria-label='수정된 PSD 다시 가져오기 입력']",
    resolve(root, "artifacts/b6/photocraft/himikan_art_pc_saved.psd"),
  );
  await busyGone();
  await snap("09-modal-reimport");
  if (await page.locator(".modal-close").count()) await closeModal();
  await page.setInputFiles("input[aria-label='레이어 PSD 파일 입력']", psd);
  await page.waitForSelector(".modal-close");
  await snap("09-modal-replace");
  await closeModal();
  for (const item of ["어두운 작업 공간", "패널 도크", "패널 도크", "마스크 색상 표시", "선택 파츠만 보기"]) {
    await tab("준비");
    await menu("보기", item);
    await snap(`10-view-${item}-${Object.keys(states).length}`);
  }

  // Experimental single-image path.
  await page.reload();
  await page.waitForSelector(".welcome");
  await menu("실험", "샘플 일러스트");
  await busyGone();
  await snap("11-sample-open");
  const generate = page.locator("[data-action='generate-parts']").first();
  await generate.click();
  await busyGone();
  await page.waitForTimeout(3000);
  await snap("12-sample-parts");
  await page.locator(".lp-row").nth(3).click();
  await snap("12-sample-part");
  for (const label of ["고급", "준비"]) {
    await tab(label);
    await snap(`13-sample-tab-${label}`);
  }
} finally {
  await browser.close();
  await server.close();
}

const file = join(home, "states.json");
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);
let bad = exceptions.length;
for (const e of exceptions) console.log("EXCEPTION", e);
if (mode === "record") {
  writeFileSync(file, JSON.stringify(states, null, 1));
  console.log(`recorded ${Object.keys(states).length} states`);
} else {
  const was = JSON.parse(readFileSync(file, "utf8"));
  for (const name of new Set([...Object.keys(was), ...Object.keys(states)])) {
    if (was[name] === states[name]) {
      console.log(`OK   ${name} ${sha(states[name])}`);
      continue;
    }
    bad += 1;
    const a = (was[name] ?? "").split("\n");
    const b = (states[name] ?? "").split("\n");
    const i = a.findIndex((l, k) => l !== b[k]);
    console.log(`DIFF ${name} (${a.length} → ${b.length} lines)\n  - ${a[i]}\n  + ${b[i]}`);
    writeFileSync(join(home, `${name}.before.html`), a.join("\n"));
    writeFileSync(join(home, `${name}.after.html`), b.join("\n"));
  }
}
process.exit(bad ? 1 : 0);
