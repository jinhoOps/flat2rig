import { open } from "@tauri-apps/plugin-dialog";
import { importPackFolder } from "./store";

export async function pickFolder(title: string): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title });
  return typeof picked === "string" ? picked : null;
}

export async function pickPackFolder(): Promise<string[] | null> {
  const folder = await pickFolder("캐릭터 팩 폴더 선택 (src·public이 들어 있는 폴더)");
  return folder ? importPackFolder(folder) : null;
}
