//! Desktop application auto-update checking, signature verification, and installer staging.
//!
//! Uses `tauri-plugin-updater` with the trusted minisign public key in `tauri.conf.json`, plus
//! an optional read-only GitHub Releases fallback notice (never installs unsigned binaries).

use semver::Version;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const DEFAULT_UPDATE_ENDPOINT: &str =
    "https://github.com/jinhoOps/flat2rig/releases/latest/download/latest.json";
pub const GITHUB_RELEASES_API: &str =
    "https://api.github.com/repos/jinhoOps/flat2rig/releases/latest";
pub const GITHUB_RELEASES_PAGE: &str = "https://github.com/jinhoOps/flat2rig/releases";

/// A server that sends nothing for this long counts as gone. It limits silence, not the whole
/// download, so a slow connection still finishes.
const STALL_TIMEOUT: Duration = Duration::from_secs(30);

/// The version whose installer was started last. The app exits when the installer starts, so only
/// the next start can tell that it was declined or blocked.
const ATTEMPT_FILE: &str = "update-attempt.txt";

pub struct PendingUpdate(pub Mutex<Option<Update>>);

impl Default for PendingUpdate {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub status: String,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub date: Option<String>,
    pub notes: Option<String>,
    pub signed: bool,
    pub endpoint_used: String,
    pub release_url: String,
    pub message: String,
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum UpdateDownloadEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        downloaded: u64,
        content_length: Option<u64>,
    },
    Finished,
}

/// Parses semantic versions tolerating a leading `v`/`V` prefix.
pub fn parse_semver_tag(raw: &str) -> Option<Version> {
    let trimmed = raw.trim();
    let no_v = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    Version::parse(no_v).ok()
}

/// Returns true iff `candidate` is strictly newer than `current` under SemVer rules.
pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    match (parse_semver_tag(current), parse_semver_tag(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

/// Validates user-supplied custom update manifest URLs (`https://` or local loopback dev server).
pub fn normalize_endpoint_url(custom_endpoint: Option<&str>) -> Result<String, String> {
    let Some(raw) = custom_endpoint.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(DEFAULT_UPDATE_ENDPOINT.to_string());
    };
    let parsed = tauri::Url::parse(raw).map_err(|e| format!("업데이트 URL 형식 오류: {e}"))?;
    let host = parsed.host_str().unwrap_or_default();
    let is_loopback = matches!(host, "127.0.0.1" | "localhost" | "::1");
    if parsed.scheme() == "https" || (parsed.scheme() == "http" && is_loopback) {
        Ok(parsed.to_string())
    } else {
        Err("보안상 https:// 업데이트 엔드포인트만 허용됩니다.".into())
    }
}

#[derive(Debug, Deserialize)]
struct GithubLatestRelease {
    tag_name: Option<String>,
    html_url: Option<String>,
    published_at: Option<String>,
    body: Option<String>,
}

fn fetch_github_release_fallback() -> Result<GithubLatestRelease, String> {
    let mut resp = ureq::get(GITHUB_RELEASES_API)
        .header("User-Agent", "flat2rig-updater")
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("{e}"))?;
    let body = resp
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("{e}"))?;
    serde_json::from_str::<GithubLatestRelease>(&body).map_err(|e| format!("{e}"))
}

#[tauri::command]
pub fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

fn give_up_on_silence(client: reqwest::ClientBuilder, limit: Duration) -> reqwest::ClientBuilder {
    client.connect_timeout(limit).read_timeout(limit)
}

fn attempt_path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join(ATTEMPT_FILE))
}

/// Forgets the noted attempt; returns its version if that is still newer than the running one.
fn take_attempt(path: &Path, current: &str) -> Option<String> {
    let wanted = std::fs::read_to_string(path).ok()?;
    let _ = std::fs::remove_file(path);
    let wanted = wanted.trim();
    is_newer_version(current, wanted).then(|| wanted.to_string())
}

/// The version that the last update should have installed but did not. Told once.
#[tauri::command]
pub fn take_failed_update(app: AppHandle) -> Option<String> {
    take_attempt(
        &attempt_path(&app)?,
        &app.package_info().version.to_string(),
    )
}

fn install_error(e: tauri_plugin_updater::Error) -> String {
    match &e {
        tauri_plugin_updater::Error::Reqwest(net) if net.is_timeout() => format!(
            "서버가 {}초 넘게 응답하지 않아 다운로드를 멈췄습니다. 인터넷 연결을 확인한 뒤 다시 눌러 주세요.",
            STALL_TIMEOUT.as_secs()
        ),
        _ => format!("새 버전을 받거나 설치하지 못했습니다. 잠시 뒤 다시 해 보거나 다운로드 페이지에서 직접 받아 주세요. ({e})"),
    }
}

#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
    custom_endpoint: Option<String>,
) -> Result<UpdateCheckResult, String> {
    let current_version = app.package_info().version.to_string();
    let endpoint = normalize_endpoint_url(custom_endpoint.as_deref())?;
    let is_default_repo = endpoint == DEFAULT_UPDATE_ENDPOINT;

    let parsed_url = tauri::Url::parse(&endpoint).map_err(|e| format!("URL 파싱 실패: {e}"))?;
    let updater_res = app
        .updater_builder()
        .endpoints(vec![parsed_url])
        .map_err(|e| format!("업데이터 설정 실패: {e}"))?
        .configure_client(|client| give_up_on_silence(client, STALL_TIMEOUT))
        .build()
        .map_err(|e| format!("업데이터 초기화 실패: {e}"))?
        .check()
        .await;

    match updater_res {
        Ok(Some(update)) => {
            let latest = update.version.clone();
            let date = update.date.map(|d| d.to_string());
            let notes = update.body.clone();
            *pending
                .0
                .lock()
                .map_err(|_| "Updater lock poisoned".to_string())? = Some(update);
            Ok(UpdateCheckResult {
                status: "available".into(),
                current_version,
                latest_version: Some(latest.clone()),
                date,
                notes,
                signed: true,
                endpoint_used: endpoint,
                release_url: GITHUB_RELEASES_PAGE.into(),
                message: format!("v{latest}을 바로 설치할 수 있습니다."),
            })
        }
        Ok(None) => {
            if let Ok(mut guard) = pending.0.lock() {
                *guard = None;
            }
            Ok(UpdateCheckResult {
                status: "up-to-date".into(),
                current_version: current_version.clone(),
                latest_version: Some(current_version.clone()),
                date: None,
                notes: None,
                signed: true,
                endpoint_used: endpoint,
                release_url: GITHUB_RELEASES_PAGE.into(),
                message: "새로 나온 버전이 없습니다.".to_string(),
            })
        }
        Err(updater_err) => {
            if let Ok(mut guard) = pending.0.lock() {
                *guard = None;
            }
            if is_default_repo {
                let gh = tauri::async_runtime::spawn_blocking(fetch_github_release_fallback)
                    .await
                    .ok()
                    .and_then(|r| r.ok());
                if let Some(rel) = gh {
                    if let Some(tag) = rel.tag_name {
                        let release_url = rel
                            .html_url
                            .unwrap_or_else(|| GITHUB_RELEASES_PAGE.to_string());
                        if is_newer_version(&current_version, &tag) {
                            let clean_latest =
                                parse_semver_tag(&tag).map(|v| v.to_string()).unwrap_or(tag);
                            return Ok(UpdateCheckResult {
                                status: "unsigned-release".into(),
                                current_version,
                                latest_version: Some(clean_latest.clone()),
                                date: rel.published_at,
                                notes: rel.body,
                                signed: false,
                                endpoint_used: endpoint,
                                release_url,
                                message: format!(
                                    "v{clean_latest}은 앱에서 바로 설치할 수 없습니다. 다운로드 페이지에서 설치 파일을 받아 실행해 주세요."
                                ),
                            });
                        }
                        return Ok(UpdateCheckResult {
                            status: "up-to-date".into(),
                            current_version: current_version.clone(),
                            latest_version: Some(current_version.clone()),
                            date: rel.published_at,
                            notes: None,
                            signed: false,
                            endpoint_used: endpoint,
                            release_url,
                            message: "새로 나온 버전이 없습니다.".to_string(),
                        });
                    }
                }
            }

            Ok(UpdateCheckResult {
                status: "unavailable".into(),
                current_version,
                latest_version: None,
                date: None,
                notes: None,
                signed: false,
                endpoint_used: endpoint,
                release_url: GITHUB_RELEASES_PAGE.into(),
                message: format!(
                    "새 버전 정보를 받지 못했습니다. 인터넷 연결을 확인한 뒤 다시 확인해 주세요. ({updater_err})"
                ),
            })
        }
    }
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
    on_event: Channel<UpdateDownloadEvent>,
) -> Result<(), String> {
    // Stays pending, so that a failed download or a declined installer can be tried again.
    let Some(update) = pending
        .0
        .lock()
        .map_err(|_| "Updater lock poisoned".to_string())?
        .clone()
    else {
        return Err("설치할 새 버전이 없습니다. 「다시 확인」을 먼저 눌러 주세요.".into());
    };

    let mut started = false;
    let mut downloaded: u64 = 0;
    let bytes = update
        .download(
            |chunk_length, content_length| {
                if !started {
                    let _ = on_event.send(UpdateDownloadEvent::Started { content_length });
                    started = true;
                }
                downloaded += chunk_length as u64;
                let _ = on_event.send(UpdateDownloadEvent::Progress {
                    downloaded,
                    content_length,
                });
            },
            || {
                let _ = on_event.send(UpdateDownloadEvent::Finished);
            },
        )
        .await
        .map_err(install_error)?;

    // On Windows a started installer ends this process, so the note has to be there first.
    let attempt = attempt_path(&app);
    if let Some(path) = &attempt {
        let _ = std::fs::write(path, &update.version);
    }
    update.install(bytes).map_err(|e| {
        // The dialog is still open and shows this one itself.
        if let Some(path) = &attempt {
            let _ = std::fs::remove_file(path);
        }
        install_error(e)
    })
}

#[tauri::command]
pub fn relaunch_app(app: AppHandle) {
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn a_failed_attempt_is_told_once_and_a_finished_one_never() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(ATTEMPT_FILE);
        assert_eq!(take_attempt(&path, "0.5.5"), None);
        std::fs::write(&path, "0.5.6").unwrap();
        assert_eq!(take_attempt(&path, "0.5.5").as_deref(), Some("0.5.6"));
        assert_eq!(take_attempt(&path, "0.5.5"), None);
        for installed in ["0.5.6", "0.5.7"] {
            std::fs::write(&path, "0.5.6").unwrap();
            assert_eq!(take_attempt(&path, installed), None);
            assert!(!path.exists());
        }
    }

    /// The server sends the start of the installer and then goes silent.
    #[test]
    fn a_silent_download_ends_with_a_timeout() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/app.msi", server.local_addr().unwrap());
        let (done, finished) = std::sync::mpsc::channel::<()>();
        let serving = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let _ = stream.read(&mut [0u8; 4096]).unwrap();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nstart")
                .unwrap();
            // The connection stays open until the client has given up.
            let _ = finished.recv_timeout(Duration::from_secs(20));
        });
        // The updater plugin does this itself in the app.
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = give_up_on_silence(
            reqwest::Client::builder().no_proxy(),
            Duration::from_millis(500),
        )
        .build()
        .unwrap();
        let error = tauri::async_runtime::block_on(async {
            let mut response = client.get(url).send().await.unwrap();
            assert_eq!(response.chunk().await.unwrap().unwrap().as_ref(), b"start");
            response.chunk().await
        })
        .unwrap_err();
        done.send(()).unwrap();
        serving.join().unwrap();
        assert!(install_error(error.into()).contains("응답하지 않아"));
    }

    #[test]
    fn semver_comparison_handles_v_prefix_and_prerelease() {
        assert!(is_newer_version("0.1.0", "0.1.1"));
        assert!(is_newer_version("0.1.0", "0.2.0-1"));
        assert!(is_newer_version("v0.2.0-1", "0.2.0"));
        assert!(is_newer_version("0.1.0", "v0.2.0"));
        assert!(is_newer_version("v0.2.0-beta.1", "0.2.0"));
        assert!(!is_newer_version("0.2.0", "0.1.9"));
        assert!(!is_newer_version("0.1.0", "0.1.0"));
        assert!(!is_newer_version("0.1.0", "not-a-version"));
    }

    #[test]
    fn endpoint_normalization_enforces_https_or_loopback() {
        assert_eq!(
            normalize_endpoint_url(None).unwrap(),
            DEFAULT_UPDATE_ENDPOINT
        );
        assert_eq!(
            normalize_endpoint_url(Some("  ")).unwrap(),
            DEFAULT_UPDATE_ENDPOINT
        );
        assert!(normalize_endpoint_url(Some("https://releases.example.com/latest.json")).is_ok());
        assert!(normalize_endpoint_url(Some("http://127.0.0.1:8080/latest.json")).is_ok());
        assert!(normalize_endpoint_url(Some("http://evil.example.com/latest.json")).is_err());
    }
}
