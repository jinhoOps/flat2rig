//! Unit tests (no network) and the opt-in real run.

use super::install::{download, extract, npm_ci, safe_entry_path, verify_tree, Source, CANCELLED};
use super::pack::{allowed_pack_path, decode_pack, valid_pack_id};
use super::process::{next_free_port, node_supported, parse_version, port_free, tool_versions};
use super::relay::{request, Endpoint};
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::Instant;
use zip::write::SimpleFileOptions;

const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";
const LICENSE: &str = "GNU AFFERO GENERAL PUBLIC LICENSE\n Version 3, 19 November 2007\n";
/// Tests that start engines share the port range.
static ENGINE_PORTS: Mutex<()> = Mutex::new(());

/// A dev server that behaves like the engine and leaves a grandchild behind.
const FAKE_VITE: &str = r#"
const http = require("http"), fs = require("fs"), cp = require("child_process");
const a = process.argv;
const port = +a[a.indexOf("--port") + 1], host = a[a.indexOf("--host") + 1];
const child = cp.spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", detached: true });
fs.writeFileSync("grandchild.pid", String(child.pid));
http.createServer((q, r) => {
  r.setHeader("content-type", "application/json");
  if (q.url === "/api/agent/status") return r.end(JSON.stringify({ ok: true, boot: process.pid }));
  let b = "";
  q.on("data", (d) => (b += d));
  q.on("end", () => r.end(JSON.stringify({ ok: true, url: q.url, origin: q.headers.origin || null, body: JSON.parse(b || "null") })));
}).listen(port, host);
"#;

fn node_ready() -> bool {
    let ready = tool_versions().0.supported;
    if !ready {
        eprintln!("skipped: no supported Node.js on PATH");
    }
    ready
}

fn write(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

#[test]
fn the_stage_is_used_only_with_a_scene_and_changes_no_engine_file() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let engine = "export default { plugins: [] };";
    write(dir, "config/vite.config.ts", engine);
    write(dir, "public/characters/f2r-a/rig.json", "{}");
    assert_eq!(super::stage::config(dir), "config/vite.config.ts");
    assert!(!dir.join("public/f2r").exists());

    write(dir, "public/characters/f2r-a/f2r-fx.json", "{}");
    write(dir, "public/f2r/scene.js", "from an older app");
    let config = super::stage::config(dir);
    assert_eq!(config, ".flat2rig/vite.config.mjs");
    for file in [config, "public/f2r/index.html", "public/f2r/stage.js"] {
        assert!(dir.join(file).is_file(), "{file}");
    }
    let read = |file: &str| std::fs::read_to_string(dir.join(file)).unwrap();
    assert!(read("public/f2r/scene.js").contains("createScene"));
    assert_eq!(read("config/vite.config.ts"), engine);
}

fn fake_engine(dir: &Path, vite: &str) {
    write(
        dir,
        "package.json",
        &format!(r#"{{"name":"{ENGINE_PACKAGE_NAME}"}}"#),
    );
    write(dir, "LICENSE", LICENSE);
    write(dir, "config/vite.config.ts", "");
    write(dir, "node_modules/vite/bin/vite.js", vite);
}

fn alive(pid: &str) -> bool {
    let out = if cfg!(windows) {
        std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
            .output()
    } else {
        std::process::Command::new("ps").args(["-p", pid]).output()
    };
    String::from_utf8_lossy(&out.unwrap().stdout).contains(pid)
}

fn assert_dies(pid: &str) {
    let t = Instant::now();
    while alive(pid) {
        assert!(t.elapsed() < Duration::from_secs(10), "{pid} still alive");
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Serves each connection with `respond(request_text) -> raw response bytes`.
fn fake_server(
    respond: impl Fn(&str) -> Vec<u8> + Send + 'static,
    hold_open: bool,
) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let log = Arc::new(Mutex::new(Vec::new()));
    let seen = log.clone();
    std::thread::spawn(move || {
        let mut held = Vec::new();
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut data = Vec::new();
            let mut buf = [0u8; 4096];
            let text = loop {
                let n = stream.read(&mut buf).unwrap_or(0);
                data.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&data).into_owned();
                if let Some((head, body)) = text.split_once("\r\n\r\n") {
                    let length = head
                        .to_ascii_lowercase()
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length:").map(str::to_string))
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if body.len() >= length || n == 0 {
                        break text;
                    }
                } else if n == 0 {
                    break text;
                }
            };
            seen.lock().unwrap().push(text.clone());
            let _ = stream.write_all(&respond(&text));
            if hold_open {
                held.push(stream);
            } else {
                // Closing with unread input would reset the connection on Windows.
                let _ = stream.shutdown(std::net::Shutdown::Write);
                let _ = std::io::copy(&mut stream, &mut std::io::sink());
            }
        }
    });
    (base, log)
}

fn ok_response(body: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    out.extend_from_slice(body);
    out
}

/// A GitHub-like archive: one top folder and the commit in the ZIP comment.
fn fake_zip(path: &Path, comment: &str, entries: &[(&str, &str)]) {
    let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    zip.set_comment(comment).unwrap();
    for (name, content) in entries {
        if name.ends_with('/') {
            zip.add_directory(*name, SimpleFileOptions::default())
                .unwrap();
        } else {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
    }
    zip.finish().unwrap();
}

fn engine_zip(path: &Path) {
    let package = format!(r#"{{"name":"{ENGINE_PACKAGE_NAME}"}}"#);
    fake_zip(
        path,
        COMMIT,
        &[
            ("top/", ""),
            ("top/package.json", &package),
            ("top/LICENSE", LICENSE),
            ("top/config/vite.config.ts", ""),
        ],
    );
}

fn png() -> Vec<u8> {
    let mut out = Vec::new();
    image::RgbaImage::new(1, 1)
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
        .unwrap();
    out
}

fn small_pack(id: &str, version: u32) -> Vec<PackFile> {
    let file = |path: String, bytes: Vec<u8>| PackFile {
        path,
        base64: STANDARD.encode(bytes),
    };
    let json = format!(r#"{{"id":"{id}","version":{version}}}"#).into_bytes();
    vec![
        file(format!("src/characters/{id}/pack.json"), json.clone()),
        file(format!("public/characters/{id}/rig.json"), json),
        file(format!("public/characters/{id}/avatar.png"), png()),
        file(format!("public/characters/{id}/parts/face.png"), png()),
    ]
}

#[test]
fn pack_ids_and_paths_are_restricted() {
    for ok in ["f2r-a", "f2r-my-girl-2", &format!("f2r-{}", "a".repeat(40))] {
        assert!(valid_pack_id(ok), "{ok}");
    }
    for bad in [
        "f2r-",
        "a",
        "F2R-a",
        "f2r-A",
        "f2r-a_b",
        "f2r-../x",
        &format!("f2r-{}", "a".repeat(41)),
    ] {
        assert!(!valid_pack_id(bad), "{bad}");
    }
    let id = "f2r-a";
    for ok in [
        "src/characters/f2r-a/pack.json",
        "public/characters/f2r-a/rig.json",
        "public/characters/f2r-a/avatar.png",
        "public/characters/f2r-a/f2r-fx.json",
        "public/characters/f2r-a/parts/eyeL_upper.png",
    ] {
        assert!(allowed_pack_path(id, ok), "{ok}");
    }
    for bad in [
        "src/characters/f2r-b/pack.json",
        "src/characters/f2r-a/index.ts",
        "public/characters/f2r-a/parts/../rig.png",
        "public/characters/f2r-a/parts/sub/a.png",
        "public/characters/f2r-a/parts/a.svg",
        "public/characters/f2r-a/parts/.png",
        "public/characters/f2r-a/parts/a\\b.png",
        "/public/characters/f2r-a/rig.json",
    ] {
        assert!(!allowed_pack_path(id, bad), "{bad}");
    }
    assert_eq!(decode_pack(id, &small_pack(id, 1)).unwrap().len(), 4);
    assert!(
        decode_pack(id, &small_pack(id, 1)[1..]).is_err(),
        "no pack.json"
    );
    let mut doubled = small_pack(id, 1);
    doubled.push(doubled[3].clone());
    assert!(decode_pack(id, &doubled).is_err());
    let mut not_png = small_pack(id, 1);
    not_png[2].base64 = STANDARD.encode(b"GIF89a");
    assert!(decode_pack(id, &not_png).is_err());
    assert!(decode_pack("langcore", &small_pack("langcore", 1)).is_err());
}

#[test]
fn zip_entries_cannot_escape() {
    assert!(safe_entry_path("top/a/b.txt").is_some());
    assert!(safe_entry_path("top/.gitignore").is_some());
    for bad in [
        "/etc/passwd",
        "top/../x",
        "..",
        "C:/x",
        "top\\..\\x",
        "top//x",
        "top/x. ",
        "",
    ] {
        assert!(safe_entry_path(bad).is_none(), "{bad}");
    }
    let dir = tempfile::tempdir().unwrap();
    let zip = dir.path().join("a.zip");
    let cancel = AtomicBool::new(false);
    for entries in [
        vec![("top/ok.txt", "a"), ("top/../../escape.txt", "b")],
        vec![("top/ok.txt", "a"), ("/abs.txt", "b")],
        vec![("top/ok.txt", "a"), ("D:/drive.txt", "b")],
        vec![("top/ok.txt", "a"), ("other/x.txt", "b")],
        vec![("loose.txt", "a")],
    ] {
        fake_zip(&zip, COMMIT, &entries);
        let out = dir.path().join("out");
        assert!(extract(&zip, &out, COMMIT, &cancel).is_err(), "{entries:?}");
        assert!(!out.exists(), "nothing is written for {entries:?}");
    }
    let mut writer = zip::ZipWriter::new(std::fs::File::create(&zip).unwrap());
    writer.set_comment(COMMIT).unwrap();
    writer
        .add_symlink("top/link", "../..", SimpleFileOptions::default())
        .unwrap();
    writer.finish().unwrap();
    assert!(extract(&zip, &dir.path().join("out"), COMMIT, &cancel)
        .unwrap_err()
        .contains("심볼릭"));
}

#[test]
fn archive_commit_package_and_license_are_verified() {
    let dir = tempfile::tempdir().unwrap();
    let zip = dir.path().join("a.zip");
    let cancel = AtomicBool::new(false);
    engine_zip(&zip);
    let err = extract(&zip, &dir.path().join("no"), PINNED_COMMIT, &cancel).unwrap_err();
    assert!(err.contains("커밋"), "{err}");
    let out = dir.path().join("out");
    extract(&zip, &out, COMMIT, &cancel).unwrap();
    verify_tree(&out).unwrap();
    write(&out, "LICENSE", "MIT License");
    assert!(verify_tree(&out).is_err());
    write(&out, "LICENSE", LICENSE);
    write(&out, "package.json", r#"{"name":"something-else"}"#);
    assert!(verify_tree(&out).is_err());
}

#[test]
fn marker_decides_managed_and_state() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("engine");
    assert_eq!(inspect(&dir), EngineState::NotInstalled);
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(inspect(&dir), EngineState::NotInstalled);
    write_marker(&dir, COMMIT).unwrap();
    assert_eq!(read_marker(&dir).unwrap().commit, COMMIT);
    assert_eq!(inspect(&dir), EngineState::Incomplete);
    fake_engine(&dir, "");
    assert_eq!(inspect(&dir), EngineState::Installed);
    for bad in [
        "{}",
        "not json",
        r#"{"tool":"other","schema":1,"commit":"x","installedAtUnix":0}"#,
    ] {
        write(&dir, MARKER_FILE, bad);
        assert!(read_marker(&dir).is_none(), "{bad}");
    }
    // An existing checkout: no marker, still usable, never deletable.
    std::fs::remove_file(dir.join(MARKER_FILE)).unwrap();
    let host = EngineHost::new(tmp.path().join("data"));
    let status = host.status(Some(&dir.to_string_lossy())).unwrap();
    assert_eq!(status.state, EngineState::Installed);
    assert!(!status.managed && status.installed_commit.is_none());
    assert_eq!(status.pinned_commit, PINNED_COMMIT);
    assert!(host.uninstall(Some(&dir.to_string_lossy())).is_err());
    assert!(dir.join("package.json").is_file());
    let value = serde_json::to_value(&status).unwrap();
    assert_eq!(value["state"], "installed");
    assert!(value["installDir"].is_string() && value["license"]["sourceUrl"].is_string());
}

#[test]
fn install_dir_must_be_absolute_and_inside_a_drive() {
    for bad in ["", "relative/dir", "C:/a/../b", "C:/", "/"] {
        assert!(validate_dir(bad).is_err(), "{bad}");
    }
}

#[test]
fn uninstall_guard_protects_roots_home_and_app() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let app = tmp.path().join("app");
    let engine = home.join("engines/langcore");
    for dir in [&home, &app, &engine, &app.join("inner")] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let protected = Protected {
        keep: vec![home.clone(), app.clone()],
        inside: vec![app.clone()],
    };
    assert!(check_removable(&engine, &protected).is_err(), "no marker");
    for dir in [&engine, &home, &app, &app.join("inner"), &tmp.path().into()] {
        write_marker(dir, COMMIT).unwrap();
    }
    assert!(check_removable(&engine, &protected).is_ok());
    for refused in [&home, &app, &app.join("inner"), &tmp.path().into()] {
        assert!(check_removable(refused, &protected).is_err(), "{refused:?}");
    }
    let root = tmp.path().ancestors().last().unwrap();
    assert!(check_removable(root, &protected).is_err());

    write(&engine, "src/a.txt", "a");
    remove_managed_dir(&engine).unwrap();
    assert!(!engine.exists() && home.exists());
}

#[test]
fn node_versions() {
    assert_eq!(parse_version("v24.22.3\n"), Some((24, 22, 3)));
    assert_eq!(parse_version("22.18.0-nightly"), Some((22, 18, 0)));
    assert_eq!(parse_version("node"), None);
    for (v, ok) in [
        ((22, 18, 0), true),
        ((22, 30, 1), true),
        ((24, 0, 0), true),
        ((22, 17, 9), false),
        ((20, 19, 0), false),
        ((23, 11, 0), false),
        ((25, 0, 0), false),
    ] {
        assert_eq!(node_supported(v), ok, "{v:?}");
    }
}

#[test]
fn taken_ports_are_skipped() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    assert!(!port_free(port));
    let next = next_free_port(port, 10).unwrap();
    assert!(next > port);
    assert_eq!(next_free_port(port, 1), None);
}

#[test]
fn relay_uses_fixed_paths_without_an_origin() {
    let (base, log) = fake_server(|_| ok_response(br#"{"ok":true}"#), false);
    let timeout = Duration::from_secs(5);
    let body = serde_json::json!({"params": {"ParamAngleX": 25}});
    for (endpoint, body) in [
        (Endpoint::Status, None),
        (Endpoint::State, Some(&body)),
        (Endpoint::Perform, Some(&body)),
        (Endpoint::Interrupt, Some(&body)),
    ] {
        let reply = request(&base, endpoint, body, timeout);
        assert!(
            reply.is_ok(),
            "{endpoint:?} {reply:?} {:?}",
            log.lock().unwrap()
        );
    }
    let log = log.lock().unwrap();
    let lines: Vec<&str> = log.iter().map(|r| r.lines().next().unwrap()).collect();
    assert_eq!(
        lines,
        [
            "GET /api/agent/status HTTP/1.1",
            "POST /api/agent/state HTTP/1.1",
            "POST /api/agent/perform HTTP/1.1",
            "POST /api/agent/interrupt HTTP/1.1",
        ]
    );
    assert!(log
        .iter()
        .all(|r| !r.to_ascii_lowercase().contains("\norigin:")));
    assert!(log[1].ends_with(r#"{"params":{"ParamAngleX":25}}"#));

    let (base, _) = fake_server(
        |_| b"HTTP/1.1 403 Forbidden\r\nContent-Length: 2\r\n\r\nno".to_vec(),
        false,
    );
    let err = request(&base, Endpoint::Status, None, timeout).unwrap_err();
    assert!(err.contains("403"), "{err}");
    let (base, _) = fake_server(|_| Vec::new(), true);
    let t = Instant::now();
    assert!(request(&base, Endpoint::Status, None, Duration::from_millis(500)).is_err());
    assert!(t.elapsed() < Duration::from_secs(3));
    assert!(EngineHost::new(PathBuf::new())
        .agent(Endpoint::Status, None)
        .is_err());
}

#[test]
fn a_stalled_download_can_be_cancelled() {
    let (base, _) = fake_server(
        |_| b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\npart".to_vec(),
        true,
    );
    let dir = tempfile::tempdir().unwrap();
    let cancel = Arc::new(AtomicBool::new(false));
    let flag = cancel.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        flag.store(true, Ordering::SeqCst);
    });
    let t = Instant::now();
    let err = download(&base, &dir.path().join("a.zip"), &cancel, &|_| {}).unwrap_err();
    assert_eq!(err, CANCELLED);
    assert!(t.elapsed() < Duration::from_secs(5));
}

fn leftovers(parent: &Path) -> Vec<String> {
    std::fs::read_dir(parent)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect()
}

#[test]
fn install_is_atomic_and_reinstall_keeps_our_packs() {
    if !node_ready() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let zip = tmp.path().join("a.zip");
    engine_zip(&zip);
    let bytes = std::fs::read(&zip).unwrap();
    let (url, _) = fake_server(move |_| ok_response(&bytes), false);
    let source = Source {
        url,
        commit: COMMIT.into(),
    };
    let host = EngineHost::new(tmp.path().join("data"));
    let parent = tmp.path().join("engines");
    let dir = parent.join("langcore");
    let cancel = AtomicBool::new(false);
    let fake_npm = |dir: &Path, _: &AtomicBool| {
        write(dir, "node_modules/vite/bin/vite.js", FAKE_VITE);
        Ok(())
    };

    // What an install left behind when the app was killed in the middle of it.
    write(&parent, ".langcore.download-1.zip", "half");
    write(&parent, ".langcore.installing-1/package.json", "{}");
    let failing = |_: &Path, _: &AtomicBool| Err("npm exploded".to_string());
    assert!(host
        .install_from(&dir, &source, &cancel, &|_, _, _| {}, &failing)
        .is_err());
    assert!(!dir.exists() && leftovers(&parent).is_empty());

    let steps = Mutex::new(Vec::new());
    host.install_from(
        &dir,
        &source,
        &cancel,
        &|_, done, total| steps.lock().unwrap().push((done, total)),
        &fake_npm,
    )
    .unwrap();
    assert_eq!(inspect(&dir), EngineState::Installed);
    assert_eq!(read_marker(&dir).unwrap().commit, COMMIT);
    assert_eq!(leftovers(&parent), ["langcore"]);
    assert_eq!(steps.lock().unwrap().last(), Some(&(100, 100)));

    // Already installed: nothing runs.
    host.install_from(&dir, &source, &cancel, &|_, _, _| {}, &failing)
        .unwrap();

    write(&dir, "src/characters/f2r-a/pack.json", "{}");
    std::fs::remove_dir_all(dir.join("node_modules")).unwrap();
    assert_eq!(inspect(&dir), EngineState::Incomplete);
    host.install_from(&dir, &source, &cancel, &|_, _, _| {}, &fake_npm)
        .unwrap();
    assert_eq!(inspect(&dir), EngineState::Installed);
    assert!(dir.join("src/characters/f2r-a/pack.json").is_file());
    assert_eq!(leftovers(&parent), ["langcore"]);

    // A folder we did not create is left alone.
    let other = parent.join("mine");
    write(&other, "notes.txt", "keep");
    let err = host
        .install_from(&other, &source, &cancel, &|_, _, _| {}, &fake_npm)
        .unwrap_err();
    assert!(err.contains("비어 있지 않은"), "{err}");
    assert_eq!(leftovers(&other), ["notes.txt"]);

    assert!(host
        .install(
            Some(&other.to_string_lossy()),
            false,
            &cancel,
            &|_, _, _| {}
        )
        .unwrap_err()
        .contains("동의"));

    let removed = host.uninstall(Some(&dir.to_string_lossy())).unwrap();
    assert_eq!(removed.state, EngineState::NotInstalled);
    assert!(!dir.exists());
}

#[test]
fn starts_restarts_for_packs_and_kills_the_whole_tree() {
    if !node_ready() {
        return;
    }
    let _ports = lock(&ENGINE_PORTS);
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("engine");
    fake_engine(&dir, FAKE_VITE);
    let arg = dir.to_string_lossy().into_owned();
    let host = EngineHost::new(tmp.path().join("data"));
    let blocker = TcpListener::bind(("127.0.0.1", FIRST_PORT));

    let status = host.start(Some(&arg)).unwrap();
    assert_eq!(status.state, EngineState::Running);
    let port = status.port.unwrap();
    assert!(port > FIRST_PORT, "{FIRST_PORT} is taken: {port}");
    assert_eq!(
        status.base_url.as_deref(),
        Some(&*format!("http://127.0.0.1:{port}"))
    );
    drop(blocker);
    let boot = |host: &EngineHost| host.agent(Endpoint::Status, None).unwrap()["boot"].clone();
    let first = boot(&host);
    assert_eq!(host.start(Some(&arg)).unwrap().port, Some(port));
    assert_eq!(boot(&host), first, "start is idempotent");
    let echoed = host
        .agent(Endpoint::State, Some(&serde_json::json!({"a": 1})))
        .unwrap();
    assert_eq!(echoed["origin"], Value::Null);
    assert_eq!(echoed["body"]["a"], 1);
    let other = tmp.path().join("other");
    fake_engine(&other, FAKE_VITE);
    assert!(host.start(Some(&other.to_string_lossy())).is_err());
    if cfg!(windows) {
        let shouted = arg.to_uppercase();
        assert_eq!(host.start(Some(&shouted)).unwrap().port, Some(port));
    }

    let grandchild = std::fs::read_to_string(dir.join("grandchild.pid")).unwrap();
    assert!(alive(&grandchild));
    let status = host
        .install_pack("f2r-a", &small_pack("f2r-a", 1), None)
        .unwrap();
    assert_eq!(status.state, EngineState::Running);
    assert_ne!(boot(&host), first, "a new pack restarts the engine");
    assert_dies(&grandchild);
    host.install_pack("f2r-a", &small_pack("f2r-a", 2), None)
        .unwrap();
    let manifest = std::fs::read_to_string(dir.join("src/characters/f2r-a/pack.json")).unwrap();
    assert!(manifest.contains(r#""version":2"#));
    assert!(!dir.join(".flat2rig-tmp").exists());
    write(&dir, "src/characters/upstream/pack.json", "{}");
    let mut listed = host.list_packs(None).unwrap();
    // The engine's own follow ours, undated, and cannot be removed.
    let sample = listed.pop().unwrap();
    assert_eq!((sample.id.as_str(), sample.modified), ("upstream", None));
    assert!(host.remove_pack("upstream", None).is_err());
    let written = listed[0].modified.expect("the manifest has a time");
    assert!(written > 1_700_000_000_000, "milliseconds: {written}");
    assert_eq!(
        listed,
        [PackSummary {
            id: "f2r-a".into(),
            name: None,
            has_manifest: true,
            has_rig: true,
            part_count: 1,
            smile: false,
            blush: false,
            arms: false,
            open_arms: false,
            rest_arms: false,
            sleeve_parts: false,
            arm_pose_deg: None,
            arm_max: None,
            motions: vec![],
            wear: None,
            parts: vec![],
            hidden: vec![],
            modified: Some(written),
        }]
    );
    write(
        &dir,
        "public/characters/f2r-a/rig.json",
        r#"{"parts":[{"id":"eye_L_closed"},{"id":"cheek_blush"}]}"#,
    );
    let pack = &host.list_packs(None).unwrap()[0];
    assert!(pack.smile && pack.blush && !pack.arms);
    write(
        &dir,
        "public/characters/f2r-a/rig.json",
        r#"{"parts":[{"id":"arm_L"},{"id":"arm_R"}]}"#,
    );
    assert!(host.list_packs(None).unwrap()[0].arms);
    assert!(host.remove_pack("upstream", None).is_err());

    // Import from a folder in the engine layout; anything outside the pack paths is ignored.
    let source = tmp.path().join("packs");
    write(
        &source,
        "src/characters/f2r-b/pack.json",
        r#"{"i18n":{"ko":{"name":"수땡"}}}"#,
    );
    write(&source, "public/characters/f2r-b/rig.json", "{}");
    write(
        &source,
        "public/characters/f2r-b/notes.txt",
        "not part of a pack",
    );
    let imported = host.import_packs(&source.to_string_lossy(), None).unwrap();
    assert_eq!(imported, ["f2r-b"]);
    assert!(!dir.join("public/characters/f2r-b/notes.txt").exists());
    assert_eq!(
        host.list_packs(None).unwrap()[1].name.as_deref(),
        Some("수땡")
    );
    assert!(host
        .import_packs(&dir.join("config").to_string_lossy(), None)
        .is_err());
    host.remove_pack("f2r-b", None).unwrap();
    host.remove_pack("f2r-a", None).unwrap();
    let left: Vec<_> = host
        .list_packs(None)
        .unwrap()
        .into_iter()
        .map(|p| p.id)
        .collect();
    assert_eq!(left, ["upstream"]);
    assert!(dir.join("src/characters/upstream/pack.json").is_file());

    let grandchild = std::fs::read_to_string(dir.join("grandchild.pid")).unwrap();
    let status = host.stop().unwrap();
    // `stop` reports the folder that was running.
    assert_eq!(status.install_dir, arg);
    assert_eq!(status.state, EngineState::Installed);
    assert!(status.port.is_none());
    assert_dies(&grandchild);
    host.stop().unwrap();

    // Exit hook: kills the engine and refuses to start another.
    let port = host.start(Some(&arg)).unwrap().port.unwrap();
    host.shutdown();
    assert!(host.start(Some(&arg)).is_err());
    assert!(port_free(port));
}

#[test]
fn a_failed_start_reports_the_log() {
    if !node_ready() {
        return;
    }
    let _ports = lock(&ENGINE_PORTS);
    let tmp = tempfile::tempdir().unwrap();
    let host = EngineHost::new(tmp.path().join("data"));
    let dir = tmp.path().join("crash");
    fake_engine(&dir, "console.error('boom-crash'); process.exit(1);");
    let err = host.start(Some(&dir.to_string_lossy())).unwrap_err();
    assert!(err.contains("boom-crash"), "{err}");

    let dir = tmp.path().join("hang");
    fake_engine(
        &dir,
        "console.log('boom-hang'); setInterval(() => {}, 1000);",
    );
    let err = host
        .start_locked(&dir, Duration::from_secs(20))
        .unwrap_err();
    assert!(err.contains("boom-hang"), "{err}");
    assert!(host.running_info().is_none());
}

fn folder_size(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| match e.file_type() {
                    Ok(t) if t.is_dir() => folder_size(&e.path()),
                    _ => e.metadata().map(|m| m.len()).unwrap_or(0),
                })
                .sum()
        })
        .unwrap_or(0)
}

/// Real GitHub download, `npm ci` and engine run (about 250 MB + 220 MB, deleted afterwards).
/// `cargo test --lib engine_host::tests::real_engine -- --ignored --nocapture`
#[test]
#[ignore]
fn real_engine() {
    let _ports = lock(&ENGINE_PORTS);
    let tmp = tempfile::tempdir().unwrap();
    let host = EngineHost::new(tmp.path().join("data"));
    let cancel = AtomicBool::new(false);
    let (node, npm) = tool_versions();
    eprintln!("node {:?} npm {:?}", node.version, npm.version);

    let t = Instant::now();
    let status = host
        .install(None, true, &cancel, &|step, done, total| {
            eprintln!("[{:6.1}s] {done}/{total} {step}", t.elapsed().as_secs_f64());
        })
        .unwrap();
    assert_eq!(status.state, EngineState::Installed);
    assert_eq!(status.installed_commit.as_deref(), Some(PINNED_COMMIT));
    let dir = PathBuf::from(&status.install_dir);
    eprintln!(
        "install {:.1}s · total {} MB · node_modules {} MB",
        t.elapsed().as_secs_f64(),
        folder_size(&dir) >> 20,
        folder_size(&dir.join("node_modules")) >> 20
    );
    // Keep the `npm_ci` step the same one the command uses.
    let _: fn(&Path, &AtomicBool) -> Result<(), String> = npm_ci;

    let t = Instant::now();
    let status = host.start(None).unwrap();
    assert_eq!(status.state, EngineState::Running);
    let port = status.port.unwrap();
    eprintln!("start {:.1}s on port {port}", t.elapsed().as_secs_f64());
    let agent = host.agent(Endpoint::Status, None).unwrap();
    assert_eq!(agent["ok"], true);
    eprintln!("status {agent}");

    let t = Instant::now();
    let status = host
        .install_pack("f2r-smoke", &small_pack("f2r-smoke", 1), None)
        .unwrap();
    assert_eq!(status.state, EngineState::Running);
    let port = status.port.unwrap();
    eprintln!(
        "pack + restart {:.1}s on port {port}",
        t.elapsed().as_secs_f64()
    );
    for path in ["rig.json", "parts/face.png"] {
        let url = format!("http://127.0.0.1:{port}/characters/f2r-smoke/{path}");
        let served = ureq::get(&url)
            .call()
            .unwrap()
            .body_mut()
            .read_to_vec()
            .unwrap();
        let on_disk = std::fs::read(dir.join("public/characters/f2r-smoke").join(path)).unwrap();
        assert_eq!(served, on_disk, "{path} is served");
    }
    let state = host.agent(
        Endpoint::State,
        Some(&serde_json::json!({"params": {"ParamAngleX": 10}})),
    );
    eprintln!("state {state:?}");
    state.unwrap();
    let interrupt = host.agent(Endpoint::Interrupt, Some(&serde_json::json!({})));
    eprintln!("interrupt {interrupt:?}");

    let t = Instant::now();
    let status = host.stop().unwrap();
    assert_eq!(status.state, EngineState::Installed);
    assert!(port_free(port), "port {port} is free after stop");
    eprintln!("stop {:.1}s, port {port} free", t.elapsed().as_secs_f64());

    let t = Instant::now();
    let status = host.uninstall(None).unwrap();
    assert_eq!(status.state, EngineState::NotInstalled);
    eprintln!("uninstall {:.1}s", t.elapsed().as_secs_f64());
}

#[test]
fn only_fixed_links_can_be_opened() {
    let host = EngineHost::new(PathBuf::new());
    assert_eq!(host.link("source", None).unwrap(), SOURCE_URL);
    assert_eq!(
        host.link("releases", None).unwrap(),
        "https://github.com/jinhoOps/flat2rig/releases/latest"
    );
    assert!(host
        .link("nodejs", None)
        .unwrap()
        .starts_with("https://nodejs.org/dist/"));
    assert!(host.link("studio", None).is_err(), "nothing is running");
    assert!(host.link("https://example.com", None).is_err());

    let guide = "https://jinhoops.github.io/flat2rig/start.html";
    assert_eq!(host.link("guide", None).unwrap(), guide);
    for anchor in ["node", "engine", "broadcast", "faq"] {
        assert_eq!(
            host.link("guide", Some(anchor)).unwrap(),
            format!("{guide}#{anchor}")
        );
    }
    for bad in ["", "download", "node&x", "../x", "https://example.com"] {
        assert!(host.link("guide", Some(bad)).is_err(), "{bad}");
    }
}

#[test]
fn chloe_is_added_updated_and_stays_removed() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("engine");
    let arg = dir.to_string_lossy().into_owned();
    let host = EngineHost::new(tmp.path().join("data"));
    assert!(
        !host.ensure_chloe(&arg).unwrap(),
        "no engine, nothing added"
    );
    fake_engine(&dir, "");
    let manifest = dir.join("src/characters/f2r-chloe/pack.json");
    let version = || -> Option<u64> {
        let value: Value = serde_json::from_slice(&std::fs::read(&manifest).ok()?).ok()?;
        value["flat2rigVersion"].as_u64()
    };

    // Missing: added, once.
    assert!(host.ensure_chloe(&arg).unwrap());
    assert_eq!(version(), Some(chloe::VERSION));
    assert!(!host.ensure_chloe(&arg).unwrap());
    let listed = host.list_packs(Some(&arg)).unwrap();
    assert_eq!(listed[0].id, "f2r-chloe");
    assert_eq!(listed[0].name.as_deref(), Some("클로이"));
    assert!(listed[0].has_rig && listed[0].smile);

    // Older: written over.
    write(
        &dir,
        "src/characters/f2r-chloe/pack.json",
        r#"{"flat2rigVersion":0}"#,
    );
    assert!(host.ensure_chloe(&arg).unwrap());
    assert_eq!(version(), Some(chloe::VERSION));

    // A pack of that name that is not ours is left alone.
    write(
        &dir,
        "src/characters/f2r-chloe/pack.json",
        r#"{"id":"f2r-chloe"}"#,
    );
    assert!(!host.ensure_chloe(&arg).unwrap());

    // Deleted by the user: not added again, until asked back.
    host.remove_pack("f2r-chloe", Some(&arg)).unwrap();
    assert!(!host.ensure_chloe(&arg).unwrap());
    assert!(!manifest.exists());
    host.restore_chloe(Some(&arg)).unwrap();
    assert_eq!(version(), Some(chloe::VERSION));
    std::fs::remove_dir_all(dir.join("src/characters/f2r-chloe")).unwrap();
    std::fs::remove_dir_all(dir.join("public/characters/f2r-chloe")).unwrap();
    assert!(
        host.ensure_chloe(&arg).unwrap(),
        "the deletion was forgotten"
    );
}

#[test]
fn a_delivered_folder_its_pack_folder_and_a_bare_layout_all_open() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("engine");
    fake_engine(&dir, FAKE_VITE);
    let host = EngineHost::new(tmp.path().join("data"));
    let arg = dir.to_string_lossy().into_owned();
    let import = |folder: &Path| host.import_packs(&folder.to_string_lossy(), Some(&arg));
    let synthetic = |root: &Path, id: &str| {
        write(root, &format!("src/characters/{id}/pack.json"), "{}");
        write(root, &format!("public/characters/{id}/rig.json"), "{}");
    };

    let delivered = tmp.path().join("final-v1");
    synthetic(&delivered.join("pack"), "f2r-given");
    write(&delivered, "screenshots/a.md", "ignored");
    assert_eq!(import(&delivered).unwrap(), ["f2r-given"]);
    assert_eq!(import(&delivered.join("pack")).unwrap(), ["f2r-given"]);
    let bare = tmp.path().join("bare");
    synthetic(&bare, "f2r-bare");
    assert_eq!(import(&bare).unwrap(), ["f2r-bare"]);
    assert!(dir.join("public/characters/f2r-given/rig.json").is_file());

    let none = import(&delivered.join("screenshots")).unwrap_err();
    assert!(none.contains("레이어 PSD 열기") && none.contains("파츠 시트 열기"));
    assert!(
        !none.contains("characters"),
        "no paths in user text: {none}"
    );

    // What the editor can open again: the top and `psd/` only.
    let sources = |folder: &Path| host.character_sources(&folder.to_string_lossy()).unwrap();
    assert_eq!(sources(&delivered), CharacterSources::default());
    write(&delivered, "deeper/x.psd", "x");
    write(&delivered, "psd/given.psd", "x");
    write(&delivered, "given.flat2rig", "x");
    let found = sources(&delivered);
    assert!(found.psd.unwrap().ends_with("given.psd"));
    assert!(found.flat2rig.unwrap().ends_with("given.flat2rig"));
    write(&delivered, "top.PSD", "x");
    assert!(sources(&delivered).psd.unwrap().ends_with("top.PSD"));
    assert!(host.character_sources("relative/path").is_err());
}

/// Local check with real result folders, which are never committed:
/// `F2R_ENGINE=<engine copy> F2R_FOLDERS=<a>;<b> cargo test real_result_folders -- --ignored --nocapture`
#[test]
#[ignore]
fn real_result_folders_install() {
    let engine = std::env::var("F2R_ENGINE").expect("F2R_ENGINE");
    let folders = std::env::var("F2R_FOLDERS").expect("F2R_FOLDERS");
    let tmp = tempfile::tempdir().unwrap();
    let host = EngineHost::new(tmp.path().to_path_buf());
    for folder in folders.split(';') {
        let ids = host.import_packs(folder, Some(&engine)).unwrap();
        println!("{folder} -> {ids:?} {:?}", host.character_sources(folder));
        let listed = host.list_packs(Some(&engine)).unwrap();
        assert!(ids
            .iter()
            .all(|id| listed.iter().any(|p| &p.id == id && p.has_rig)));
    }
}

#[test]
fn packs_tell_their_arm_limit_and_open_arms() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let pack = |id: &str, manifest: &str, parts: &[&str]| {
        write(dir, &format!("src/characters/{id}/pack.json"), manifest);
        let parts: Vec<String> = parts.iter().map(|p| format!(r#"{{"id":"{p}"}}"#)).collect();
        write(
            dir,
            &format!("public/characters/{id}/rig.json"),
            &format!(r#"{{"parts":[{}]}}"#, parts.join(",")),
        );
    };
    let pair = ["arm_L", "arm_R", "arm_L_open", "arm_R_open"];
    pack("f2r-a", r#"{"flat2rig":{"armMax":0.8}}"#, &pair);
    pack("f2r-b", r#"{"flat2rig":{"armMax":3}}"#, &pair[..3]);
    pack("f2r-c", r#"{"flat2rig":{"armMax":-1}}"#, &[]);
    pack("f2r-d", r#"{"flat2rig":{"armMax":"0.8"}}"#, &[]);
    pack("f2r-e", "not json", &[]);
    let listed: Vec<_> = super::pack::list(dir)
        .into_iter()
        .map(|p| (p.arm_max, p.open_arms))
        .collect();
    assert_eq!(
        listed,
        [
            (Some(0.8), true),
            (Some(1.0), false),
            (Some(0.0), false),
            (None, false),
            (None, false),
        ]
    );
    let json = serde_json::to_value(super::pack::list(dir)).unwrap();
    assert_eq!(json[0]["armMax"], 0.8);
    assert_eq!(json[0]["openArms"], true);
    assert!(json[3].get("armMax").is_none());
}

#[test]
fn leftover_import_folder_is_cleaned_and_only_that() {
    let app = tempfile::tempdir().unwrap();
    let host = EngineHost::new(app.path().to_path_buf());
    let dir = tempfile::tempdir().unwrap();
    let engine = dir.path();
    std::fs::write(
        engine.join("package.json"),
        format!("{{\"name\":\"{ENGINE_PACKAGE_NAME}\"}}"),
    )
    .unwrap();
    let keep = engine.join("src/characters/f2r-keep");
    std::fs::create_dir_all(&keep).unwrap();
    std::fs::write(keep.join("pack.json"), "{}").unwrap();
    let leftover = engine.join(".flat2rig-tmp/f2r-x-1/public");
    std::fs::create_dir_all(&leftover).unwrap();
    std::fs::write(leftover.join("a.png"), b"x").unwrap();

    // An import is running: kept.
    {
        let _busy = lock(&host.ops);
        assert!(!host.clean_leftovers(engine));
        assert!(engine.join(".flat2rig-tmp").exists());
    }
    assert!(host.clean_leftovers(engine));
    assert!(!engine.join(".flat2rig-tmp").exists());
    assert!(keep.join("pack.json").exists());
    assert!(engine.join("package.json").exists());
    // Nothing left: not an error.
    assert!(!host.clean_leftovers(engine));
}

#[test]
fn leftovers_are_not_touched_outside_an_engine_folder() {
    let app = tempfile::tempdir().unwrap();
    let host = EngineHost::new(app.path().to_path_buf());
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join(".flat2rig-tmp/x")).unwrap();
    assert!(!host.clean_leftovers(dir.path()));
    assert!(dir.path().join(".flat2rig-tmp/x").exists());
}

#[test]
fn packs_tell_their_rest_arms_and_arm_angles() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let pack = |id: &str, manifest: &str, parts: &[&str]| {
        write(dir, &format!("src/characters/{id}/pack.json"), manifest);
        let parts: Vec<String> = parts.iter().map(|p| format!(r#"{{"id":"{p}"}}"#)).collect();
        write(
            dir,
            &format!("public/characters/{id}/rig.json"),
            &format!(r#"{{"parts":[{}]}}"#, parts.join(",")),
        );
    };
    let all = [
        "arm_L",
        "arm_R",
        "arm_L_open",
        "arm_R_open",
        "arm_L_rest",
        "arm_R_rest",
    ];
    pack(
        "f2r-a",
        r#"{"flat2rig":{"armPoses":{"rest":5,"open":{"angle":"x"},"clasped":300}}}"#,
        &all,
    );
    pack(
        "f2r-b",
        r#"{"flat2rig":{"armPoses":{"open":{"angle":140.5,"min":-10,"max":0}}}}"#,
        &all[..5],
    );
    pack("f2r-c", "{}", &all[..4]);
    let listed = super::pack::list(dir);
    let got: Vec<_> = listed
        .iter()
        .map(|p| (p.open_arms, p.rest_arms, p.arm_pose_deg.clone()))
        .collect();
    let open = |angle, min, max| {
        Some(super::pack::OpenPoseDeg {
            angle,
            min,
            max,
            r#ref: None,
        })
    };
    let deg = |rest, clasped, open| {
        Some(super::pack::ArmPoseDeg {
            rest,
            clasped,
            open,
        })
    };
    assert_eq!(
        got,
        [
            (true, true, deg(Some(5.0), None, None)),
            (
                true,
                false,
                deg(None, None, open(Some(140.5), Some(-10.0), Some(0.0)))
            ),
            (true, false, None),
        ]
    );
    let json = serde_json::to_value(&listed).unwrap();
    assert_eq!(json[0]["restArms"], true);
    assert_eq!(json[0]["armPoseDeg"], serde_json::json!({"rest": 5.0}));
    assert!(json[2].get("armPoseDeg").is_none());
}

#[test]
fn packs_carry_their_motions_and_drop_malformed_ones() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    write(
        dir,
        "src/characters/f2r-m/pack.json",
        r#"{"flat2rig":{"motions":[
            {"id":"idle","name":"대기","loop":true,"clips":[{"keyframes":[
                {"t":2,"ease":"easeInOut","params":{"ParamAngleX":6,"ParamBreath":1}},
                {"t":0,"ease":"bounce","params":{"ParamAngleX":0,"bad id":1,"ParamX":"y"}}
            ]}]},
            {"id":"greet","clips":[
                {"arms":{"R":"open","L":"wave"},"keyframes":[{"t":0,"params":{"ParamArmR":0}},{"t":1,"params":{"ParamArmR":-0.5}}]},
                {"keyframes":[{"t":0,"params":{"ParamArmR":0}}]}
            ]},
            {"id":"idle","clips":[{"keyframes":[{"t":1,"params":{"ParamAngleX":1}}]}]},
            {"id":"Bad Id","clips":[{"keyframes":[{"t":1,"params":{"ParamAngleX":1}}]}]},
            {"id":"empty","clips":[{"keyframes":[{"t":99,"params":{"ParamAngleX":1}}]}]}
        ]}}"#,
    );
    write(dir, "public/characters/f2r-m/rig.json", r#"{"parts":[]}"#);
    write(dir, "src/characters/f2r-n/pack.json", "{}");
    let listed = super::pack::list(dir);
    let motions = &listed[0].motions;
    let summary: Vec<_> = motions
        .iter()
        .map(|m| (m.id.as_str(), m.name.as_str(), m.r#loop, m.clips.len()))
        .collect();
    assert_eq!(
        summary,
        [("idle", "대기", true, 1), ("greet", "greet", false, 1)]
    );
    let idle = &motions[0].clips[0];
    let times: Vec<_> = idle.keyframes.iter().map(|k| k.t).collect();
    assert_eq!(times, [0.0, 2.0]);
    assert_eq!(idle.keyframes[0].ease, None);
    let ids: Vec<_> = idle.keyframes[0].params.keys().collect();
    assert_eq!(ids, ["ParamAngleX"]);
    let json = serde_json::to_value(&listed).unwrap();
    assert_eq!(
        json[0]["motions"][1]["clips"][0]["arms"],
        serde_json::json!({"R": "open"})
    );
    assert_eq!(json[0]["motions"][0]["loop"], true);
    assert!(json[1].get("motions").is_none());
}

#[test]
fn packs_carry_what_can_be_worn_and_drop_parts_the_rig_lacks() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    write(
        dir,
        "src/characters/f2r-w/pack.json",
        r#"{"flat2rig":{"wear":{
            "items":[
                {"id":"hood","name":"후드","parts":["hood","gone"],"swapOff":{"hair":"hair_bare","gone":"hair"}},
                {"id":"bow","parts":["bow"],"needs":"hood","on":false},
                {"id":"ghost","parts":["gone"]},
                {"id":"hood","parts":["bow"]}
            ],
            "outfits":[{"id":"a","name":"기본"},{"id":"b","swap":{"top":"top_b","arm":"gone"},
                "parts":["bow","gone"],"hide":["hair"],"swing":{"item":"hood","hide":["gone"],"turn":[[0,0],[500,80],[900,0]],"held":[[100,["arm","gone"]],[800,[]]],"skill":{"cuts":[100,800,900],"lasts":[200,900,200],"fromOpen":[[0,["bow","gone"]]],"move":{"ParamBodyPosX":[[0,0],[500,3]],"ParamMouthOpenY":[[0,0],[500,1]],"ParamArmL":[[0,0]]}}}},
                {"id":"d","swing":{"item":"hood","turn":[[0,0],[500,0]],"held":[[100,["arm"]]],"skill":{"cuts":[800,100,900]}}},{"id":"c","swing":{"item":"hood","turn":[[0,0],[500,900]],"held":[[100,["arm"]]]}},{"id":"Bad Id"}]
        }}}"#,
    );
    write(
        dir,
        "public/characters/f2r-w/rig.json",
        r#"{"parts":[{"id":"hood"},{"id":"bow"},{"id":"hair"},{"id":"hair_bare","visible":false},{"id":"top","visible":true},{"id":"top_b"},{"id":"arm"}]}"#,
    );
    write(dir, "src/characters/f2r-x/pack.json", "{}");
    let json = serde_json::to_value(super::pack::list(dir)).unwrap();
    assert_eq!(
        json[0]["wear"],
        serde_json::json!({
            "items": [
                {"id": "hood", "name": "후드", "parts": ["hood"], "on": true, "swapOff": {"hair": "hair_bare"}},
                {"id": "bow", "name": "bow", "parts": ["bow"], "on": false, "needs": "hood"}
            ],
            "outfits": [
                {"id": "a", "name": "기본"},
                {"id": "b", "name": "b", "swap": {"top": "top_b"}, "parts": ["bow"], "hide": ["hair"],
                 "swing": {"item": "hood", "hide": [], "turn": [[0.0, 0.0], [500.0, 80.0], [900.0, 0.0]], "held": [[100.0, ["arm"]], [800.0, []]],
                    "skill": {"cuts": [100.0, 800.0, 900.0], "lasts": [200.0, 900.0, 200.0], "fromOpen": [[0.0, ["bow"]]], "move": {"ParamBodyPosX": [[0.0, 0.0], [500.0, 1.0]]}}}},
                {"id": "d", "name": "d"},
                {"id": "c", "name": "c"}
            ]
        })
    );
    assert!(json[1].get("wear").is_none());
    assert_eq!(json[0]["hidden"], serde_json::json!(["hair_bare"]));
    assert_eq!(json[1]["hidden"], serde_json::json!([]));
}
