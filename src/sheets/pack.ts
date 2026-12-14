/** Adjusts an exported engine pack for an automatically built character. */

export interface PackFile {
  path: string;
  bytes: Uint8Array;
}

/**
 * The furthest the head turns: at this share of the engine's full turn, X ±30 looks like its full ±15.
 * Art that can tear turns less.
 */
export const TURN = { full: 0.5, soft: 0.25 } as const;

/** Sets the head turn strength in `rig.json`, never raising one the exporter already lowered. */
export function capTurn(files: PackFile[], strength: number): PackFile[] {
  return files.map((file) => {
    if (!file.path.endsWith("/rig.json")) return file;
    const rig = JSON.parse(new TextDecoder().decode(file.bytes));
    const still = Array<number>(16).fill(0);
    const table = rig.head9Axis ?? { version: 1, groups: { hair: { center: { dx: still, dy: still } } } };
    table.parallaxScale = Math.min(table.parallaxScale ?? strength, strength);
    rig.head9Axis = table;
    return { ...file, bytes: new TextEncoder().encode(JSON.stringify(rig, null, 2)) };
  });
}
