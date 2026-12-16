//! The few pages the engine screens may open in the default browser. No arbitrary URLs.

use super::process::{base_url, hidden_command};
use super::{EngineHost, SOURCE_URL};
use std::path::Path;

impl EngineHost {
    pub(super) fn link(&self, target: &str) -> Result<String, String> {
        match target {
            "nodejs" => Ok("https://nodejs.org/ko/download".into()),
            "source" => Ok(SOURCE_URL.into()),
            "studio" => self
                .running_info()
                .filter(|(_, _, ready)| *ready)
                .map(|(_, port, _)| base_url(port))
                .ok_or_else(|| "엔진이 실행 중이 아닙니다.".to_string()),
            _ => Err("열 수 없는 링크입니다.".into()),
        }
    }

    pub fn open_link(&self, target: &str) -> Result<(), String> {
        let url = self.link(target)?;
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
