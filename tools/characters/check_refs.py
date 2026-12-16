"""Does every sheet the Rritteang part builds read exist under ref/ritteang? Names come from char_parts and the configs.

    python tools/characters/check_refs.py [ref folder]      (default: ref/ritteang under the repo root)
"""

import sys
from pathlib import Path

import build
import char_parts

HERE = Path(__file__).resolve().parent
root = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parents[1] / "ref" / "ritteang"
missing, configs = [], 0
for path in sorted((HERE / "config").glob("*.json")):
    cfg = build.load_config(path)
    if cfg.get("builder") != "parts" or "hairSheets" in cfg:
        continue
    configs += 1
    names = char_parts.SHEETS + char_parts.EXTRA_SHEETS
    names += [cfg[k]["file"] for k in ("smile", "lower", "glassesFile", "openMouth") if k in cfg]
    if "openMouth" not in cfg:
        names.append("no-use/mouth_teeth")
    if "glassesFile" not in cfg:
        names.append(cfg["glassesSheet"])
    missing += [f"{path.name}: {n}" for n in names if not any(root.glob(f"{n}.*"))]
print("\n".join(missing) or f"all sheets of {configs} configs found in {root}")
sys.exit(bool(missing) or not configs)
