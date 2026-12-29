/**
 * flat2rig part id → LangCore part id, and the pack id. Built from the public pack format only.
 *
 * The engine picks a part's behaviour from its id prefix. Several flat2rig parts may be composited
 * into one engine layer (`body_inner`, `mouth_closed`, `eye_*_closed`); apart from those deliberate
 * merges, ids are unique (a second claim gets a `_2` suffix).
 */

export type EngineGroup = "hair" | "head" | "face" | "accessory" | "body";

export interface EngineTarget {
  id: string;
  group: EngineGroup;
  /** Parts sharing a merge key are composited into one layer. */
  merge?: "body_inner" | "mouth_closed";
  /** False when no rule matched and the id was only sanitised. */
  known: boolean;
}

/** Where a part sits, used only when the id does not say (side of hair, head vs body accessory). */
export interface PartPlace {
  side: "L" | "R";
  onHead: boolean;
}

/** FNV-1a, enough to keep two different names apart. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0").slice(0, 6);
}

const PACK_PREFIX = "f2r-";
const PACK_ID_MAX = 40;

export function makePackId(name: string): string {
  // A project opened from a pack is already called `f2r-…`; the prefix is added only once.
  const whole = name.normalize("NFC");
  const normal = whole.replace(/^(?:\s*f2r-)+/i, "") || whole;
  const slug = normal
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Letters or digits outside a-z0-9 are lost in the slug, so two names could collide.
  const lossy = !slug || /[^\x00-\x7f]/.test(normal);
  const suffix = lossy ? shortHash(normal) : "";
  const room = PACK_ID_MAX - PACK_PREFIX.length - (suffix ? suffix.length + 1 : 0);
  const head = slug.slice(0, room).replace(/-+$/, "");
  return PACK_PREFIX + [head, suffix].filter(Boolean).join("-");
}

/** A caller-supplied pack id becomes a path segment, so it is restricted the same way. */
export function isValidPackId(id: string): boolean {
  return /^[a-z0-9-]{1,40}$/.test(id);
}

const FIXED: Record<string, [string, EngineGroup]> = {
  face: ["face_base", "head"],
  arm_L: ["arm_L", "body"],
  arm_R: ["arm_R", "body"],
  hair_back_low: ["back_hair_low", "body"],
  hat_back: ["headdress_back", "head"],
  clothes_collar_front: ["collar_front", "accessory"],
  mouth_lip_open: ["mouth_lip_open", "face"],
  face_detail: ["face_detail", "face"],
  nose: ["nose", "face"],
  blush: ["blush", "face"],
  ear_L: ["ear_L", "head"],
  ear_R: ["ear_R", "head"],
  ahoge: ["ahoge", "hair"],
  neck_shadow: ["neck_shadow", "body"],
  collar_back: ["collar_back", "body"],
  mouth_inner: ["mouth_cavity", "face"],
  mouth_tongue: ["mouth_tongue", "face"],
  mouth_teeth: ["mouth_teeth", "face"],
  mouth_pout: ["mouth_pout", "face"],
  clothes: ["jacket_torso", "body"],
  clothes_outer: ["body_outer", "body"],
  clothes_inner: ["body_clothes_inner", "body"],
  clothes_collar: ["collar_main", "body"],
  clothes_acc: ["ribbon_clothes", "body"],
  clothes_bottom: ["skirt_bottom", "body"],
  // Hands and sleeves drawn on one layer (possibly in front of the chin) stay with the body.
  clothes_hands: ["hand_clothes", "body"],
  hands: ["hand_front", "body"],
  other_tail: ["body_tail", "body"],
  other_wings: ["body_wings", "body"],
  skirt: ["skirt_main", "body"],
  ribbon: ["ribbon_main", "body"],
  acc_glasses: ["glasses", "accessory"],
  acc_hairpin: ["headdress_hairpin", "accessory"],
  acc_necklace: ["body_necklace", "body"],
  acc_earwear: ["face_earwear", "face"],
  hat: ["headdress_hat", "accessory"],
};

const EYE_PIECES: Record<string, string> = {
  white: "sclera",
  iris: "iris",
  lower: "lashes_lower",
  upper: "lashes_upper",
  highlight_main: "highlight_main",
  highlight_sub: "highlight_sub",
  starry: "starry",
  closed: "closed",
  crease: "crease",
  // A one-layer eye only has the upper lid slot: it at least follows the blink.
  all: "lashes_upper",
};

const MOUTH_AT_REST = new Set(["mouth_all", "mouth_closed", "mouth_upper", "mouth_lower"]);

const sanitise = (id: string) => id.replace(/[^A-Za-z0-9_]+/g, "_") || "part";

export function engineTarget(partId: string, place: PartPlace): EngineTarget {
  const known = (id: string, group: EngineGroup, merge?: EngineTarget["merge"]): EngineTarget => ({
    id,
    group,
    ...(merge ? { merge } : {}),
    known: true,
  });
  if (partId === "body" || partId === "neck") return known("body_inner", "body", "body_inner");
  if (MOUTH_AT_REST.has(partId)) return known("mouth_closed", "face", "mouth_closed");
  if (partId in FIXED) return known(...FIXED[partId]);
  // Hair clips and held things (See-through `objects`): move with the head or the body.
  if (/^(other_)?objects/.test(partId)) {
    const tail = sanitise(partId.replace(/^other_/, ""));
    return place.onHead ? known(`headdress_${tail}`, "accessory") : known(`body_${tail}`, "body");
  }

  const eye = /^eye([LR])_(white|iris|lower|upper|highlight_main|highlight_sub|starry|closed|crease|all)(_.+)?$/.exec(partId);
  if (eye) return known(`eye_${eye[1]}_${EYE_PIECES[eye[2]]}${eye[3] ?? ""}`, "face");
  const brow = /^brow([LR])(_.+)?$/.exec(partId);
  if (brow) return known(`brow_${brow[1]}${brow[2] ?? ""}`, "face");

  // `hair_back` keeps its name as the role; `hair_back_2`, `hair_back_overlay` are extra strips.
  if (partId === "hair_back") return known("back_hair", "hair");
  if (partId.startsWith("hair_back_")) return known(sanitise(partId), "hair");
  if (partId === "hair" || partId.startsWith("hair_front"))
    return known(`hair_bangs${sanitise(partId.replace(/^hair(_front)?/, "")).replace(/^part$/, "")}`, "hair");
  const side = /^hair_side(?:_([LR]))?(_.+)?$/.exec(partId);
  if (side) return known(`hair_side_${side[1] ?? place.side}${side[2] ?? ""}`, "hair");
  if (partId.startsWith("hair_")) return known(`hair_bangs_${sanitise(partId.slice(5))}`, "hair");
  const strap = /^strap(?:_([LR]))?(_\d+)?$/.exec(partId);
  if (strap) return known(`strap_${strap[1] ?? place.side}${strap[2] ?? ""}`, "body");
  // The engine sways by the start of the name: a hanging earring as `face_*` or `earring_*` stays stiff, and as a
  // strap or ribbon it leaves the head behind. As front hair it keeps to the ear and swings (measured).
  const earring = /^acc_earring(?:_([LR]))?(_\d+)?$/.exec(partId);
  if (earring) return known(`hair_bangs_earring_${earring[1] ?? place.side}${earring[2] ?? ""}`, "hair");

  // Numbered or z-banded variants of a fixed id (`clothes_2`, `face_overlay`, `body_back`).
  const variant = /^(.+?)_((?:overlay|back)(?:_\d+)?|\d+)$/.exec(partId);
  if (variant) {
    const [, base, suffix] = variant;
    if (base === "body" || base === "neck") return known(`body_${base === "neck" ? "neck_" : ""}${suffix}`, "body");
    if (MOUTH_AT_REST.has(base)) return known(`${base}_${suffix}`, "face");
    if (base in FIXED) {
      const [id, group] = FIXED[base];
      return known(`${id}_${suffix}`, group);
    }
  }
  if (partId.startsWith("clothes_")) return known(`body_${sanitise(partId)}`, "body");
  if (partId.startsWith("acc_") || partId.startsWith("accessory") || partId === "hat" || partId.startsWith("hat_")) {
    const tail = sanitise(partId.replace(/^(acc_|accessory_?|hat_?)/, "")).replace(/^part$/, "item");
    return place.onHead ? known(`headdress_${tail}`, "accessory") : known(`body_acc_${tail}`, "body");
  }
  if (partId.startsWith("hands_")) return known(`hand_${sanitise(partId.slice(6))}`, "body");
  return { id: `${place.onHead ? "face" : "body"}_${sanitise(partId)}`, group: place.onHead ? "head" : "body", known: false };
}

/** Appends `_2`, `_3`… so two different layers never share an engine id. */
export function uniqueId(id: string, used: Set<string>): string {
  let out = id;
  for (let n = 2; used.has(out); n++) out = `${id}_${n}`;
  used.add(out);
  return out;
}
