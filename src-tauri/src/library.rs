//! The project library: the app keeps its own projects under `app_local_data_dir()/projects/<id>/`
//! (`project.flat2rig`, `meta.json`, `thumb.png`). Ids are strictly validated, so no name from the
//! webview can reach outside that folder.

use crate::analysis::models::atomic_write_bytes;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::Manager;

const PROJECT_MAX_BYTES: usize = 512 * 1024 * 1024;
const THUMB_MAX_BYTES: usize = 4 * 1024 * 1024;
const PROJECT_FILE: &str = "project.flat2rig";
const META_FILE: &str = "meta.json";
const THUMB_FILE: &str = "thumb.png";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub width: u32,
    pub height: u32,
    pub source: String,
}

/// A list entry: the meta and the thumbnail as base64 PNG.
#[derive(Serialize, Debug)]
pub struct Entry {
    #[serde(flatten)]
    pub meta: Meta,
    pub thumb: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveHeader {
    id: String,
    meta: Meta,
    thumb_len: usize,
}

fn check_id(id: &str) -> Result<(), String> {
    let ok = (8..=32).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    ok.then_some(())
        .ok_or_else(|| "잘못된 프로젝트 ID입니다.".into())
}

fn project_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    check_id(id)?;
    Ok(root.join(id))
}

fn read_meta(dir: &Path, id: &str) -> Option<Meta> {
    let meta: Meta = serde_json::from_slice(&std::fs::read(dir.join(META_FILE)).ok()?).ok()?;
    (meta.id == id).then_some(meta)
}

fn write_meta(dir: &Path, meta: &Meta) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(meta).map_err(|e| e.to_string())?;
    atomic_write_bytes(&dir.join(META_FILE), &json)
}

/// Newest first. A folder without a readable meta or project is left out, never an error.
pub fn list(root: &Path) -> Vec<Entry> {
    let Ok(dirs) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut entries: Vec<Entry> = dirs
        .flatten()
        .filter_map(|d| {
            let id = d.file_name().into_string().ok()?;
            check_id(&id).ok()?;
            let dir = d.path();
            let meta = read_meta(&dir, &id)?;
            if !dir.join(PROJECT_FILE).is_file() {
                return None;
            }
            let thumb = std::fs::read(dir.join(THUMB_FILE))
                .ok()
                .map(|b| STANDARD.encode(b));
            Some(Entry { meta, thumb })
        })
        .collect();
    // ISO 8601 UTC strings sort as time.
    entries.sort_by(|a, b| b.meta.updated_at.cmp(&a.meta.updated_at));
    entries
}

/// Writes project, thumbnail and meta, each through a temporary file. An empty thumbnail keeps
/// the old one; `createdAt` stays what it was at the first save.
pub fn save(
    root: &Path,
    id: &str,
    mut meta: Meta,
    bytes: &[u8],
    thumb: &[u8],
) -> Result<(), String> {
    let dir = project_dir(root, id)?;
    if bytes.is_empty() || bytes.len() > PROJECT_MAX_BYTES || thumb.len() > THUMB_MAX_BYTES {
        return Err("프로젝트가 비었거나 너무 큽니다.".into());
    }
    meta.id = id.to_string();
    if let Some(old) = read_meta(&dir, id) {
        meta.created_at = old.created_at;
    }
    atomic_write_bytes(&dir.join(PROJECT_FILE), bytes)?;
    if !thumb.is_empty() {
        atomic_write_bytes(&dir.join(THUMB_FILE), thumb)?;
    }
    write_meta(&dir, &meta)
}

pub fn load(root: &Path, id: &str) -> Result<Vec<u8>, String> {
    let path = project_dir(root, id)?.join(PROJECT_FILE);
    let size = std::fs::metadata(&path)
        .map_err(|_| "보관함에서 프로젝트를 찾을 수 없습니다.".to_string())?
        .len();
    if size > PROJECT_MAX_BYTES as u64 {
        return Err("프로젝트가 너무 큽니다.".into());
    }
    std::fs::read(path).map_err(|e| e.to_string())
}

pub fn delete(root: &Path, id: &str) -> Result<(), String> {
    let dir = project_dir(root, id)?;
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Changes the name in meta only.
pub fn rename(root: &Path, id: &str, name: &str) -> Result<(), String> {
    let dir = project_dir(root, id)?;
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 200 {
        return Err("이름은 1–200자여야 합니다.".into());
    }
    let mut meta = read_meta(&dir, id).ok_or("보관함에서 프로젝트를 찾을 수 없습니다.")?;
    meta.name = name.to_string();
    write_meta(&dir, &meta)
}

/// `library_save` body: `u32 LE header length | header JSON | thumbnail PNG | project bytes`.
/// Raw bytes, because a JSON number array of a whole project would stall the window on each save.
/// Id, meta, project bytes, thumbnail.
type Frame<'a> = (String, Meta, &'a [u8], &'a [u8]);

fn parse_frame(frame: &[u8]) -> Result<Frame<'_>, String> {
    let bad = || "잘못된 저장 요청입니다.".to_string();
    let len = u32::from_le_bytes(frame.get(..4).ok_or_else(bad)?.try_into().unwrap()) as usize;
    let rest = &frame[4..];
    let header: SaveHeader =
        serde_json::from_slice(rest.get(..len).ok_or_else(bad)?).map_err(|_| bad())?;
    let rest = &rest[len..];
    if header.thumb_len > rest.len() {
        return Err(bad());
    }
    let (thumb, bytes) = rest.split_at(header.thumb_len);
    Ok((header.id, header.meta, bytes, thumb))
}

fn root_of(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    // Smoke runs and benches must never write into the user's own library.
    if std::env::var_os("FLAT2RIG_HEADLESS_SMOKE").is_some() {
        let dir = std::env::var_os("FLAT2RIG_HEADLESS_SAVE_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::temp_dir().join("flat2rig-smoke"));
        return Ok(dir.join("projects"));
    }
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("projects"))
}

async fn blocking<T: Send + 'static>(
    run: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(run)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn library_list(app: tauri::AppHandle) -> Result<Vec<Entry>, String> {
    let root = root_of(&app)?;
    blocking(move || Ok(list(&root))).await
}

#[tauri::command]
pub async fn library_save(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let root = root_of(&app)?;
    let frame = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        // The postMessage fallback of the IPC sends bytes as a JSON array.
        tauri::ipc::InvokeBody::Json(value) => {
            serde_json::from_value(value.clone()).map_err(|e| e.to_string())?
        }
    };
    blocking(move || {
        let (id, meta, bytes, thumb) = parse_frame(&frame)?;
        save(&root, &id, meta, bytes, thumb)
    })
    .await
}

#[tauri::command]
pub async fn library_load(
    app: tauri::AppHandle,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let root = root_of(&app)?;
    blocking(move || load(&root, &id).map(tauri::ipc::Response::new)).await
}

#[tauri::command]
pub async fn library_delete(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let root = root_of(&app)?;
    blocking(move || delete(&root, &id)).await
}

#[tauri::command]
pub async fn library_rename(app: tauri::AppHandle, id: String, name: String) -> Result<(), String> {
    let root = root_of(&app)?;
    blocking(move || rename(&root, &id, &name)).await
}

/// Opens the library folder in the file manager.
#[tauri::command]
pub async fn library_reveal(app: tauri::AppHandle) -> Result<(), String> {
    let root = root_of(&app)?;
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let program = if cfg!(windows) {
        "explorer"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(program)
        .arg(&root)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(id: &str, name: &str, updated: &str) -> Meta {
        Meta {
            id: id.into(),
            name: name.into(),
            created_at: updated.into(),
            updated_at: updated.into(),
            width: 10,
            height: 20,
            source: "psd".into(),
        }
    }

    #[test]
    fn ids_cannot_leave_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        for id in [
            "..",
            "../abcdefgh",
            "abcd/efgh",
            "abcd\\efgh",
            "ABCDEFGH",
            "short",
            "",
            "abcdefgh.",
            &"a".repeat(33),
        ] {
            assert!(check_id(id).is_err(), "{id}");
            assert!(delete(dir.path(), id).is_err());
            assert!(load(dir.path(), id).is_err());
            assert!(save(dir.path(), id, meta(id, "n", "t"), b"x", b"").is_err());
        }
        assert!(check_id("abc123def456").is_ok());
    }

    #[test]
    fn save_list_load_rename_delete() {
        let dir = tempfile::tempdir().unwrap();
        let (root, id) = (dir.path(), "abc123def456");
        save(root, id, meta(id, "하나", "2026-01-01"), b"one", b"png").unwrap();
        save(root, id, meta(id, "하나", "2026-01-02"), b"two", b"").unwrap();
        let listed = list(root);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].meta.created_at, "2026-01-01");
        assert_eq!(listed[0].meta.updated_at, "2026-01-02");
        assert_eq!(listed[0].thumb, Some(STANDARD.encode(b"png")));
        assert_eq!(load(root, id).unwrap(), b"two");
        rename(root, id, " 둘 ").unwrap();
        assert_eq!(list(root)[0].meta.name, "둘");
        assert!(rename(root, id, "  ").is_err());
        delete(root, id).unwrap();
        delete(root, id).unwrap();
        assert!(list(root).is_empty());
    }

    #[test]
    fn broken_folders_are_skipped_and_the_newest_comes_first() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for (id, at) in [("older000", "2026-01-01"), ("newer000", "2026-02-01")] {
            save(root, id, meta(id, id, at), b"x", b"").unwrap();
        }
        std::fs::create_dir_all(root.join("nometa00")).unwrap();
        std::fs::create_dir_all(root.join("badjson0")).unwrap();
        std::fs::write(root.join("badjson0").join(META_FILE), b"{").unwrap();
        save(
            root,
            "noproj00",
            meta("noproj00", "n", "2026-03-01"),
            b"x",
            b"",
        )
        .unwrap();
        std::fs::remove_file(root.join("noproj00").join(PROJECT_FILE)).unwrap();
        let ids: Vec<_> = list(root).into_iter().map(|e| e.meta.id).collect();
        assert_eq!(ids, ["newer000", "older000"]);
        assert!(list(&root.join("missing")).is_empty());
    }

    #[test]
    fn save_frame_splits_header_thumbnail_and_project() {
        let header = serde_json::json!({ "id": "abc123def456", "meta": meta("abc123def456", "이름", "t"), "thumbLen": 3 });
        let header = serde_json::to_vec(&header).unwrap();
        let mut frame = (header.len() as u32).to_le_bytes().to_vec();
        frame.extend(&header);
        frame.extend(b"pngPROJECT");
        let (id, meta, bytes, thumb) = parse_frame(&frame).unwrap();
        assert_eq!((id.as_str(), meta.name.as_str()), ("abc123def456", "이름"));
        assert_eq!((thumb, bytes), (&b"png"[..], &b"PROJECT"[..]));
        assert!(parse_frame(&frame[..3]).is_err());
        assert!(parse_frame(&[255, 255, 255, 255, 0]).is_err());
    }
}
