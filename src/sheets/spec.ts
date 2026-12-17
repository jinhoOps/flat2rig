/**
 * The sheet folder's format, as `skills/live2d-character` writes it (a test keeps the two equal).
 */
import type { Rgb } from "./raster";

export const SCHEMA = 1;

export const GRIDS = {
  face: {
    cols: 2,
    rows: 5,
    cells: [
      "eyes_open", "lashes_upper",
      "lashes_lower", "brows",
      "eyes_smile", "eyes_closed",
      "mouth_rest", "mouth_talk",
      "mouth_round",
    ],
  },
  extra: {
    cols: 2,
    rows: 3,
    cells: ["glasses", "headwear_front", "headwear_back", "ears", "arm_left", "arm_right"],
  },
};

export type SheetName = "front" | "body" | "hair_front" | "hair_back" | "face" | "extra";

export interface Grid {
  cols: number;
  rows: number;
  cells: string[];
}

export interface Sheet {
  file: string;
  background: Rgb;
  grid?: Grid;
}

export interface Spec {
  name: string;
  sheets: Partial<Record<SheetName, Sheet>> & { front: Sheet; body: Sheet; face: Sheet };
}

function colour(text: unknown, where: string): Rgb {
  const m = typeof text === "string" && /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text);
  if (!m) throw new Error(`sheets.json의 ${where} 배경색은 "#00FF00"처럼 적어야 합니다.`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

export function parseSpec(text: string): Spec {
  let raw: { schema?: number; name?: unknown; background?: unknown; sheets?: Record<string, { file?: unknown; background?: unknown; grid?: Grid }> };
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error("파츠 설명 파일(sheets.json)을 읽지 못했습니다. 그림을 만든 AI에게 고쳐 달라고 하세요.");
  }
  if (raw.schema !== SCHEMA) throw new Error(`sheets.json의 schema가 ${SCHEMA}이 아닙니다.`);
  const sheets: Partial<Record<SheetName, Sheet>> = {};
  for (const [name, sheet] of Object.entries(raw.sheets ?? {})) {
    // A file name only: the folder's own pictures and nothing outside it.
    if (typeof sheet?.file !== "string" || /[\\/:]|^\.\.?$/.test(sheet.file)) throw new Error(`sheets.json의 ${name} 파일 이름이 잘못됐습니다.`);
    const grid = sheet.grid ?? GRIDS[name as keyof typeof GRIDS];
    if (grid && !(grid.cols > 0 && grid.rows > 0 && Array.isArray(grid.cells))) throw new Error(`sheets.json의 ${name} 칸 배치가 잘못됐습니다.`);
    sheets[name as SheetName] = { file: sheet.file, background: colour(sheet.background ?? raw.background, name), ...(grid ? { grid } : {}) };
  }
  for (const needed of ["front", "body", "face"] as const)
    if (!sheets[needed]) throw new Error(`sheets.json에 ${needed} 시트가 없습니다.`);
  return { name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "character", sheets: sheets as Spec["sheets"] };
}
