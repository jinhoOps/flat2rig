//! Chloe (클로이), the logo character: a pack compiled into the app (`tools/mascot/build.mjs`) and
//! put into the engine when it is missing or older. Once the user deletes her she stays away until
//! asked back.

#[path = "chloe_files.rs"]
mod files;

pub(super) use files::{ID, VERSION};

use super::{has_engine_package, EngineHost, EngineStatus};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::path::Path;
use std::sync::TryLockError;

/// In the app data folder: the user deleted her.
const REMOVED_FLAG: &str = "chloe-removed";

pub(super) fn pack_files() -> Vec<super::PackFile> {
    files::FILES
        .iter()
        .map(|(path, bytes)| super::PackFile {
            path: (*path).into(),
            base64: STANDARD.encode(bytes),
        })
        .collect()
}

/// Whether the engine folder should get our copy: nothing there, or an older one of ours. A pack of
/// the same name without our version mark is the user's own and is left alone.
fn outdated(dir: &Path) -> bool {
    let manifest = dir.join("src/characters").join(ID).join("pack.json");
    let Ok(bytes) = std::fs::read(manifest) else {
        return !dir.join("public/characters").join(ID).exists();
    };
    serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .and_then(|v| v["flat2rigVersion"].as_u64())
        .is_some_and(|installed| installed < VERSION)
}

impl EngineHost {
    fn chloe_flag(&self) -> std::path::PathBuf {
        self.app_data.join(REMOVED_FLAG)
    }

    /// Records that the user deleted her.
    pub(super) fn forget_chloe(&self) -> Result<(), String> {
        std::fs::create_dir_all(&self.app_data)
            .and_then(|_| std::fs::write(self.chloe_flag(), b""))
            .map_err(|e| format!("설정을 저장할 수 없습니다: {e}"))
    }

    /// Puts her into the engine at `dir` if she belongs there. Returns whether files were written.
    /// Does nothing while another engine operation runs; the next status read tries again.
    pub fn ensure_chloe(&self, dir: &str) -> Result<bool, String> {
        let dir = self.resolve(Some(dir))?;
        if self.chloe_flag().exists() || !has_engine_package(&dir) || !outdated(&dir) {
            return Ok(false);
        }
        // Only probing: `install_pack` takes the lock itself.
        if matches!(self.ops.try_lock(), Err(TryLockError::WouldBlock)) {
            return Ok(false);
        }
        self.install_pack(ID, &pack_files(), Some(&dir.to_string_lossy()))?;
        Ok(true)
    }

    /// 「클로이 다시 넣기」.
    pub fn restore_chloe(&self, install_dir: Option<&str>) -> Result<EngineStatus, String> {
        let dir = self.resolve(install_dir)?;
        let _ = std::fs::remove_file(self.chloe_flag());
        self.install_pack(ID, &pack_files(), Some(&dir.to_string_lossy()))
    }

    /// The status, after giving the engine in that folder our character.
    pub fn status_with_chloe(&self, status: EngineStatus) -> EngineStatus {
        let dir = status.install_dir.clone();
        match self.ensure_chloe(&dir) {
            Ok(true) => self.status(Some(&dir)).unwrap_or(status),
            Ok(false) => status,
            Err(error) => {
                // The engine itself is fine; the list offers to add her again.
                eprintln!("Chloe: {error}");
                status
            }
        }
    }
}
