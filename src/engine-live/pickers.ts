import { open } from "@tauri-apps/plugin-dialog";
import { engineCharacterSources } from "../engineHost";
import { importPackFolder } from "./store";

export async function pickFolder(title: string): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title });
  return typeof picked === "string" ? picked : null;
}

export interface OpenedCharacter {
  ids: string[];
  /** The project (or else the PSD) that came with it, to edit it again. */
  source: string | null;
}

export async function pickPackFolder(): Promise<OpenedCharacter | null> {
  const folder = await pickFolder("캐릭터 폴더 선택 (받은 결과 폴더를 그대로 고르세요)");
  if (!folder) return null;
  const ids = await importPackFolder(folder);
  if (!ids) return null;
  // Only the extra button depends on it.
  const found = await engineCharacterSources(folder).catch(() => null);
  return { ids, source: found?.flat2rig ?? found?.psd ?? null };
}
