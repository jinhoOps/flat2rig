/** Cutting a sheet folder takes a while: it runs off the screen's thread. */
import type { Face } from "./face";
import { importSheets, type Pictures } from "./folder";
import { selfCheck, type Finding } from "./selfcheck";
import type { Spec } from "./spec";
import type { Layer } from "./layers";

export type SheetsRequest = { spec: Spec; pictures: Pictures; face: Face };
export type SheetsReply = { layers: Layer[]; turn: number; findings: Finding[] } | { error: string };

self.onmessage = ({ data }: MessageEvent<SheetsRequest>) => {
  try {
    const { layers, notes, turn } = importSheets(data.spec, data.pictures, data.face);
    const reply: SheetsReply = { layers, turn, findings: selfCheck(layers, data.face, notes) };
    self.postMessage(reply);
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) } satisfies SheetsReply);
  }
};
