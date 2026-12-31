/**
 * What a character has on: accessories switched one by one, and one set of clothes at a time. The pack
 * says which parts those are (`flat2rig.wear`); the engine shows or hides parts by id (`props`) without
 * loading anything again. Pure logic; the store sends it.
 */

/** Base part → the part drawn in its place. */
type Swap = Record<string, string>;

export interface WearItem {
  id: string;
  name: string;
  parts: string[];
  /** On until the user takes it off; true when left out. */
  on?: boolean;
  /** Only shown together with this item (a ribbon pinned to a hood). */
  needs?: string;
  /** Parts drawn differently while the item is off (the crown a hat was hiding). */
  swapOff?: Swap;
}

export interface WearOutfit {
  id: string;
  name: string;
  /** The first outfit is the pack as it is, with nothing swapped. */
  swap?: Swap;
  /** Parts that belong to these clothes: always on with them, and never with others (their own hood). */
  parts?: string[];
  /** Parts never shown with these clothes. An accessory with nothing left to show is not offered. */
  hide?: string[];
  swing?: WearSwing;
}

/**
 * Something carried that is swung instead of following the streamer's arm (see cast/swing.ts), once from start to
 * end. The engine turns an arm around the shoulder only, so the pack has one drawing for each angle in the hand,
 * behind the head and in front of the face, and says when each is on.
 */
export interface WearSwing {
  /** The accessory that has to be on. */
  item: string;
  /** Off while something is held: the same thing where it is carried. */
  hide: string[];
  /** Where the arm is, as [ms, degrees clockwise on screen]; the last one ends the swing. */
  turn: [number, number][];
  /** What is held from when on, as [ms, parts]; nothing before the first one. */
  held: [number, string[]][];
  /**
   * A move of its own, started by a key or a button and never by an arm: beginning, middle and end. The arms follow
   * the streamer as in any clothes until it starts and again when it is over.
   */
  skill?: WearSkill;
}

export interface WearSkill {
  /** Where the beginning, the middle and the end are over in `held` (ms). */
  cuts: [number, number, number];
  /** How long each of the three is played (ms); as it was made when left out. */
  lasts?: [number, number, number];
  /** Held at first instead when the arm was raised, up to its last line. */
  fromOpen?: [number, string[]][];
  /** Held instead from its first line on when the arm will be raised afterwards. */
  toOpen?: [number, string[]][];
  /**
   * The rest of the body: engine parameter → its way, as [ms, value]. `ParamAngle*` only counts while no camera is
   * followed; the streamer's own head is never taken away.
   */
  move?: Record<string, [number, number][]>;
}

export interface PackWear {
  items: WearItem[];
  outfits: WearOutfit[];
}

/** What the user chose; anything left out is the pack's own default. */
export interface WearChoice {
  outfit?: string;
  items?: Record<string, boolean>;
}

export const itemOn = (item: WearItem, choice: WearChoice) => choice.items?.[item.id] ?? item.on !== false;
export const outfitOf = (wear: PackWear, choice: WearChoice) =>
  wear.outfits.find((o) => o.id === choice.outfit) ?? wear.outfits[0];
export const nextOutfit = (wear: PackWear, choice: WearChoice) =>
  wear.outfits[(wear.outfits.indexOf(outfitOf(wear, choice)) + 1) % wear.outfits.length];

/** Whether an accessory can be seen with these clothes. */
export const itemFits = (item: WearItem, outfit: WearOutfit | undefined) => item.parts.some((p) => !outfit?.hide?.includes(p));

/** The choice with an item switched; one that does not go with the clothes stays as it is. */
export function switchItem(wear: PackWear, choice: WearChoice, id: string): WearChoice {
  const item = wear.items.find((i) => i.id === id);
  if (!item || !itemFits(item, outfitOf(wear, choice))) return choice;
  return { ...choice, items: { ...choice.items, [id]: !itemOn(item, choice) } };
}

/** What the clothes swing instead of following an arm, when it is on. */
export function swingOf(wear: PackWear | undefined, choice: WearChoice): WearSwing | undefined {
  const swing = wear && outfitOf(wear, choice)?.swing;
  const item = wear?.items.find((i) => i.id === swing?.item);
  return item && itemOn(item, choice) ? swing : undefined;
}

/**
 * The visibility of every part the clothes touch. `base` holds the parts something else switches (the arm
 * drawings): a swapped part is shown exactly when the one it replaces would be. `held`: see WearSwing.
 */
export function wearProps(wear: PackWear, choice: WearChoice, base: Record<string, boolean> = {}, held: string[] = []): Record<string, boolean> {
  const props = { ...base };
  const outfit = outfitOf(wear, choice);
  // Clothes with a clasped arm of their own but none for this pose: the clasped one, not another outfit's sleeve.
  for (const side of ["L", "R"])
    for (const pose of ["open", "rest"]) {
      const [clasped, posed] = [`arm_${side}`, `arm_${side}_${pose}`];
      if (!props[posed] || !outfit?.swap?.[clasped] || outfit.swap[posed]) continue;
      props[posed] = false;
      props[clasped] = true;
      if (`jacket_torso_sleeve_${side}` in props) props[`jacket_torso_sleeve_${side}`] = true;
    }
  const swaps = wear.outfits.map((o) => ({ swap: o.swap, active: o === outfit }));
  for (const item of wear.items) {
    const needed = wear.items.find((i) => i.id === item.needs);
    const on = itemOn(item, choice) && (!needed || itemOn(needed, choice));
    for (const part of item.parts) props[part] = on;
    swaps.push({ swap: item.swapOff, active: !on });
  }
  for (const { swap } of swaps)
    for (const [part, other] of Object.entries(swap ?? {})) {
      props[part] ??= true;
      props[other] = false;
    }
  for (const { swap, active } of swaps)
    if (active)
      for (const [part, other] of Object.entries(swap ?? {})) {
        props[other] = props[part];
        props[part] = false;
      }
  for (const o of wear.outfits) {
    const { held: main = [], skill } = o.swing ?? {};
    // One that is put away and held again later in the move is an ordinary part, not one of the move's drawings.
    const drawn = [...main, ...(skill?.fromOpen ?? []), ...(skill?.toOpen ?? [])].flatMap(([, parts]) => parts).filter((part) => !o.swing?.hide.includes(part));
    for (const part of [...(o.parts ?? []), ...drawn]) props[part] = false;
    // What only other clothes hide is shown with these.
    for (const part of o.hide ?? []) props[part] ??= true;
    // What a move put away comes back after it, also a part of the face nothing else here switches.
    for (const part of o.swing?.hide ?? []) props[part] ??= true;
  }
  for (const part of outfit?.parts ?? []) props[part] = true;
  for (const part of outfit?.hide ?? []) props[part] = false;
  const swing = held.length ? swingOf(wear, choice) : undefined;
  if (swing) {
    for (const part of swing.hide) props[part] = false;
    for (const part of held) props[part] = true;
  }
  return props;
}

export const WEAR_KEY = "flat2rig.wear";
export type WearChoices = Record<string, WearChoice>;

export function readWear(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): WearChoices {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(WEAR_KEY) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? (saved as WearChoices) : {};
  } catch {
    return {};
  }
}

export function writeWear(choices: WearChoices, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(WEAR_KEY, JSON.stringify(choices));
  } catch {
    /* kept for this run only */
  }
}
