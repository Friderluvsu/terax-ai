use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use crate::modules::lsp;

const QUICK_TUNNEL_SUFFIX: &str = ".trycloudflare.com";
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
pub const RECONNECT_GRACE: Duration = Duration::from_secs(20);
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
pub const PROBE_INTERVAL: Duration = Duration::from_millis(1500);
const ERROR_CHARS: usize = 300;

pub fn find_cloudflared() -> Option<PathBuf> {
    lsp::env::resolve_binary("cloudflared").or_else(|| {
        [
            "/opt/homebrew/bin/cloudflared",
            "/usr/local/bin/cloudflared",
        ]
        .into_iter()
        .map(PathBuf::from)
        .find(|path| path.is_file())
    })
}

pub fn args(port: u16, http2: bool) -> Vec<String> {
    let mut args: Vec<String> = ["tunnel", "--no-autoupdate"]
        .into_iter()
        .map(String::from)
        .collect();
    if http2 {
        args.extend(["--protocol".into(), "http2".into()]);
    }
    args.extend(["--url".into(), format!("http://127.0.0.1:{port}")]);
    args
}

pub fn command(binary: &Path, port: u16, http2: bool) -> Command {
    let mut command = Command::new(binary);
    command
        .args(args(port, http2))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    command
}

#[derive(Debug, PartialEq, Eq)]
pub enum LogEvent {
    Url(String),
    Registered(u32),
    Unregistered(u32),
    QuicFailure,
    Error(String),
}

/// Maps one cloudflared log line to the events the supervisor acts on.
pub fn classify(line: &str) -> Vec<LogEvent> {
    let mut events = Vec::new();
    if let Some(url) = parse_quick_tunnel_url(line) {
        events.push(LogEvent::Url(url));
    }
    let index = conn_index(line);
    if line.contains("Unregistered tunnel connection")
        || line.contains("Connection terminated")
        || line.contains("Lost connection with the edge")
    {
        events.extend(index.map(LogEvent::Unregistered));
    } else if line.contains("Registered tunnel connection") {
        events.extend(index.map(LogEvent::Registered));
    }
    let error = line.contains(" ERR ");
    if error || line.contains(" WRN ") {
        let lower = line.to_ascii_lowercase();
        if lower.contains("quic")
            && (lower.contains("failed to dial") || lower.contains("udp to port 7844"))
        {
            events.push(LogEvent::QuicFailure);
        }
    }
    if error {
        events.push(LogEvent::Error(
            line.trim().chars().take(ERROR_CHARS).collect(),
        ));
    }
    events
}

fn conn_index(line: &str) -> Option<u32> {
    const KEY: &str = "connIndex=";
    let rest = &line[line.find(KEY)? + KEY.len()..];
    let digits = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    rest[..digits].parse().ok().filter(|index| *index < 32)
}

#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    Wait,
    Probe(String),
    Ready,
    Reconnecting,
    SwitchToHttp2,
    Fail(String),
}

/// Decisions for one cloudflared process. The link is published only after an
/// edge connection registers and the public URL answers, because cloudflared
/// prints the URL before it has any connection (Cloudflare error 1033).
#[derive(Debug, Default)]
pub struct Attempt {
    http2: bool,
    url: Option<String>,
    live: u32,
    probed: bool,
    last_error: Option<String>,
}

impl Attempt {
    pub fn new(http2: bool) -> Self {
        Self {
            http2,
            ..Self::default()
        }
    }

    pub fn url(&self) -> Option<&str> {
        self.url.as_deref()
    }

    pub fn on_event(&mut self, event: LogEvent) -> Step {
        match event {
            LogEvent::Url(url) => {
                if self.url.is_none() {
                    self.url = Some(url);
                }
                self.probe_step()
            }
            LogEvent::Registered(index) => {
                let was_down = self.live == 0;
                self.live |= 1 << index;
                match (self.probed, was_down) {
                    (false, _) => self.probe_step(),
                    (true, true) => Step::Ready,
                    (true, false) => Step::Wait,
                }
            }
            LogEvent::Unregistered(index) => {
                let had = self.live != 0;
                self.live &= !(1 << index);
                if self.probed && had && self.live == 0 {
                    Step::Reconnecting
                } else {
                    Step::Wait
                }
            }
            LogEvent::QuicFailure if !self.http2 && !self.probed && self.live == 0 => {
                Step::SwitchToHttp2
            }
            LogEvent::QuicFailure => Step::Wait,
            LogEvent::Error(line) => {
                self.last_error = Some(line);
                Step::Wait
            }
        }
    }

    /// The current phase's deadline passed: the connect window before the
    /// first probe, or the reconnect grace after every connection dropped.
    pub fn on_timeout(&self) -> Step {
        if !self.probed {
            if !self.http2 {
                return Step::SwitchToHttp2;
            }
            return Step::Fail(self.failure("Could not connect to Cloudflare"));
        }
        if self.live == 0 {
            return Step::Fail(self.failure("Lost connection to Cloudflare"));
        }
        Step::Wait
    }

    pub fn on_probe(&mut self, ok: bool) -> Step {
        if !ok {
            return Step::Fail(self.failure("The tunnel link did not become reachable"));
        }
        self.probed = true;
        if self.live == 0 {
            Step::Reconnecting
        } else {
            Step::Ready
        }
    }

    pub fn on_exit(&mut self) -> String {
        self.last_error
            .take()
            .unwrap_or_else(|| "cloudflared exited".into())
    }

    fn probe_step(&self) -> Step {
        match (&self.url, self.live != 0) {
            (Some(url), true) => Step::Probe(url.clone()),
            _ => Step::Wait,
        }
    }

    fn failure(&self, summary: &str) -> String {
        match &self.last_error {
            Some(line) => format!("{summary}: {line}"),
            None => summary.to_string(),
        }
    }
}

pub fn healthz_url(public_url: &str) -> String {
    format!("{public_url}/healthz")
}

pub fn is_healthy(status: u16, body: &[u8]) -> bool {
    status == 200 && body.trim_ascii() == b"ok"
}

/// Extracts the assigned quick tunnel URL from a cloudflared log line.
pub fn parse_quick_tunnel_url(line: &str) -> Option<String> {
    line.match_indices("https://").find_map(|(start, scheme)| {
        let rest = &line[start + scheme.len()..];
        let host_len = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '.'))
            .unwrap_or(rest.len());
        let host = &rest[..host_len];
        let label = host.strip_suffix(QUICK_TUNNEL_SUFFIX)?;
        let valid = !label.is_empty()
            && label != "api"
            && label
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
        valid.then(|| format!("https://{host}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str = "https://brave-cat-sun-moon.trycloudflare.com";

    #[test]
    fn extracts_quick_tunnel_url_from_banner() {
        let line = "2026-11-02T10:00:00Z INF |  https://brave-cat-sun-moon.trycloudflare.com                    |";
        assert_eq!(parse_quick_tunnel_url(line).as_deref(), Some(URL));
    }

    #[test]
    fn ignores_other_hosts_and_api_endpoint() {
        assert_eq!(
            parse_quick_tunnel_url("see https://developers.cloudflare.com/x"),
            None
        );
        assert_eq!(
            parse_quick_tunnel_url("https://api.trycloudflare.com/tunnel"),
            None
        );
        assert_eq!(
            parse_quick_tunnel_url("https://evil.trycloudflare.com.attacker.io"),
            None
        );
        assert_eq!(
            parse_quick_tunnel_url("https://a.b.trycloudflare.com"),
            None
        );
        assert_eq!(parse_quick_tunnel_url("no url here"), None);
        assert_eq!(
            parse_quick_tunnel_url(
                "INF Thank you for trying Cloudflare Tunnel (https://www.cloudflare.com/website-terms/) \
                 then https://developers.cloudflare.com/cloudflare-one/connections/connect-apps"
            ),
            None
        );
        assert_eq!(
            parse_quick_tunnel_url(
                "terms https://www.cloudflare.com/x then https://ok-1.trycloudflare.com |"
            )
            .as_deref(),
            Some("https://ok-1.trycloudflare.com")
        );
    }

    #[test]
    fn passes_http2_only_when_asked() {
        assert_eq!(
            args(4100, false),
            [
                "tunnel",
                "--no-autoupdate",
                "--url",
                "http://127.0.0.1:4100"
            ]
        );
        assert_eq!(
            args(4100, true),
            [
                "tunnel",
                "--no-autoupdate",
                "--protocol",
                "http2",
                "--url",
                "http://127.0.0.1:4100"
            ]
        );
    }

    #[test]
    fn classifies_connection_lifecycle_lines() {
        assert_eq!(
            classify(
                "2026-12-03T10:00:01Z INF Registered tunnel connection connIndex=2 \
                 connection=6f1c event=0 ip=198.41.200.13 location=ams07 protocol=quic"
            ),
            [LogEvent::Registered(2)]
        );
        assert_eq!(
            classify(
                "2026-12-03T10:00:01Z INF Unregistered tunnel connection connIndex=1 event=0 ip=1.2.3.4"
            ),
            [LogEvent::Unregistered(1)]
        );
        let terminated = "2026-12-03T10:00:01Z ERR Connection terminated error=\"x\" connIndex=0";
        assert_eq!(
            classify(terminated),
            [
                LogEvent::Unregistered(0),
                LogEvent::Error(terminated.into())
            ]
        );
        assert_eq!(
            classify("2026-12-03T10:00:01Z INF Registered tunnel connection connIndex=99"),
            []
        );
        assert_eq!(
            classify("2026-12-03T10:00:00Z INF Initial protocol quic"),
            []
        );
    }

    #[test]
    fn detects_quic_dial_failures() {
        let dial = "2026-12-03T10:00:05Z ERR Failed to dial a quic connection \
                    error=\"failed to dial to edge with quic: timeout: no recent network activity\" \
                    connIndex=0 event=0 ip=198.41.192.227";
        let events = classify(dial);
        assert_eq!(events[0], LogEvent::QuicFailure);
        assert!(matches!(events[1], LogEvent::Error(_)));
        let udp = "2026-12-03T10:00:05Z WRN If this log occurs persistently, and cloudflared is \
                   unable to connect to Cloudflare Network with `quic` protocol, then most likely \
                   your machine/network is getting its egress UDP to port 7844 (or others) blocked";
        assert_eq!(classify(udp), [LogEvent::QuicFailure]);
    }

    #[test]
    fn link_is_ready_only_after_registration_and_probe() {
        let mut attempt = Attempt::new(false);
        assert_eq!(attempt.on_event(LogEvent::Url(URL.into())), Step::Wait);
        assert_eq!(
            attempt.on_event(LogEvent::Registered(0)),
            Step::Probe(URL.into())
        );
        assert_eq!(attempt.on_probe(true), Step::Ready);
        assert_eq!(attempt.on_event(LogEvent::Registered(1)), Step::Wait);
        assert_eq!(attempt.url(), Some(URL));

        let mut attempt = Attempt::new(false);
        assert_eq!(attempt.on_event(LogEvent::Registered(0)), Step::Wait);
        assert_eq!(
            attempt.on_event(LogEvent::Url(URL.into())),
            Step::Probe(URL.into())
        );
        assert_eq!(
            attempt.on_probe(false),
            Step::Fail("The tunnel link did not become reachable".into())
        );
    }

    #[test]
    fn quic_trouble_switches_to_http2_once() {
        let mut attempt = Attempt::new(false);
        attempt.on_event(LogEvent::Url(URL.into()));
        assert_eq!(attempt.on_event(LogEvent::QuicFailure), Step::SwitchToHttp2);
        assert_eq!(Attempt::new(false).on_timeout(), Step::SwitchToHttp2);

        let mut attempt = Attempt::new(true);
        assert_eq!(attempt.on_event(LogEvent::QuicFailure), Step::Wait);
        attempt.on_event(LogEvent::Error("ERR boom".into()));
        assert_eq!(
            attempt.on_timeout(),
            Step::Fail("Could not connect to Cloudflare: ERR boom".into())
        );
        assert_eq!(attempt.on_exit(), "ERR boom");

        let mut attempt = Attempt::new(false);
        attempt.on_event(LogEvent::Registered(0));
        assert_eq!(attempt.on_event(LogEvent::QuicFailure), Step::Wait);
    }

    #[test]
    fn losing_every_connection_reconnects_then_fails() {
        let mut attempt = Attempt::new(false);
        attempt.on_event(LogEvent::Url(URL.into()));
        attempt.on_event(LogEvent::Registered(0));
        attempt.on_event(LogEvent::Registered(3));
        attempt.on_probe(true);
        assert_eq!(attempt.on_event(LogEvent::Unregistered(0)), Step::Wait);
        assert_eq!(attempt.on_timeout(), Step::Wait);
        assert_eq!(
            attempt.on_event(LogEvent::Unregistered(3)),
            Step::Reconnecting
        );
        assert_eq!(attempt.on_event(LogEvent::Unregistered(3)), Step::Wait);
        assert_eq!(attempt.on_event(LogEvent::Registered(2)), Step::Ready);
        attempt.on_event(LogEvent::Unregistered(2));
        assert_eq!(
            attempt.on_timeout(),
            Step::Fail("Lost connection to Cloudflare".into())
        );
        assert_eq!(attempt.on_exit(), "cloudflared exited");
    }

    #[test]
    fn health_check_requires_the_exact_reply() {
        assert_eq!(healthz_url(URL), format!("{URL}/healthz"));
        assert!(is_healthy(200, b"ok"));
        assert!(is_healthy(200, b"ok\n"));
        assert!(!is_healthy(530, b"ok"));
        assert!(!is_healthy(200, b"error code: 1033"));
    }
}
