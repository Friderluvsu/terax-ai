use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use crate::modules::lsp;

pub const READY_AFTER: Duration = Duration::from_millis(2500);
const MAX_HOST_LEN: usize = 253;
const MAX_URL_LEN: usize = 2048;
const STDERR_TAIL_CHARS: usize = 300;
const BACKOFF_BASE_SECS: u64 = 3;
const BACKOFF_MAX_SECS: u64 = 60;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelayConfig {
    pub host: String,
    pub remote_port: u16,
    pub public_url: String,
}

pub fn validate(host: &str, remote_port: u16, public_url: &str) -> Result<RelayConfig, String> {
    let host_ok = !host.is_empty()
        && host.len() <= MAX_HOST_LEN
        && !host.starts_with('-')
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'@' | b'-'));
    if !host_ok {
        return Err("invalid relay host".into());
    }
    if remote_port < 1024 {
        return Err("relay port must be between 1024 and 65535".into());
    }
    Ok(RelayConfig {
        host: host.to_string(),
        remote_port,
        public_url: normalize_public_url(public_url).ok_or("invalid relay public URL")?,
    })
}

pub fn normalize_public_url(url: &str) -> Option<String> {
    if url.len() > MAX_URL_LEN {
        return None;
    }
    let authority = url.strip_prefix("https://")?.trim_end_matches('/');
    let valid = !authority.is_empty()
        && !authority.starts_with(['.', '-', ':'])
        && authority
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b':'));
    valid.then(|| format!("https://{authority}"))
}

pub fn ssh_args(config: &RelayConfig, local_port: u16) -> Vec<String> {
    let mut args: Vec<String> = [
        "-N",
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=3",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "ControlMaster=no",
        "-o",
        "ControlPath=none",
        "-R",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    args.push(format!(
        "127.0.0.1:{}:127.0.0.1:{local_port}",
        config.remote_port
    ));
    args.push(config.host.clone());
    args
}

pub fn find_ssh() -> Option<PathBuf> {
    let system = Path::new("/usr/bin/ssh");
    if cfg!(unix) && system.is_file() {
        return Some(system.to_path_buf());
    }
    lsp::env::resolve_binary("ssh")
}

pub fn command(ssh: &Path, config: &RelayConfig, local_port: u16) -> Command {
    let mut command = Command::new(ssh);
    command
        .args(ssh_args(config, local_port))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    command
}

pub fn backoff(attempt: u32) -> Duration {
    let factor = 1_u64.checked_shl(attempt.min(16)).unwrap_or(u64::MAX);
    Duration::from_secs(
        BACKOFF_BASE_SECS
            .saturating_mul(factor)
            .min(BACKOFF_MAX_SECS),
    )
}

pub fn push_tail(tail: &mut String, line: &str) {
    let line = line.trim();
    if line.is_empty() {
        return;
    }
    if !tail.is_empty() {
        tail.push('\n');
    }
    tail.push_str(line);
    let excess = tail.chars().count().saturating_sub(STDERR_TAIL_CHARS);
    if excess > 0 {
        let cut = tail
            .char_indices()
            .nth(excess)
            .map_or(tail.len(), |(index, _)| index);
        tail.drain(..cut);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> RelayConfig {
        validate("oracle", 18022, "https://term.svvs.dev/").expect("valid relay")
    }

    #[test]
    fn builds_the_exact_reverse_tunnel_command() {
        assert_eq!(
            ssh_args(&config(), 50123),
            [
                "-N",
                "-T",
                "-o",
                "BatchMode=yes",
                "-o",
                "ExitOnForwardFailure=yes",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
                "-o",
                "ConnectTimeout=10",
                "-o",
                "ControlMaster=no",
                "-o",
                "ControlPath=none",
                "-R",
                "127.0.0.1:18022:127.0.0.1:50123",
                "oracle",
            ]
        );
    }

    #[test]
    fn host_cannot_inject_options_or_shell_syntax() {
        for host in [
            "",
            "-oProxyCommand=x",
            "-",
            "a b",
            "a;b",
            "a$(b)",
            "a/b",
            "a\nb",
            "host:22",
            &"a".repeat(254),
        ] {
            assert!(validate(host, 18022, "https://x.dev").is_err(), "{host:?}");
        }
        for host in ["oracle", "ubuntu@1.2.3.4", "my_host.example-1.com"] {
            assert!(validate(host, 18022, "https://x.dev").is_ok(), "{host:?}");
        }
        assert!(validate(&"a".repeat(253), 18022, "https://x.dev").is_ok());
    }

    #[test]
    fn remote_port_must_be_unprivileged() {
        assert!(validate("oracle", 0, "https://x.dev").is_err());
        assert!(validate("oracle", 1023, "https://x.dev").is_err());
        assert!(validate("oracle", 1024, "https://x.dev").is_ok());
        assert!(validate("oracle", 65535, "https://x.dev").is_ok());
    }

    #[test]
    fn public_url_is_a_bare_https_origin() {
        assert_eq!(config().public_url, "https://term.svvs.dev");
        assert_eq!(
            validate("oracle", 18022, "https://term.svvs.dev:8443///")
                .expect("port")
                .public_url,
            "https://term.svvs.dev:8443"
        );
        for url in [
            "http://term.svvs.dev",
            "https://",
            "https:///",
            "term.svvs.dev",
            "https://term.svvs.dev/path",
            "https://term.svvs.dev?x=1",
            "https://term.svvs.dev#k=1",
            "https://term svvs.dev",
            "https://term.svvs.dev\"",
            "https://term.svvs.dev'",
            "https://user@term.svvs.dev",
            " https://term.svvs.dev",
        ] {
            assert!(validate("oracle", 18022, url).is_err(), "{url:?}");
        }
    }

    #[test]
    fn backoff_doubles_from_three_seconds_and_caps_at_a_minute() {
        let secs: Vec<u64> = (0..8).map(|attempt| backoff(attempt).as_secs()).collect();
        assert_eq!(secs, [3, 6, 12, 24, 48, 60, 60, 60]);
        assert_eq!(backoff(u32::MAX).as_secs(), 60);
    }

    #[test]
    fn stderr_tail_keeps_the_last_characters() {
        let mut tail = String::new();
        push_tail(&mut tail, "  ");
        assert!(tail.is_empty());
        push_tail(&mut tail, "first");
        push_tail(&mut tail, "second");
        assert_eq!(tail, "first\nsecond");
        push_tail(&mut tail, &"\u{e9}".repeat(400));
        assert_eq!(tail.chars().count(), 300);
        assert!(tail.chars().all(|c| c == '\u{e9}'));
    }
}
