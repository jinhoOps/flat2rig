//! Download → verify → extract → `npm ci` → marker, in a temp sibling that is renamed into
//! place only when everything succeeded.

use super::process::{npm_command, require_node, ProcessTree};
use super::{
    check_removable, has_engine_package, inspect, lock, pack, read_marker, remove_managed_dir,
    same_dir, write_marker, EngineHost, EngineState, EngineStatus, Protected, ENGINE_PACKAGE_NAME,
    MARKER_FILE, PINNED_COMMIT,
};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError};
use std::time::{Duration, Instant};

const MAX_ARCHIVE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_EXTRACTED_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 50_000;
/// Archive (~250 MB) + extracted sources + `node_modules` (~220 MB), with headroom.
const REQUIRED_FREE_BYTES: u64 = 1536 * 1024 * 1024;
const STALL_TIMEOUT: Duration = Duration::from_secs(60);
const NPM_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// Progress is in percent, weighted by how long each step usually takes.
const DONE: u32 = 100;
/// Size of the pinned commit's archive, for the download's share of the progress.
const ARCHIVE_BYTES: u64 = 237_000_000;
pub(super) const CANCELLED: &str = "엔진 설치를 취소했습니다.";

pub(super) type Progress<'a> = &'a dyn Fn(&str, u32, u32);
pub(super) type NpmStep<'a> = &'a dyn Fn(&Path, &AtomicBool) -> Result<(), String>;

pub(super) struct Source {
    pub url: String,
    pub commit: String,
}

impl Source {
    fn pinned() -> Self {
        Self {
            url: format!(
                "https://codeload.github.com/Misakago/langcore-live2d-studio/zip/{PINNED_COMMIT}"
            ),
            commit: PINNED_COMMIT.into(),
        }
    }
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        Err(CANCELLED.into())
    } else {
        Ok(())
    }
}

/// Streams `url` to `dest`. A reader thread feeds a channel so that cancellation and stalls are
/// noticed even while a socket read is blocked.
pub(super) fn download(
    url: &str,
    dest: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(u64),
) -> Result<(), String> {
    let (tx, rx) = sync_channel::<Result<Vec<u8>, String>>(8);
    let url = url.to_string();
    std::thread::spawn(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_secs(30)))
            .timeout_recv_response(Some(STALL_TIMEOUT))
            .build()
            .into();
        let mut resp = match agent.get(&url).call() {
            Ok(resp) => resp,
            Err(e) => {
                let _ = tx.send(Err(e.to_string()));
                return;
            }
        };
        let mut reader = resp.body_mut().as_reader();
        loop {
            let mut buf = vec![0u8; 64 * 1024];
            let message = match reader.read(&mut buf) {
                Ok(n) => {
                    buf.truncate(n);
                    Ok(buf)
                }
                Err(e) => Err(e.to_string()),
            };
            // An empty chunk marks the end of the body.
            let last = !matches!(&message, Ok(b) if !b.is_empty());
            if tx.send(message).is_err() || last {
                return;
            }
        }
    });

    let fail = |e: String| {
        format!("엔진을 내려받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.\n{e}")
    };
    let mut file = File::create(dest).map_err(|e| fail(e.to_string()))?;
    let mut total = 0u64;
    let mut heard = Instant::now();
    loop {
        check_cancel(cancel)?;
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(Ok(chunk)) if chunk.is_empty() => break,
            Ok(Ok(chunk)) => {
                heard = Instant::now();
                total += chunk.len() as u64;
                if total > MAX_ARCHIVE_BYTES {
                    return Err(fail("파일이 예상보다 너무 큽니다.".into()));
                }
                file.write_all(&chunk).map_err(|e| fail(e.to_string()))?;
                progress(total);
            }
            Ok(Err(e)) => return Err(fail(e)),
            Err(RecvTimeoutError::Timeout) if heard.elapsed() < STALL_TIMEOUT => {}
            Err(RecvTimeoutError::Timeout) => return Err(fail("응답이 멈췄습니다.".into())),
            Err(RecvTimeoutError::Disconnected) => return Err(fail("연결이 끊겼습니다.".into())),
        }
    }
    file.sync_all().map_err(|e| fail(e.to_string()))
}

/// The path of a ZIP entry, or `None` for anything that could leave the target folder.
pub(super) fn safe_entry_path(name: &str) -> Option<PathBuf> {
    let name = name.strip_suffix('/').unwrap_or(name);
    if name.is_empty() || name.contains(['\\', ':', '\0']) {
        return None;
    }
    // Empty parts cover absolute paths and `//`; trailing dots and spaces alias on Windows.
    name.split('/')
        .map(|part| (!part.is_empty() && !part.ends_with(['.', ' '])).then_some(part))
        .collect()
}

/// Checks the commit in the ZIP comment, then extracts the single top-level folder into `dest`.
pub(super) fn extract(
    archive: &Path,
    dest: &Path,
    commit: &str,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let bad = |e: String| format!("내려받은 파일이 올바르지 않습니다. 다시 설치해 주세요.\n{e}");
    let file = File::open(archive).map_err(|e| bad(e.to_string()))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| bad(e.to_string()))?;
    if zip.comment() != commit.as_bytes() {
        return Err(bad(format!("ZIP의 커밋이 고정 버전({commit})과 다릅니다.")));
    }
    if zip.len() > MAX_ENTRIES {
        return Err(bad("파일이 너무 많습니다.".into()));
    }

    // Validate every entry before writing any of them.
    let mut plan = Vec::with_capacity(zip.len());
    let mut top: Option<std::ffi::OsString> = None;
    let mut declared = 0u64;
    for i in 0..zip.len() {
        let entry = zip.by_index_raw(i).map_err(|e| bad(e.to_string()))?;
        let name = String::from_utf8(entry.name_raw().to_vec())
            .map_err(|_| bad("파일 이름이 UTF-8이 아닙니다.".into()))?;
        if entry.is_symlink() {
            return Err(bad(format!("심볼릭 링크는 허용하지 않습니다: {name}")));
        }
        let path = safe_entry_path(&name)
            .ok_or_else(|| bad(format!("허용하지 않는 경로입니다: {name}")))?;
        let mut parts = path.components();
        let first = parts.next().map(|c| c.as_os_str().to_os_string());
        if top.is_some() && top != first {
            return Err(bad("최상위 폴더가 하나가 아닙니다.".into()));
        }
        top = first;
        let rest: PathBuf = parts.collect();
        let is_dir = name.ends_with('/');
        if rest.as_os_str().is_empty() {
            if !is_dir {
                return Err(bad("최상위 폴더가 없습니다.".into()));
            }
            continue;
        }
        declared = declared.saturating_add(entry.size());
        if declared > MAX_EXTRACTED_BYTES {
            return Err(bad("압축을 푼 크기가 너무 큽니다.".into()));
        }
        plan.push((i, rest, is_dir, entry.size()));
    }

    let io = |p: &Path, e: std::io::Error| format!("압축을 풀 수 없습니다({}): {e}", p.display());
    for (i, rest, is_dir, size) in plan {
        check_cancel(cancel)?;
        let path = dest.join(rest);
        if is_dir {
            std::fs::create_dir_all(&path).map_err(|e| io(&path, e))?;
            continue;
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| io(parent, e))?;
        }
        let mut entry = zip.by_index(i).map_err(|e| bad(e.to_string()))?;
        let mut out = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| io(&path, e))?;
        // A header that lies about the size must not get past the cap.
        let written =
            std::io::copy(&mut (&mut entry).take(size + 1), &mut out).map_err(|e| io(&path, e))?;
        if written != size {
            return Err(bad("파일 크기가 목록과 다릅니다.".into()));
        }
    }
    Ok(())
}

pub(super) fn verify_tree(dir: &Path) -> Result<(), String> {
    if !has_engine_package(dir) {
        return Err(format!(
            "package.json의 이름이 {ENGINE_PACKAGE_NAME}이 아닙니다."
        ));
    }
    let license = std::fs::read_to_string(dir.join("LICENSE"))
        .map_err(|_| "LICENSE 파일이 없습니다.".to_string())?;
    if !license.contains("GNU AFFERO GENERAL PUBLIC LICENSE") || !license.contains("Version 3") {
        return Err("LICENSE가 AGPL-3.0 본문이 아닙니다.".into());
    }
    Ok(())
}

pub(super) fn npm_ci(dir: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let node = require_node()?;
    let mut cmd = npm_command(&node)?;
    cmd.current_dir(dir)
        .args(["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
    let mut tree = ProcessTree::spawn(cmd)?;
    let started = Instant::now();
    loop {
        // Returning drops the tree, which kills npm and everything it spawned.
        check_cancel(cancel)?;
        if let Some(status) = tree.try_wait().map_err(|e| e.to_string())? {
            if status.success() {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(200));
            return Err(format!("실행에 필요한 부품을 설치하지 못했습니다(npm ci). 인터넷 연결을 확인하고 다시 시도해 주세요.\n{}", tree.log.text()));
        }
        if started.elapsed() > NPM_TIMEOUT {
            return Err(format!(
                "부품 설치가 20분 안에 끝나지 않았습니다(npm ci). 인터넷 연결을 확인하고 다시 시도해 주세요.\n{}",
                tree.log.text()
            ));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

#[cfg(windows)]
fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    // SAFETY: `wide` is NUL-terminated and the out pointers are valid or null.
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}

#[cfg(not(windows))]
fn free_bytes(_dir: &Path) -> Option<u64> {
    None
}

/// Removes what an install that was killed left next to `name`: its archive and temp folder.
/// Call only while holding the `installing` lock.
fn remove_leftovers(parent: &Path, name: &str) {
    let archive = format!(".{name}.download-");
    let staging = format!(".{name}.installing-");
    for entry in std::fs::read_dir(parent).into_iter().flatten().flatten() {
        let file = entry.file_name();
        let file = file.to_string_lossy();
        if file.starts_with(&archive) && file.ends_with(".zip") {
            let _ = std::fs::remove_file(entry.path());
        } else if file.starts_with(&staging) && entry.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Removes the temp folder and archive however the install ends.
struct Cleanup(PathBuf, PathBuf);

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        let _ = std::fs::remove_dir_all(&self.1);
    }
}

/// Windows can briefly hold new files open (virus scanners), so retry for a few seconds.
fn rename_retry(from: &Path, to: &Path) -> Result<(), String> {
    let mut tries = 0;
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(_) if tries < 20 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(500));
            }
            Err(e) => {
                return Err(format!(
                    "설치 폴더를 옮길 수 없습니다({}): {e}",
                    to.display()
                ))
            }
        }
    }
}

impl EngineHost {
    pub fn install(
        &self,
        install_dir: Option<&str>,
        accepted_license: bool,
        cancel: &AtomicBool,
        progress: Progress,
    ) -> Result<EngineStatus, String> {
        if !accepted_license {
            return Err(
                "LangCore 라이선스(AGPL-3.0)와 캐릭터 이용 조건에 동의해야 설치할 수 있습니다."
                    .into(),
            );
        }
        let dir = match install_dir {
            Some(raw) if !raw.trim().is_empty() => super::validate_dir(raw)?,
            _ => self.default_dir(),
        };
        self.install_from(&dir, &Source::pinned(), cancel, progress, &npm_ci)?;
        self.status(Some(&dir.to_string_lossy()))
    }

    pub(super) fn install_from(
        &self,
        dir: &Path,
        source: &Source,
        cancel: &AtomicBool,
        progress: Progress,
        npm: NpmStep,
    ) -> Result<(), String> {
        let _installing = self
            .installing
            .try_lock()
            .map_err(|_| "이미 엔진을 설치하는 중입니다.".to_string())?;
        let marker = read_marker(dir);
        if let Some(marker) = &marker {
            if marker.commit == source.commit && inspect(dir) == EngineState::Installed {
                return Ok(());
            }
            check_removable(dir, &Protected::system(&self.app_data))?;
        } else if dir.exists() {
            let empty = std::fs::read_dir(dir)
                .map_err(|e| format!("설치 폴더를 읽을 수 없습니다({}): {e}", dir.display()))?
                .next()
                .is_none();
            if !empty {
                return Err(format!(
                    "비어 있지 않은 폴더에는 설치할 수 없습니다. 빈 폴더를 골라 주세요: {}",
                    dir.display()
                ));
            }
        }

        progress("Node.js 확인", 0, DONE);
        require_node()?;
        check_cancel(cancel)?;
        let (parent, name) = dir
            .parent()
            .zip(dir.file_name().and_then(|n| n.to_str()))
            .ok_or_else(|| "설치 폴더 경로를 확인할 수 없습니다.".to_string())?;
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("설치 폴더를 만들 수 없습니다({}): {e}", parent.display()))?;
        remove_leftovers(parent, name);
        if let Some(free) = free_bytes(parent) {
            if free < REQUIRED_FREE_BYTES {
                return Err(format!(
                    "디스크 공간이 부족합니다. {}MB 이상 필요하며 {}MB 남았습니다.",
                    REQUIRED_FREE_BYTES >> 20,
                    free >> 20
                ));
            }
        }
        let tag = std::process::id();
        let archive = parent.join(format!(".{name}.download-{tag}.zip"));
        let staging = parent.join(format!(".{name}.installing-{tag}"));
        let _cleanup = Cleanup(archive.clone(), staging.clone());

        progress("1/3 LangCore 내려받는 중", 1, DONE);
        // About one event per 5 MB.
        let shown = std::cell::Cell::new(0);
        download(&source.url, &archive, cancel, &|bytes| {
            if bytes >= shown.get() + 5_000_000 {
                shown.set(bytes);
                progress(
                    &format!(
                        "1/3 LangCore 내려받는 중 · {}MB / 약 {}MB",
                        bytes / 1_000_000,
                        ARCHIVE_BYTES / 1_000_000
                    ),
                    1 + (bytes.min(ARCHIVE_BYTES) * 39 / ARCHIVE_BYTES) as u32,
                    DONE,
                );
            }
        })?;

        progress("2/3 압축 풀고 확인하는 중", 40, DONE);
        std::fs::create_dir_all(&staging)
            .map_err(|e| format!("임시 폴더를 만들 수 없습니다: {e}"))?;
        extract(&archive, &staging, &source.commit, cancel)?;
        let _ = std::fs::remove_file(&archive);
        verify_tree(&staging)?;
        if staging.join(MARKER_FILE).exists() {
            return Err("내려받은 파일에 설치 표시 파일이 이미 있습니다.".into());
        }

        progress(
            "3/3 실행에 필요한 부품 설치 (약 210MB) · 가장 오래 걸려요",
            50,
            DONE,
        );
        npm(&staging, cancel)?;
        check_cancel(cancel)?;

        progress("설치 마무리", 98, DONE);
        write_marker(&staging, &source.commit)?;
        if inspect(&staging) != EngineState::Installed {
            return Err("설치 결과에 실행에 필요한 파일이 없습니다.".into());
        }
        let _ops = lock(&self.ops);
        if marker.is_some() {
            // Reinstall: keep our packs, and keep the old copy until the new one is in place.
            if self
                .running_info()
                .is_some_and(|(d, _, _)| same_dir(&d, dir))
            {
                self.stop_locked();
            }
            pack::carry_over(dir, &staging)?;
            let old = parent.join(format!(".{name}.old-{tag}"));
            rename_retry(dir, &old)?;
            if let Err(e) = rename_retry(&staging, dir) {
                let _ = rename_retry(&old, dir);
                return Err(e);
            }
            let _ = remove_managed_dir(&old);
        } else {
            if dir.exists() {
                std::fs::remove_dir(dir)
                    .map_err(|e| format!("설치 폴더를 준비할 수 없습니다: {e}"))?;
            }
            rename_retry(&staging, dir)?;
        }
        progress("완료", DONE, DONE);
        Ok(())
    }
}
