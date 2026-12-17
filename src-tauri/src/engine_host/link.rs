//! The few pages the engine screens may open in the default browser. No arbitrary URLs.

use super::process::{base_url, hidden_command};
use super::{EngineHost, SOURCE_URL};
use std::path::Path;

/// nodejs.org's download page offers the newest LTS (26), which the engine does not support, so
/// this is the 24 installer itself. Keep in step with `src/start/links.ts`.
const NODE_URL: &str = if cfg!(windows) {
    "https://nodejs.org/dist/v24.24.0/node-v24.24.0-x64.msi"
} else {
    "https://nodejs.org/dist/latest-v24.x/"
};
const GUIDE_URL: &str = "https://jinhoops.github.io/flat2rig/start.html";
const GUIDE_ANCHORS: [&str; 4] = ["node", "engine", "broadcast", "faq"];
/// Where a new version can be downloaded by hand when the in-app update cannot install it.
const RELEASES_URL: &str = "https://github.com/jinhoOps/flat2rig/releases/latest";

impl EngineHost {
    pub(super) fn link(&self, target: &str, anchor: Option<&str>) -> Result<String, String> {
        match target {
            "nodejs" => Ok(NODE_URL.into()),
            "guide" => match anchor {
                None => Ok(GUIDE_URL.into()),
                Some(a) if GUIDE_ANCHORS.contains(&a) => Ok(format!("{GUIDE_URL}#{a}")),
                Some(_) => Err("열 수 없는 링크입니다.".into()),
            },
            "source" => Ok(SOURCE_URL.into()),
            "releases" => Ok(RELEASES_URL.into()),
            "studio" => self
                .running_info()
                .filter(|(_, _, ready)| *ready)
                .map(|(_, port, _)| base_url(port))
                .ok_or_else(|| "엔진이 실행 중이 아닙니다.".to_string()),
            _ => Err("열 수 없는 링크입니다.".into()),
        }
    }

    pub fn open_link(&self, target: &str, anchor: Option<&str>) -> Result<(), String> {
        let url = self.link(target, anchor)?;
        let (program, args): (&str, &[&str]) = if cfg!(windows) {
            ("rundll32", &["url.dll,FileProtocolHandler"])
        } else if cfg!(target_os = "macos") {
            ("open", &[])
        } else {
            ("xdg-open", &[])
        };
        hidden_command(Path::new(program))
            .args(args)
            .arg(url)
            .spawn()
            .map(drop)
            .map_err(|e| format!("브라우저를 열 수 없습니다: {e}"))
    }
}
