//! Manager for LangCore Live2D Studio, an external AGPL-3.0 program that the user downloads
//! from GitHub after explicit consent. flat2rig never bundles, patches or redistributes it: it
//! installs the pinned commit, runs it as a separate process bound to loopback, writes `f2r-`
//! character packs into it and relays its agent HTTP API.

mod chloe;
mod install;
mod link;
mod pack;
mod process;
mod relay;
mod stage;
#[cfg(test)]
mod tests;

pub use pack::{CharacterSources, PackFile, PackPreview, PackSummary};
pub use process::ToolInfo;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};
use tauri::Manager;

pub const PINNED_COMMIT: &str = "51470564a6ac89043e51c69b62cb7f3486311e92";
pub const ENGINE_PACKAGE_NAME: &str = "langcore-live2d-studio";
pub const SOURCE_URL: &str = "https://github.com/Misakago/langcore-live2d-studio";
pub const MARKER_FILE: &str = "flat2rig-engine.json";
const FIRST_PORT: u16 = 17431;
const PORT_ATTEMPTS: u16 = 20;
/// For measurements on a developer's PC: another first port keeps a test build off the real engine's.
const PORT_VAR: &str = "FLAT2RIG_ENGINE_PORT";

pub(crate) fn first_port() -> u16 {
    std::env::var(PORT_VAR)
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|p| *p >= 1024 && *p <= u16::MAX - PORT_ATTEMPTS)
        .unwrap_or(FIRST_PORT)
}
const START_TIMEOUT: Duration = Duration::from_secs(90);
/// How long closing the app waits for an install to clean up.
const SHUTDOWN_WAIT: Duration = Duration::from_secs(20);

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EngineState {
    NotInstalled,
    Incomplete,
    Installed,
    Running,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LicenseInfo {
    pub code: &'static str,
    pub characters: &'static str,
    pub source_url: &'static str,
}

const LICENSE_INFO: LicenseInfo = LicenseInfo {
    code: "AGPL-3.0",
    characters: "기본 캐릭터는 대부분 CC BY-NC-ND 4.0 (비상업)",
    source_url: SOURCE_URL,
};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub state: EngineState,
    pub install_dir: String,
    pub installed_commit: Option<String>,
    pub pinned_commit: &'static str,
    /// True when the folder carries our marker (only then can `engine_uninstall` delete it).
    pub managed: bool,
    pub node: ToolInfo,
    pub npm: ToolInfo,
    pub port: Option<u16>,
    pub base_url: Option<String>,
    pub license: LicenseInfo,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct Marker {
    tool: String,
    schema: u32,
    commit: String,
    installed_at_unix: u64,
}

fn is_commit_sha(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn read_marker(dir: &Path) -> Option<Marker> {
    let path = dir.join(MARKER_FILE);
    if !std::fs::symlink_metadata(&path).ok()?.is_file() {
        return None;
    }
    let marker: Marker = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    (marker.tool == "flat2rig" && marker.schema == 1 && is_commit_sha(&marker.commit))
        .then_some(marker)
}

fn write_marker(dir: &Path, commit: &str) -> Result<(), String> {
    let marker = Marker {
        tool: "flat2rig".into(),
        schema: 1,
        commit: commit.into(),
        installed_at_unix: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    };
    let bytes = serde_json::to_vec_pretty(&marker).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(MARKER_FILE), bytes)
        .map_err(|e| format!("엔진 설치 표시 파일을 쓸 수 없습니다: {e}"))
}

fn has_engine_package(dir: &Path) -> bool {
    std::fs::read(dir.join("package.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .is_some_and(|v| v["name"] == ENGINE_PACKAGE_NAME)
}

/// What is on disk (never `Running`).
fn inspect(dir: &Path) -> EngineState {
    let package = has_engine_package(dir);
    if package
        && dir.join("node_modules/vite/bin/vite.js").is_file()
        && dir.join("config/vite.config.ts").is_file()
    {
        EngineState::Installed
    } else if package || read_marker(dir).is_some() {
        EngineState::Incomplete
    } else {
        EngineState::NotInstalled
    }
}

/// Absolute, without `..`, and not a drive root.
fn validate_dir(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("엔진 폴더 경로가 비어 있습니다.".into());
    }
    let path = PathBuf::from(trimmed);
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("엔진 폴더 경로에 상위 디렉터리 이동(..)을 포함할 수 없습니다.".into());
    }
    if !path.is_absolute() {
        return Err("엔진 폴더 경로는 절대 경로여야 합니다.".into());
    }
    if path.parent().is_none() {
        return Err("드라이브 최상위 폴더는 엔진 폴더로 쓸 수 없습니다.".into());
    }
    Ok(path)
}

/// The same folder, even when spelled differently (letter case, short names).
fn same_dir(a: &Path, b: &Path) -> bool {
    a == b
        || matches!(
            (std::fs::canonicalize(a), std::fs::canonicalize(b)),
            (Ok(a), Ok(b)) if a == b
        )
}

/// Folders that deleting an engine must never reach.
struct Protected {
    /// Refused when the target is one of these or contains one.
    keep: Vec<PathBuf>,
    /// Refused when the target is inside one of these.
    inside: Vec<PathBuf>,
}

impl Protected {
    fn system(app_data: &Path) -> Self {
        let mut keep = vec![app_data.to_path_buf()];
        for var in ["USERPROFILE", "HOME"] {
            if let Some(home) = std::env::var_os(var) {
                keep.push(PathBuf::from(home));
            }
        }
        let mut inside = Vec::new();
        if let Some(dir) = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf))
        {
            keep.push(dir.clone());
            inside.push(dir);
        }
        Self { keep, inside }
    }
}

/// The uninstall guard: a real folder carrying our marker, away from roots, home and the app.
fn check_removable(dir: &Path, protected: &Protected) -> Result<PathBuf, String> {
    let meta = std::fs::symlink_metadata(dir)
        .map_err(|_| format!("엔진 폴더를 찾을 수 없습니다: {}", dir.display()))?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err("링크이거나 폴더가 아닌 경로는 삭제하지 않습니다.".into());
    }
    let real = std::fs::canonicalize(dir).map_err(|e| e.to_string())?;
    let canon = |p: &PathBuf| std::fs::canonicalize(p).ok();
    if real.parent().is_none()
        || protected
            .keep
            .iter()
            .filter_map(canon)
            .any(|p| p.starts_with(&real))
        || protected
            .inside
            .iter()
            .filter_map(canon)
            .any(|p| real.starts_with(p))
    {
        return Err(format!(
            "드라이브, 사용자 폴더 또는 앱 폴더는 삭제하지 않습니다: {}",
            dir.display()
        ));
    }
    if read_marker(&real).is_none() {
        return Err(
            "flat2rig가 설치한 표시(flat2rig-engine.json)가 없어 삭제하지 않습니다. 직접 받은 폴더는 직접 지워 주세요."
                .into(),
        );
    }
    Ok(real)
}

/// Deletes the folder contents with the marker last, so a partial failure can be retried.
fn remove_managed_dir(dir: &Path) -> Result<(), String> {
    let fail = |p: &Path, e: std::io::Error| format!("삭제할 수 없습니다({}): {e}", p.display());
    for entry in std::fs::read_dir(dir).map_err(|e| fail(dir, e))? {
        let entry = entry.map_err(|e| fail(dir, e))?;
        if entry.file_name() == MARKER_FILE {
            continue;
        }
        let path = entry.path();
        let kind = entry.file_type().map_err(|e| fail(&path, e))?;
        // `remove_dir_all` removes links and junctions themselves, never their targets.
        let removed = if kind.is_dir() || (kind.is_symlink() && path.is_dir()) {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
        removed.map_err(|e| fail(&path, e))?;
    }
    std::fs::remove_file(dir.join(MARKER_FILE)).map_err(|e| fail(dir, e))?;
    std::fs::remove_dir(dir).map_err(|e| fail(dir, e))
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Lock order: `installing` → `ops` → `running`.
pub struct EngineHost {
    app_data: PathBuf,
    running: Mutex<Option<process::Running>>,
    /// Serialises start, stop, pack writes and uninstall.
    ops: Mutex<()>,
    installing: Mutex<()>,
    cancels: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    shutting_down: AtomicBool,
}

impl EngineHost {
    /// Address of the engine once it answers.
    pub(crate) fn ready_base_url(&self) -> Option<String> {
        self.link("studio", None).ok()
    }

    pub fn new(app_data: PathBuf) -> Self {
        Self {
            app_data,
            running: Mutex::new(None),
            ops: Mutex::new(()),
            installing: Mutex::new(()),
            cancels: Mutex::new(HashMap::new()),
            shutting_down: AtomicBool::new(false),
        }
    }

    pub fn default_dir(&self) -> PathBuf {
        self.app_data
            .join("engines")
            .join(format!("langcore-{}", &PINNED_COMMIT[..7]))
    }

    /// The given folder, else the running engine's folder, else the default one.
    fn resolve(&self, install_dir: Option<&str>) -> Result<PathBuf, String> {
        match install_dir {
            Some(raw) if !raw.trim().is_empty() => validate_dir(raw),
            _ => Ok(self
                .running_info()
                .map(|(dir, _, _)| dir)
                .unwrap_or_else(|| self.default_dir())),
        }
    }

    /// `(folder, port, ready)` of the engine we started, dropping it if it has exited.
    fn running_info(&self) -> Option<(PathBuf, u16, bool)> {
        let mut slot = lock(&self.running);
        if slot.as_mut().is_some_and(|r| r.exited()) {
            *slot = None;
        }
        slot.as_ref().map(|r| (r.dir.clone(), r.port, r.ready))
    }

    pub fn status(&self, install_dir: Option<&str>) -> Result<EngineStatus, String> {
        let dir = self.resolve(install_dir)?;
        let marker = read_marker(&dir);
        let port = self
            .running_info()
            .filter(|(d, _, ready)| *ready && same_dir(d, &dir))
            .map(|(_, port, _)| port);
        let (node, npm) = process::tool_versions();
        Ok(EngineStatus {
            state: if port.is_some() {
                EngineState::Running
            } else {
                inspect(&dir)
            },
            install_dir: dir.to_string_lossy().into_owned(),
            managed: marker.is_some(),
            installed_commit: marker.map(|m| m.commit),
            pinned_commit: PINNED_COMMIT,
            node,
            npm,
            port,
            base_url: port.map(process::base_url),
            license: LICENSE_INFO,
        })
    }

    pub fn start(&self, install_dir: Option<&str>) -> Result<EngineStatus, String> {
        let dir = self.resolve(install_dir)?;
        {
            let _ops = lock(&self.ops);
            self.start_locked(&dir, START_TIMEOUT)?;
        }
        self.status(Some(&dir.to_string_lossy()))
    }

    fn stop_locked(&self) {
        // Dropping the entry kills the whole process tree.
        let running = lock(&self.running).take();
        drop(running);
    }

    pub fn stop(&self) -> Result<EngineStatus, String> {
        let dir = self.resolve(None)?;
        {
            let _ops = lock(&self.ops);
            self.stop_locked();
        }
        self.status(Some(&dir.to_string_lossy()))
    }

    /// App exit: no lock that a running command may hold for long.
    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        for flag in lock(&self.cancels).values() {
            flag.store(true, Ordering::SeqCst);
        }
        self.stop_locked();
        // A cancelled install still has to delete its download before the process ends.
        let deadline = Instant::now() + SHUTDOWN_WAIT;
        while matches!(self.installing.try_lock(), Err(TryLockError::WouldBlock))
            && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    fn register_job(&self, job: u64) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(self.shutting_down.load(Ordering::SeqCst)));
        lock(&self.cancels).insert(job, flag.clone());
        flag
    }

    fn finish_job(&self, job: u64) {
        lock(&self.cancels).remove(&job);
    }

    pub fn cancel(&self, job: u64) {
        if let Some(flag) = lock(&self.cancels).get(&job) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    pub fn uninstall(&self, install_dir: Option<&str>) -> Result<EngineStatus, String> {
        let dir = match install_dir {
            Some(raw) if !raw.trim().is_empty() => validate_dir(raw)?,
            // Never implicitly delete whatever happens to be running.
            _ => self.default_dir(),
        };
        {
            let _installing = self
                .installing
                .try_lock()
                .map_err(|_| "엔진을 설치하는 중에는 삭제할 수 없습니다.".to_string())?;
            let _ops = lock(&self.ops);
            if dir.exists() {
                let real = check_removable(&dir, &Protected::system(&self.app_data))?;
                if self
                    .running_info()
                    .is_some_and(|(d, _, _)| same_dir(&d, &dir))
                {
                    self.stop_locked();
                }
                remove_managed_dir(&real)?;
            }
        }
        self.status(Some(&dir.to_string_lossy()))
    }
}

/// Registers the managed state and stops the engine when the app exits.
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("engine-host")
        .setup(|app, _| {
            app.manage(EngineHost::new(app.path().app_local_data_dir()?));
            // Off the setup path: the folder can be large and the app should open at once.
            let handle = app.clone();
            std::thread::spawn(move || {
                let host = handle.state::<EngineHost>();
                host.clean_leftovers(&host.default_dir());
            });
            Ok(())
        })
        .on_event(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<EngineHost>().shutdown();
            }
        })
        .build()
}

async fn blocking<T: Send + 'static>(
    app: tauri::AppHandle,
    f: impl FnOnce(&tauri::AppHandle, &EngineHost) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || f(&app, &app.state::<EngineHost>()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn engine_status(
    app: tauri::AppHandle,
    install_dir: Option<String>,
) -> Result<EngineStatus, String> {
    blocking(app, move |_, host| {
        let status = host.status(install_dir.as_deref())?;
        Ok(host.status_with_chloe(status))
    })
    .await
}

#[tauri::command]
pub async fn engine_install(
    app: tauri::AppHandle,
    install_dir: Option<String>,
    accepted_license: bool,
    job_id: u64,
) -> Result<EngineStatus, String> {
    let flag = app.state::<EngineHost>().register_job(job_id);
    blocking(app, move |app, host| {
        let result = host.install(
            install_dir.as_deref(),
            accepted_license,
            &flag,
            &|step, done, total| crate::emit_progress(app, job_id, step, done, total),
        );
        host.finish_job(job_id);
        result.map(|status| host.status_with_chloe(status))
    })
    .await
}

#[tauri::command]
pub async fn engine_cancel(app: tauri::AppHandle, job_id: u64) {
    app.state::<EngineHost>().cancel(job_id);
}

#[tauri::command]
pub async fn engine_start(
    app: tauri::AppHandle,
    install_dir: Option<String>,
) -> Result<EngineStatus, String> {
    blocking(app, move |_, host| host.start(install_dir.as_deref())).await
}

#[tauri::command]
pub async fn engine_stop(app: tauri::AppHandle) -> Result<EngineStatus, String> {
    blocking(app, |_, host| host.stop()).await
}

#[tauri::command]
pub async fn engine_uninstall(
    app: tauri::AppHandle,
    install_dir: Option<String>,
) -> Result<EngineStatus, String> {
    blocking(app, move |_, host| host.uninstall(install_dir.as_deref())).await
}

#[tauri::command]
pub async fn engine_install_pack(
    app: tauri::AppHandle,
    pack_id: String,
    files: Vec<PackFile>,
    install_dir: Option<String>,
) -> Result<EngineStatus, String> {
    blocking(app, move |_, host| {
        host.install_pack(&pack_id, &files, install_dir.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn engine_remove_pack(
    app: tauri::AppHandle,
    pack_id: String,
    install_dir: Option<String>,
) -> Result<EngineStatus, String> {
    blocking(app, move |_, host| {
        host.remove_pack(&pack_id, install_dir.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn engine_restore_chloe(
    app: tauri::AppHandle,
    install_dir: Option<String>,
) -> Result<EngineStatus, String> {
    blocking(app, move |_, host| {
        host.restore_chloe(install_dir.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn engine_list_packs(
    app: tauri::AppHandle,
    install_dir: Option<String>,
) -> Result<Vec<PackSummary>, String> {
    blocking(app, move |_, host| host.list_packs(install_dir.as_deref())).await
}

#[tauri::command]
pub async fn engine_import_packs(
    app: tauri::AppHandle,
    folder: String,
    install_dir: Option<String>,
) -> Result<Vec<String>, String> {
    blocking(app, move |_, host| {
        host.import_packs(&folder, install_dir.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn engine_character_sources(
    app: tauri::AppHandle,
    folder: String,
) -> Result<CharacterSources, String> {
    blocking(app, move |_, host| host.character_sources(&folder)).await
}

/// Opens one of a few fixed pages in the default browser.
#[tauri::command]
pub async fn engine_open_link(
    app: tauri::AppHandle,
    target: String,
    anchor: Option<String>,
) -> Result<(), String> {
    blocking(app, move |_, host| {
        host.open_link(&target, anchor.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn engine_agent_status(app: tauri::AppHandle) -> Result<Value, String> {
    blocking(app, |_, host| host.agent(relay::Endpoint::Status, None)).await
}

#[tauri::command]
pub async fn engine_agent_state(app: tauri::AppHandle, body: Value) -> Result<Value, String> {
    blocking(app, move |_, host| {
        host.agent(relay::Endpoint::State, Some(&body))
    })
    .await
}

#[tauri::command]
pub async fn engine_agent_perform(app: tauri::AppHandle, body: Value) -> Result<Value, String> {
    blocking(app, move |_, host| {
        host.agent(relay::Endpoint::Perform, Some(&body))
    })
    .await
}

#[tauri::command]
pub async fn engine_agent_interrupt(app: tauri::AppHandle, body: Value) -> Result<Value, String> {
    blocking(app, move |_, host| {
        host.agent(relay::Endpoint::Interrupt, Some(&body))
    })
    .await
}

/// The engine's webcam/OBS/iPhone bridges, for the broadcast screen.
#[tauri::command]
pub async fn engine_bridge(
    app: tauri::AppHandle,
    target: String,
    body: Option<Value>,
) -> Result<Value, String> {
    let endpoint = match target.as_str() {
        "obs-status" => relay::Endpoint::ObsStatus,
        "iphone-status" => relay::Endpoint::IphoneStatus,
        "iphone-connect" => relay::Endpoint::IphoneConnect,
        "iphone-disconnect" => relay::Endpoint::IphoneDisconnect,
        "iphone-control" => relay::Endpoint::IphoneControl,
        _ => return Err("알 수 없는 요청입니다.".into()),
    };
    let body = match endpoint {
        relay::Endpoint::IphoneConnect => Some(body.ok_or("iPhone 주소가 없습니다.")?),
        relay::Endpoint::IphoneControl => Some(body.ok_or("캐릭터가 없습니다.")?),
        relay::Endpoint::IphoneDisconnect => Some(Value::Object(Default::default())),
        _ => None,
    };
    blocking(app, move |_, host| host.agent(endpoint, body.as_ref())).await
}

/// Avatar and rig of an installed pack, readable while the engine is off.
#[tauri::command]
pub async fn engine_pack_preview(
    app: tauri::AppHandle,
    pack_id: String,
    install_dir: Option<String>,
) -> Result<PackPreview, String> {
    blocking(app, move |_, host| {
        host.pack_preview(&pack_id, install_dir.as_deref())
    })
    .await
}
