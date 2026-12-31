//! Node detection, process trees that die with us, and the engine dev server's lifecycle.

use super::{inspect, lock, same_dir, EngineHost, EngineState, PORT_ATTEMPTS};
use serde::Serialize;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolInfo {
    pub found: bool,
    pub version: Option<String>,
    pub supported: bool,
}

pub(super) fn parse_version(raw: &str) -> Option<(u32, u32, u32)> {
    let mut parts = raw.trim().trim_start_matches('v').splitn(3, '.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.split(['-', '+']).next()?.parse().ok()?;
    Some((major, minor, patch))
}

/// Node 22.18+ or any 24.x.
pub(super) fn node_supported(version: (u32, u32, u32)) -> bool {
    matches!(version, (22, minor, _) if minor >= 18) || version.0 == 24
}

fn find_on_path(names: &[&str]) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .flat_map(|dir| names.iter().map(move |n| dir.join(n)))
        .find(|p| p.is_file())
}

pub(super) fn find_node() -> Option<PathBuf> {
    find_on_path(if cfg!(windows) {
        &["node.exe"]
    } else {
        &["node"]
    })
}

fn find_npm() -> Option<PathBuf> {
    find_on_path(if cfg!(windows) {
        &["npm.cmd", "npm.exe"]
    } else {
        &["npm"]
    })
}

pub(super) fn hidden_command(program: &Path) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.stdin(Stdio::null());
    cmd
}

fn version_of(program: Option<PathBuf>) -> (bool, Option<String>) {
    let Some(program) = program else {
        return (false, None);
    };
    let version = hidden_command(&program)
        .arg("--version")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .trim()
                .trim_start_matches('v')
                .to_string()
        });
    (true, version)
}

pub(super) fn tool_versions() -> (ToolInfo, ToolInfo) {
    let (found, version) = version_of(find_node());
    let supported = version
        .as_deref()
        .and_then(parse_version)
        .is_some_and(node_supported);
    let node = ToolInfo {
        found,
        version,
        supported,
    };
    let (found, version) = version_of(find_npm());
    let supported = version.is_some();
    let npm = ToolInfo {
        found,
        version,
        supported,
    };
    (node, npm)
}

/// The `node` to run the engine and npm with, or why there is none.
pub(super) fn require_node() -> Result<PathBuf, String> {
    let need = "Node.js 22.18 이상(22.x) 또는 24 LTS를 설치한 뒤 앱을 다시 실행해 주세요.";
    let node = find_node().ok_or_else(|| format!("Node.js를 찾을 수 없습니다. {need}"))?;
    let version = version_of(Some(node.clone())).1.unwrap_or_default();
    if !parse_version(&version).is_some_and(node_supported) {
        return Err(format!(
            "지원하지 않는 Node.js 버전입니다({version}). {need}"
        ));
    }
    Ok(node)
}

/// `node npm-cli.js` when npm sits next to node (no `cmd.exe` in between), else the npm shim.
pub(super) fn npm_command(node: &Path) -> Result<Command, String> {
    let cli = node
        .parent()
        .map(|d| d.join("node_modules/npm/bin/npm-cli.js"))
        .filter(|p| p.is_file());
    if let Some(cli) = cli {
        let mut cmd = hidden_command(node);
        cmd.arg(cli);
        return Ok(cmd);
    }
    let npm = find_npm()
        .ok_or_else(|| "npm을 찾을 수 없습니다. Node.js를 다시 설치해 주세요.".to_string())?;
    Ok(hidden_command(&npm))
}

#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// A job object that kills its processes when the last handle closes, so a crash of
    /// flat2rig also ends the engine.
    pub struct Job(HANDLE);
    // A job handle is a kernel object usable from any thread.
    unsafe impl Send for Job {}

    impl Job {
        pub fn assign(child: &std::process::Child) -> std::io::Result<Self> {
            // SAFETY: plain Win32 calls with a handle we own and a zero-initialised struct.
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return Err(std::io::Error::last_os_error());
                }
                let job = Job(handle);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&info).cast(),
                    std::mem::size_of_val(&info) as u32,
                ) == 0
                    || AssignProcessToJobObject(job.0, child.as_raw_handle()) == 0
                {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(job)
            }
        }

        pub fn terminate(&self) {
            // SAFETY: the handle stays open until drop.
            unsafe { TerminateJobObject(self.0, 1) };
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: closed exactly once.
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// Keeps the last lines a process printed.
#[derive(Clone, Default)]
pub(super) struct LogTail(Arc<Mutex<VecDeque<String>>>);

impl LogTail {
    fn follow(&self, stream: impl Read + Send + 'static) {
        let lines = self.0.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stream);
            let mut buf = Vec::new();
            while matches!(reader.read_until(b'\n', &mut buf), Ok(n) if n > 0) {
                let line: String = String::from_utf8_lossy(&buf)
                    .trim_end()
                    .chars()
                    .take(300)
                    .collect();
                buf.clear();
                let mut lines = lock(&lines);
                if lines.len() == 30 {
                    lines.pop_front();
                }
                lines.push_back(line);
            }
        });
    }

    pub(super) fn text(&self) -> String {
        let lines = lock(&self.0);
        let text = lines.iter().cloned().collect::<Vec<_>>().join("\n");
        if text.trim().is_empty() {
            "(출력 없음)".into()
        } else {
            text
        }
    }
}

/// A child and everything it spawns. Dropping it kills the tree.
pub(super) struct ProcessTree {
    child: Child,
    #[cfg(windows)]
    job: job::Job,
    pub(super) log: LogTail,
}

impl ProcessTree {
    pub(super) fn spawn(mut cmd: Command) -> Result<Self, String> {
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("프로세스를 실행할 수 없습니다: {e}"))?;
        #[cfg(windows)]
        let job = match job::Job::assign(&child) {
            Ok(job) => job,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("엔진을 켤 수 없습니다. 앱을 다시 켜 주세요.\n{e}"));
            }
        };
        let log = LogTail::default();
        if let Some(out) = child.stdout.take() {
            log.follow(out);
        }
        if let Some(err) = child.stderr.take() {
            log.follow(err);
        }
        Ok(Self {
            child,
            #[cfg(windows)]
            job,
            log,
        })
    }

    pub(super) fn try_wait(&mut self) -> std::io::Result<Option<ExitStatus>> {
        self.child.try_wait()
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        #[cfg(windows)]
        self.job.terminate();
        #[cfg(unix)]
        {
            let _ = Command::new("kill")
                .args(["-KILL", "--", &format!("-{}", self.child.id())])
                .status();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The one engine instance we started.
pub(super) struct Running {
    pub(super) tree: ProcessTree,
    pub(super) dir: PathBuf,
    pub(super) port: u16,
    pub(super) ready: bool,
}

impl Running {
    pub(super) fn exited(&mut self) -> bool {
        !matches!(self.tree.try_wait(), Ok(None))
    }
}

pub(super) fn base_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

pub(super) fn port_free(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_err()
        && TcpListener::bind(addr).is_ok()
}

/// First free port from `first`.
pub(super) fn next_free_port(first: u16, attempts: u16) -> Option<u16> {
    (first..first.saturating_add(attempts)).find(|p| port_free(*p))
}

impl EngineHost {
    /// Caller holds `ops`. Idempotent for the folder that is already running.
    pub(super) fn start_locked(&self, dir: &Path, timeout: Duration) -> Result<(), String> {
        if let Some((running, _, ready)) = self.running_info() {
            if !same_dir(&running, dir) {
                return Err(format!(
                    "다른 폴더의 엔진이 실행 중입니다. 먼저 종료해 주세요: {}",
                    running.display()
                ));
            }
            if ready {
                return Ok(());
            }
            self.stop_locked();
        }
        if inspect(dir) != EngineState::Installed {
            return Err(format!(
                "엔진이 설치되어 있지 않거나 설치가 불완전합니다: {}",
                dir.display()
            ));
        }
        let config = super::stage::config(dir);
        let node = require_node()?;
        let deadline = Instant::now() + timeout;
        let start = super::first_port();
        let mut first = start;
        let end = start + PORT_ATTEMPTS;
        while let Some(port) = next_free_port(first, end.saturating_sub(first)) {
            let mut cmd = hidden_command(&node);
            cmd.current_dir(dir)
                .env("BROWSER", "none")
                .args([
                    "node_modules/vite/bin/vite.js",
                    "--config",
                    config,
                    "--host",
                    "127.0.0.1",
                    "--port",
                ])
                .arg(port.to_string())
                .arg("--strictPort");
            let tree = ProcessTree::spawn(cmd)?;
            let log = tree.log.clone();
            *lock(&self.running) = Some(Running {
                tree,
                dir: dir.to_path_buf(),
                port,
                ready: false,
            });
            if self.shutting_down.load(Ordering::SeqCst) {
                self.stop_locked();
                return Err("앱을 종료하는 중입니다.".into());
            }
            loop {
                std::thread::sleep(Duration::from_millis(200));
                let ready = super::relay::is_ready(port);
                let mut slot = lock(&self.running);
                let Some(running) = slot.as_mut() else {
                    return Err("앱을 종료하는 중입니다.".into());
                };
                // Exit first: an answer from a port our child lost is someone else's server.
                if running.exited() {
                    *slot = None;
                    break;
                }
                if ready {
                    running.ready = true;
                    return Ok(());
                }
                if Instant::now() >= deadline {
                    drop(slot);
                    self.stop_locked();
                    return Err(format!(
                        "엔진이 {}초 안에 켜지지 않았습니다. 다시 시도해 주세요.\n{}",
                        timeout.as_secs(),
                        log.text()
                    ));
                }
            }
            // Give the pipe readers a moment before looking at why it exited.
            std::thread::sleep(Duration::from_millis(200));
            if !log.text().contains("already in use") {
                return Err(format!(
                    "엔진이 켜지다가 멈췄습니다. 다시 시도해 주세요.\n{}",
                    log.text()
                ));
            }
            first = port + 1;
        }
        Err(format!(
            "엔진을 켤 수 없습니다. 다른 프로그램을 끄고 다시 시도해 주세요. ({start}번부터 포트 {PORT_ATTEMPTS}개가 모두 사용 중)"
        ))
    }
}
