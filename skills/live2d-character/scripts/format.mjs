// The sheet format, shared by the layout drawing and the check.

export const SCHEMA = 1;

export const BACKGROUNDS = { green: "#00FF00", magenta: "#FF00FF", blue: "#0000FF" };

/** Cells in reading order. A "pair" cell holds the viewer's-left item and the viewer's-right item. */
export const GRIDS = {
  face: {
    cols: 2,
    rows: 5,
    cells: [
      "eyes_open", "lashes_upper",
      "lashes_lower", "brows",
      "eyes_smile", "eyes_closed",
      "mouth_rest", "mouth_smile",
      "mouth_round", "mouth_talk",
    ],
  },
  extra: {
    cols: 2,
    rows: 3,
    cells: ["glasses", "headwear_front", "headwear_back", "ears", "arm_left", "arm_right"],
  },
};

export const PAIRS = ["eyes_open", "lashes_upper", "lashes_lower", "brows", "eyes_smile", "eyes_closed", "ears"];

/** Sheets drawn at the same framing as `front.png`. */
export const FULL = ["body", "hair_front", "hair_back"];
