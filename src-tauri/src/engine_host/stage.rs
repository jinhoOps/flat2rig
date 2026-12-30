//! Our own page around the engine's (`stage/`), for characters that bring a scene. It is put next to the characters in
//! the engine's `public` folder, with a configuration that adds it to the engine's own (`.flat2rig/vite.config.mjs`).
//! No file of the engine is changed, and without such a character it is started exactly as before.

use std::path::Path;

const FILES: [(&str, &str); 4] = [
    ("public/f2r/index.html", include_str!("stage/index.html")),
    ("public/f2r/stage.js", include_str!("stage/stage.js")),
    ("public/f2r/scene.js", include_str!("stage/scene.js")),
    (CONFIG, include_str!("stage/vite.config.mjs")),
];
const CONFIG: &str = ".flat2rig/vite.config.mjs";
const ENGINE_CONFIG: &str = "config/vite.config.ts";

/// The configuration to start the engine at `dir` with. Files are written when missing or from another version; when
/// that fails only the scenes are missing, so the engine still starts.
pub(super) fn config(dir: &Path) -> &'static str {
    if !super::pack::any_scene(dir) {
        return ENGINE_CONFIG;
    }
    let written = FILES.iter().try_for_each(|(name, text)| {
        let path = dir.join(name);
        if std::fs::read(&path).is_ok_and(|now| now == text.as_bytes()) {
            return Ok(());
        }
        std::fs::create_dir_all(path.parent().unwrap_or(dir))?;
        std::fs::write(path, text)
    });
    match written {
        Ok(()) => CONFIG,
        Err(error) => {
            eprintln!("flat2rig: stage page not written: {error}");
            ENGINE_CONFIG
        }
    }
}
