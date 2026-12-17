//! Relays the engine's agent API. The webview's Origin is refused by the engine, so Rust sends
//! the requests (without an Origin header), to these fixed loopback paths only.

use super::process::base_url;
use super::EngineHost;
use serde_json::Value;
use std::io::Read;
use std::time::Duration;

const MAX_BODY_BYTES: usize = 1024 * 1024;
const RELAY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug)]
pub(super) enum Endpoint {
    Status,
    State,
    Perform,
    Interrupt,
    /// How many studio tabs and OBS pages are connected.
    ObsStatus,
    IphoneStatus,
    IphoneConnect,
    IphoneDisconnect,
    /// The state the engine hands every page that opens without a studio; its `characterId` wins
    /// over the page's `char`.
    IphoneControl,
}

impl Endpoint {
    fn path(self) -> &'static str {
        match self {
            Endpoint::Status => "/api/agent/status",
            Endpoint::State => "/api/agent/state",
            Endpoint::Perform => "/api/agent/perform",
            Endpoint::Interrupt => "/api/agent/interrupt",
            Endpoint::ObsStatus => "/api/obs/status",
            Endpoint::IphoneStatus => "/api/iphone/status",
            Endpoint::IphoneConnect => "/api/iphone/connect",
            Endpoint::IphoneDisconnect => "/api/iphone/disconnect",
            Endpoint::IphoneControl => "/api/iphone/control",
        }
    }
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        // Loopback only: no environment proxy, no redirects elsewhere.
        .proxy(None)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .http_status_as_error(false)
        .build()
        .into()
}

/// GET for `body == None`, else a JSON POST.
pub(super) fn request(
    base: &str,
    endpoint: Endpoint,
    body: Option<&Value>,
    timeout: Duration,
) -> Result<Value, String> {
    let url = format!("{base}{}", endpoint.path());
    let fail = |e: String| format!("엔진에 요청할 수 없습니다: {e}");
    let agent = agent(timeout);
    let mut resp = match body {
        None => agent.get(&url).call(),
        Some(body) => {
            let bytes = serde_json::to_vec(body).map_err(|e| fail(e.to_string()))?;
            if bytes.len() > MAX_BODY_BYTES {
                return Err(fail("요청이 너무 큽니다.".into()));
            }
            agent
                .post(&url)
                .header("Content-Type", "application/json")
                .send(&bytes[..])
        }
    }
    .map_err(|e| fail(e.to_string()))?;
    let status = resp.status();
    let mut text = Vec::new();
    resp.body_mut()
        .as_reader()
        .take(MAX_BODY_BYTES as u64)
        .read_to_end(&mut text)
        .map_err(|e| fail(e.to_string()))?;
    if !status.is_success() {
        let detail: String = String::from_utf8_lossy(&text).chars().take(300).collect();
        return Err(format!("엔진이 요청을 거부했습니다({status}): {detail}"));
    }
    serde_json::from_slice(&text).map_err(|_| fail("JSON 응답이 아닙니다.".into()))
}

pub(super) fn is_ready(port: u16) -> bool {
    request(
        &base_url(port),
        Endpoint::Status,
        None,
        Duration::from_secs(2),
    )
    .is_ok_and(|v| v["ok"] == true)
}

impl EngineHost {
    pub(super) fn agent(&self, endpoint: Endpoint, body: Option<&Value>) -> Result<Value, String> {
        let port = self
            .running_info()
            .filter(|(_, _, ready)| *ready)
            .map(|(_, port, _)| port)
            .ok_or_else(|| "엔진이 실행 중이 아닙니다.".to_string())?;
        request(&base_url(port), endpoint, body, RELAY_TIMEOUT)
    }
}
