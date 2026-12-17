/**
 * What a folder that was opened as part sheets actually holds, so that the user can be sent the
 * right way: a finished character pack, saved projects, or layered PSD files.
 */
import type { PackFiles } from "./store";

export interface FolderKind {
  packs: PackFiles[];
  psd: File[];
  projects: File[];
  /** A folder further down that holds a finished character, when none was found where one opens from. */
  nested: string | null;
}

// The same paths the Rust side accepts (`allowed_pack_path`).
const MANIFEST = /^src\/characters\/(f2r-[a-z0-9-]{1,40})\/pack\.json$/;
const PICTURE = /^public\/characters\/(f2r-[a-z0-9-]{1,40})\/(rig\.json|avatar\.png|parts\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.png)$/;

const DEEPER = /^(.+?)\/(?:pack\/)?src\/characters\/f2r-[a-z0-9-]{1,40}\/pack\.json$/;

export function folderKind(files: File[]): FolderKind {
  // `webkitRelativePath` starts with the picked folder's own name.
  const inside = files.map((file) => ({ file, path: file.webkitRelativePath.split("/").slice(1).join("/") }));
  const psd = files.filter((f) => /\.psd$/i.test(f.name));
  const projects = files.filter((f) => /\.flat2rig$/i.test(f.name));
  // The layout may sit at the top of the folder, or in a `pack/` folder just below.
  for (const base of ["", "pack/"]) {
    const own = inside
      .filter((f) => f.path.startsWith(base))
      .map((f) => ({ file: f.file, path: f.path.slice(base.length) }));
    const packs = own.flatMap(({ path }) => {
      const id = MANIFEST.exec(path)?.[1];
      if (!id || !own.some((f) => f.path === `public/characters/${id}/rig.json`)) return [];
      return [
        {
          id,
          files: own.filter((f) => MANIFEST.exec(f.path)?.[1] === id || PICTURE.exec(f.path)?.[1] === id),
        },
      ];
    });
    if (packs.length) return { packs, psd, projects, nested: null };
  }
  const nested = inside.map((f) => DEEPER.exec(f.path)?.[1]).find((dir) => dir && dir !== "pack") ?? null;
  return { packs: [], psd, projects, nested };
}
