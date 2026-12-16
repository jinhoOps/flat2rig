// Screenshot the editor's 표정 preview (the real app UI in a browser, dev server) for a layered PSD: every expression card.
//   node tools/characters/editor_shots.mjs --psd x.psd --out dir [--url http://127.0.0.1:1431] [--scale 2 (device scale)] [--bend x (sets window.__bend before load; only for builds that read it)] [--crop x0,y0,x1,y1 (canvas fractions)] [--list 1] [--cards a,b (card names)]
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, a) => (v.startsWith("--") ? [...acc, [v.slice(2), a[i + 1]]] : acc), []));
fs.mkdirSync(args.out, { recursive: true });
const crop = (args.crop ?? "0.25,0.3,0.75,0.6").split(",").map(Number);
const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: Number((args.vp ?? "1600x1000").split("x")[0]), height: Number((args.vp ?? "1600x1000").split("x")[1]) }, deviceScaleFactor: Number(args.scale ?? 2) });
if (args.bend) await page.addInitScript(`window.__bend = ${Number(args.bend)}`);
page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 200)));
await page.goto(args.url ?? "http://127.0.0.1:1431", { waitUntil: "load", timeout: 120000 });
await page.waitForSelector('input[aria-label="레이어 PSD 파일 입력"]', { state: "attached", timeout: 120000 });
await page.setInputFiles('input[aria-label="레이어 PSD 파일 입력"]', args.psd);
const build = page.locator("button", { hasText: "파츠 생성 (" });
await build.waitFor({ timeout: 240000 });
await page.waitForFunction(() => !document.querySelector(".busy-overlay"), null, { timeout: 240000 });
await build.click();
await page.waitForFunction(() => !document.querySelector(".busy-overlay") && !document.querySelector(".pm-panel") && document.querySelector("[role=tab]"), null, { timeout: 480000 });
await page.locator("[role=tab]", { hasText: "표정" }).click();
await page.waitForFunction(() => document.querySelectorAll(".rig-card").length >= 8 && !document.body.innerText.includes("메쉬 계산 중"), null, { timeout: 600000 });
const names = await page.$$eval(".rig-card", (cs) => cs.map((c) => c.innerText.trim().split("\n").pop()));
console.log(JSON.stringify(names));
if (args.list) { await browser.close(); process.exit(0); }
const want = args.cards ? args.cards.split(",") : names;
for (const name of want) {
  const i = names.indexOf(name);
  await page.locator(".rig-card").nth(i).click();
  await page.waitForTimeout(1200);
  // The canvas's own pixels (full resolution), cropped by canvas fractions.
  const data = await page.evaluate((c) => {
    const src = document.querySelector('canvas[aria-label="일러스트 편집 캔버스"]');
    const out = document.createElement("canvas");
    out.width = Math.round(src.width * (c[2] - c[0]));
    out.height = Math.round(src.height * (c[3] - c[1]));
    out.getContext("2d").drawImage(src, src.width * c[0], src.height * c[1], out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  }, crop);
  fs.writeFileSync(path.join(args.out, `${name}.png`), Buffer.from(data.split(",")[1], "base64"));
}
await browser.close();
