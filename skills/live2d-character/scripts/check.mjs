#!/usr/bin/env node
// node check.mjs <character folder>
// Reads sheets.json and the pictures, and says per sheet what has to be drawn again. Exit code 1 when
// something fails. It cannot read letters or judge the art: look at every sheet yourself as well.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FULL, GRIDS, PAIRS, SCHEMA } from "./format.mjs";
import { readPng } from "./png.mjs";

const TOLERANCE = 70;

const hex = (value) => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));

/** 1 where the picture differs from the background, or is opaque on a transparent picture. */
function foreground(image, background) {
  const out = new Uint8Array(image.width * image.height);
  for (let i = 0; i < out.length; i++) {
    const k = i * 4;
    const far = Math.hypot(image.data[k] - background[0], image.data[k + 1] - background[1], image.data[k + 2] - background[2]);
    out[i] = image.data[k + 3] > 127 && far > TOLERANCE ? 1 : 0;
  }
  return out;
}

function box(mask, width, x0, y0, x1, y1) {
  let l = Infinity, t = Infinity, r = -1, b = -1, size = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++)
      if (mask[y * width + x]) {
        size++;
        l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
      }
  return size ? { x: l, y: t, w: r - l + 1, h: b - t + 1, size } : null;
}

/** Sizes of the separate marks. */
function specks(mask, width, limit) {
  const seen = new Uint8Array(mask.length);
  const stack = [];
  let count = 0;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let size = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop();
      size++;
      for (const j of [i - 1, i + 1, i - width, i + width])
        if (j >= 0 && j < mask.length && mask[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
    }
    if (size < limit) count++;
  }
  return count;
}

/** How high a lid line arches, per width: a parabola through its weight, ends against middle. */
function arch(mask, width, area) {
  let columns = [];
  for (let x = area.x; x < area.x + area.w; x++) {
    let sum = 0, n = 0;
    for (let y = area.y; y < area.y + area.h; y++) if (mask[y * width + x]) { sum += y; n++; }
    if (n) columns.push([((x - area.x) / Math.max(1, area.w - 1)) * 2 - 1, sum / n, n]);
  }
  if (columns.length < 3) return 0;
  const m = [0, 0, 0, 0, 0], v = [0, 0, 0];
  for (const [u, y, w] of columns) {
    for (let k = 0; k < 5; k++) m[k] += w * u ** k;
    for (let k = 0; k < 3; k++) v[k] += w * y * u ** k;
  }
  const det = (a) =>
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) -
    a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
    a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const system = [0, 1, 2].map((row) => [m[row], m[row + 1], m[row + 2]]);
  const q = det(system.map((line, row) => [line[0], line[1], v[row]])) / det(system);
  // y = a + b·u + c·u² with y downwards: c > 0 means the ends hang below the middle.
  return q / area.w;
}

export function check(folder) {
  const failures = [];
  const warnings = [];
  const fail = (sheet, text) => failures.push({ sheet, text });
  const warn = (sheet, text) => warnings.push({ sheet, text });
  let spec;
  try {
    spec = JSON.parse(readFileSync(join(folder, "sheets.json"), "utf8"));
  } catch (error) {
    fail("sheets.json", `읽지 못했습니다: ${error.message}`);
    return { failures, warnings };
  }
  if (spec.schema !== SCHEMA) fail("sheets.json", `schema는 ${SCHEMA}이어야 합니다`);
  if (!spec.name) fail("sheets.json", "name(캐릭터 이름)이 없습니다");
  if (!/^#[0-9a-f]{6}$/i.test(spec.background ?? "")) {
    fail("sheets.json", "background는 #RRGGBB 형식이어야 합니다");
    return { failures, warnings };
  }
  const background = hex(spec.background);
  const images = {};
  for (const name of ["front", ...FULL, "face", "extra"]) {
    const entry = spec.sheets?.[name];
    if (!entry) {
      if (name !== "extra") fail(name, "sheets.json에 없습니다");
      continue;
    }
    const file = join(folder, entry.file ?? "");
    if (!entry.file || !existsSync(file)) {
      fail(name, `파일이 없습니다: ${entry.file}`);
      continue;
    }
    const own = entry.background ?? spec.background;
    if (!/^#[0-9a-f]{6}$/i.test(own)) {
      fail(name, "background는 #RRGGBB 형식이어야 합니다");
      continue;
    }
    try {
      const image = readPng(readFileSync(file));
      images[name] = { ...image, mask: foreground(image, hex(own)), colour: own };
    } catch (error) {
      fail(name, error.message);
    }
    const grid = GRIDS[name];
    if (grid && JSON.stringify(entry.grid) !== JSON.stringify(grid)) fail(name, "sheets.json의 grid가 정해진 칸 순서와 다릅니다");
  }

  const front = images.front;
  for (const [name, image] of Object.entries(images)) {
    const { width, height, mask, colour } = image;
    if (Math.max(width, height) < 1400) fail(name, `너무 작습니다 (${width}×${height}). 긴 변이 1400 이상이어야 합니다`);
    // Edges: the background must be there, except under a figure that is cut off at the bottom (a bust)
    // and in the bottom right corner, where some generators put a mark.
    const rim = Math.max(2, Math.round(width * 0.01));
    const edges = { 위: [0, 0, width, rim], 왼쪽: [0, 0, rim, height], 오른쪽: [width - rim, 0, width, Math.round(height * 0.9)] };
    // Hair of a bust may run out of the frame where the front picture does.
    const bust = front && box(front.mask, front.width, 0, front.height - 2, Math.round(front.width * 0.9), front.height);
    if (name !== "front" && name !== "body" && !(FULL.includes(name) && bust)) edges["아래"] = [0, height - rim, Math.round(width * 0.9), height];
    for (const [side, [x0, y0, x1, y1]] of Object.entries(edges)) {
      const found = box(mask, width, x0, y0, x1, y1);
      if (found && found.size > (x1 - x0) * (y1 - y0) * 0.01)
        fail(name, `${side} 가장자리에 그림이 닿아 있거나 배경이 한 가지 색(${colour})이 아닙니다`);
    }
    if (specks(mask, width, width * height * 0.0001) > 40) fail(name, "작은 점이나 글자 같은 조각이 많습니다. 글자·테두리·무늬 없이 다시 그리세요");
    if (FULL.includes(name) && front) {
      const ratio = width / height / (front.width / front.height);
      if (Math.abs(ratio - 1) > 0.03) fail(name, "front.png와 가로세로 비율이 다릅니다");
    }
    if (!mask.includes(1)) fail(name, "그림이 비어 있습니다");
  }

  // Full-size sheets must sit where the front picture's parts sit (the app only nudges them).
  if (front) {
    const whole = box(front.mask, front.width, 0, 0, front.width, front.height);
    for (const name of FULL) {
      const image = images[name];
      const found = image && box(image.mask, image.width, 0, 0, image.width, Math.round(image.height * 0.95));
      if (!found || !whole) continue;
      const sx = front.width / image.width, sy = front.height / image.height;
      const centre = Math.abs((found.x + found.w / 2) * sx - (whole.x + whole.w / 2)) / front.width;
      const above = (whole.y - found.y * sy) / front.height;
      if (centre > 0.06) fail(name, "front.png와 좌우 위치가 다릅니다. 같은 구도로 그리세요");
      if (above > 0.05) fail(name, "front.png보다 위로 벗어났습니다. 같은 크기와 위치로 그리세요");
    }
  }

  for (const name of Object.keys(GRIDS)) {
    const image = images[name];
    if (!image) continue;
    const grid = GRIDS[name];
    const { width, height, mask } = image;
    if (Math.abs(width / height / (2 / 3) - 1) > 0.1) fail(name, `세로 2:3 그림이어야 합니다 (${width}×${height})`);
    const cw = width / grid.cols, ch = height / grid.rows;
    const cells = Object.fromEntries(
      grid.cells.map((cell, i) => {
        const col = i % grid.cols, row = Math.floor(i / grid.cols);
        return [cell, [Math.round(col * cw), Math.round(row * ch), Math.round((col + 1) * cw), Math.round((row + 1) * ch)]];
      }),
    );
    // Nothing may cross from one cell into the next.
    const band = Math.round(Math.min(cw, ch) * 0.025);
    const crossing = [];
    for (let c = 1; c < grid.cols; c++) crossing.push([Math.round(c * cw) - band, 0, Math.round(c * cw) + band, height]);
    for (let r = 1; r < grid.rows; r++) crossing.push([0, Math.round(r * ch) - band, width, Math.round(r * ch) + band]);
    if (crossing.some((area) => box(mask, width, ...area))) fail(name, "칸 경계를 넘거나 붙은 그림이 있습니다. 사이를 넉넉히 비우세요");

    const parts = {};
    for (const [cell, [x0, y0, x1, y1]] of Object.entries(cells)) {
      const found = box(mask, width, x0, y0, x1, y1);
      const optional = name === "extra";
      if (!found || found.size < (x1 - x0) * (y1 - y0) * 0.0008) {
        if (!optional) fail(name, `${cell} 칸이 비어 있습니다`);
        continue;
      }
      if (!PAIRS.includes(cell)) {
        parts[cell] = [found];
        continue;
      }
      const middle = Math.round((x0 + x1) / 2);
      const pair = [box(mask, width, x0, y0, middle, y1), box(mask, width, middle, y0, x1, y1)];
      if (!pair[0] || !pair[1]) {
        fail(name, `${cell} 칸에는 왼쪽과 오른쪽이 하나씩 있어야 합니다`);
        continue;
      }
      parts[cell] = pair;
      const [a, b] = pair;
      const off = (p, q) => Math.abs(p - q) / Math.max(p, q);
      if (off(a.w, b.w) > 0.15 || off(a.h, b.h) > 0.25 || Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) > Math.max(a.w, b.w) * 0.1)
        fail(name, `${cell}의 좌우 크기나 높이가 다릅니다. 거울처럼 대칭이어야 합니다`);
    }
    if (name !== "face" || !parts.eyes_open) continue;
    const centre = (p) => p.x + p.w / 2;
    const distance = centre(parts.eyes_open[1]) - centre(parts.eyes_open[0]);
    for (const eye of parts.eyes_smile ?? []) {
      const rise = arch(mask, width, eye);
      if (rise < 0.05) fail(name, "눈웃음이 위로 휘지 않았습니다. 감은 눈을 살짝 위로 휜 모양이어야 합니다");
      else if (rise > 0.27) fail(name, `눈웃음이 너무 둥급니다 (높이 ${Math.round(rise * 100)}%, 25% 이하)`);
    }
    const mouth = (cell, most, label) => {
      const found = parts[cell]?.[0];
      if (found && found.w > distance * most)
        fail(name, `${label} 입이 너무 큽니다 (눈 사이의 ${Math.round((found.w / distance) * 100)}%, ${Math.round(most * 100)}% 이하)`);
    };
    mouth("mouth_rest", 0.45, "기본");
    mouth("mouth_smile", 0.55, "미소");
    mouth("mouth_round", 0.3, "동그란");
    mouth("mouth_talk", 0.5, "말하는");
    const talk = parts.mouth_talk?.[0];
    if (talk && talk.h > distance * 0.3) fail(name, "말하는 입이 너무 높게 벌어졌습니다");
    if (talk && talk.w > distance * 0.4 && talk.w <= distance * 0.5) warn(name, "말하는 입이 조금 큽니다. 눈 사이의 1/3 정도가 좋습니다");
  }
  return { failures, warnings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2];
  if (!folder) {
    console.error("사용법: node check.mjs <캐릭터 폴더>");
    process.exit(2);
  }
  const { failures, warnings } = check(folder);
  for (const w of warnings) console.log(`주의  ${w.sheet}: ${w.text}`);
  for (const f of failures) console.log(`실패  ${f.sheet}: ${f.text}`);
  console.log(failures.length ? `다시 그려야 할 시트: ${[...new Set(failures.map((f) => f.sheet))].join(", ")}` : "모든 검사를 통과했습니다.");
  process.exit(failures.length ? 1 : 0);
}
