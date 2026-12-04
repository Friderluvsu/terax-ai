use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use shared_child::SharedChild;

use super::tunnel::{self, Attempt, LogEvent, Step};
use super::{
    emit_status, notify, qr_svg, relay, with_server, MobileState, TunnelInfo, TunnelKind,
    TunnelState,
};

pub const DETAIL_CONNECTING: &str = "Connecting to Cloudflare";
const DETAIL_HTTP2: &str = "Retrying over HTTP/2";
const DETAIL_DNS: &str = "Waiting for DNS";
const DETAIL_RECONNECTING: &str = "Reconnecting to Cloudflare";
const PROBE_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_PROBE_BYTES: usize = 64;

enum End {
    Gone,
    Http2,
    Failed(String),
}

/// Supervises cloudflared for one phone access server: publishes the link
/// once it is reachable and restarts the tunnel with backoff when it is not.
pub struct QuickRun {
    pub app: tauri::AppHandle,
    pub state: MobileState,
    pub generation: u64,
    pub port: u16,
    pub binary: PathBuf,
    pub token: Arc<str>,
    pub stop: Receiver<()>,
}

impl QuickRun {
    pub fn run(self) {
        let mut attempt = 0_u32;
        loop {
            let http2 = self.state.0.quick_http2.load(Ordering::Acquire);
            match self.session(http2, &mut attempt) {
                End::Gone => return,
                End::Http2 => {
                    log::info!("phone access: QUIC to Cloudflare failed, using HTTP/2");
                    self.state.0.quick_http2.store(true, Ordering::Release);
                    if !self.update(|tunnel| *tunnel = starting(DETAIL_HTTP2)) {
                        return;
                    }
                }
                End::Failed(error) => {
                    let delay = relay::backoff(attempt);
                    log::warn!("phone access: cloudflared failed: {error}");
                    let failed = self.update(|tunnel| {
                        *tunnel = TunnelInfo {
                            state: TunnelState::Failed,
                            error: Some(error),
                            detail: Some(format!("Retrying in {} s", delay.as_secs())),
                            ..TunnelInfo::default()
                        }
                    });
                    if !failed {
                        return;
                    }
                    match self.stop.recv_timeout(delay) {
                        Err(RecvTimeoutError::Timeout) => {}
                        _ => return,
                    }
                    attempt = attempt.saturating_add(1);
                    if !self.update(|tunnel| *tunnel = starting(DETAIL_CONNECTING)) {
                        return;
                    }
                }
            }
        }
    }

    fn update(&self, change: impl FnOnce(&mut TunnelInfo)) -> bool {
        let updated = with_server(&self.state, self.generation, |server| {
            change(&mut server.tunnel)
        });
        if updated {
            emit_status(&self.app, &self.state);
        }
        updated
    }

    fn session(&self, http2: bool, attempt: &mut u32) -> End {
        let mut command = tunnel::command(&self.binary, self.port, http2);
        let child = match SharedChild::spawn(&mut command) {
            Ok(child) => Arc::new(child),
            Err(error) => return End::Failed(format!("start cloudflared: {error}")),
        };
        let (events_tx, events) = mpsc::channel::<LogEvent>();
        {
            let events_tx = events_tx;
            if let Some(stderr) = child.take_stderr() {
                let _ = thread::Builder::new()
                    .name("terax-mobile-tunnel-log".into())
                    .stack_size(64 * 1024)
                    .spawn(move || {
                        for line in BufReader::new(stderr).lines() {
                            let Ok(line) = line else { break };
                            for event in tunnel::classify(&line) {
                                if events_tx.send(event).is_err() {
                                    return;
                                }
                            }
                        }
                    });
            }
        }
        let stored = with_server(&self.state, self.generation, |server| {
            server.tunnel_child = Some(child.clone());
        });
        let end = if stored {
            self.watch(&child, &events, http2, attempt)
        } else {
            End::Gone
        };
        let _ = child.kill();
        let _ = child.wait();
        with_server(&self.state, self.generation, |server| {
            server.tunnel_child = None;
        });
        end
    }

    fn watch(
        &self,
        child: &SharedChild,
        events: &Receiver<LogEvent>,
        http2: bool,
        attempt: &mut u32,
    ) -> End {
        let mut run = Attempt::new(http2);
        let mut deadline = Some(Instant::now() + tunnel::CONNECT_TIMEOUT);
        loop {
            let received = match deadline {
                Some(at) => events.recv_timeout(at.saturating_duration_since(Instant::now())),
                None => events.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            let mut step = match received {
                Ok(event) => run.on_event(event),
                Err(RecvTimeoutError::Timeout) => {
                    deadline = None;
                    run.on_timeout()
                }
                Err(RecvTimeoutError::Disconnected) => {
                    let alive = with_server(&self.state, self.generation, |_| {});
                    return if alive {
                        End::Failed(run.on_exit())
                    } else {
                        End::Gone
                    };
                }
            };
            if let Step::Probe(url) = &step {
                if !self.update(|tunnel| tunnel.detail = Some(DETAIL_DNS.into())) {
                    return End::Gone;
                }
                match self.probe(url, child) {
                    Some(ok) => step = run.on_probe(ok),
                    None => return End::Gone,
                }
            }
            match step {
                Step::Wait | Step::Probe(_) => {}
                Step::Ready => {
                    let Some(url) = run.url() else { continue };
                    let link = format!("{url}/#k={}", self.token);
                    let info = TunnelInfo {
                        state: TunnelState::Ready,
                        kind: TunnelKind::Quick,
                        public_url: Some(url.to_string()),
                        qr_svg: qr_svg(&link),
                        link: Some(link),
                        error: None,
                        detail: None,
                    };
                    if !self.update(|tunnel| *tunnel = info) {
                        return End::Gone;
                    }
                    *attempt = 0;
                    deadline = None;
                }
                Step::Reconnecting => {
                    let updated = self.update(|tunnel| {
                        tunnel.state = TunnelState::Starting;
                        tunnel.detail = Some(DETAIL_RECONNECTING.into());
                    });
                    if !updated {
                        return End::Gone;
                    }
                    deadline = Some(Instant::now() + tunnel::RECONNECT_GRACE);
                }
                Step::SwitchToHttp2 => return End::Http2,
                Step::Fail(error) => return End::Failed(error),
            }
        }
    }

    /// `None` means the server stopped while probing.
    fn probe(&self, url: &str, child: &SharedChild) -> Option<bool> {
        let client = match reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(PROBE_REQUEST_TIMEOUT)
            .pool_max_idle_per_host(0)
            .build()
        {
            Ok(client) => client,
            Err(error) => {
                log::warn!("phone access: build probe client: {error}");
                return Some(false);
            }
        };
        let target = tunnel::healthz_url(url);
        let until = Instant::now() + tunnel::PROBE_TIMEOUT;
        loop {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return Some(false);
            }
            let healthy = tauri::async_runtime::block_on(async {
                let Ok(response) = client.get(&target).send().await else {
                    return false;
                };
                let status = response.status().as_u16();
                notify::read_capped(response, MAX_PROBE_BYTES)
                    .await
                    .is_some_and(|body| tunnel::is_healthy(status, &body))
            });
            if healthy {
                return Some(true);
            }
            if Instant::now() >= until {
                return Some(false);
            }
            match self.stop.recv_timeout(tunnel::PROBE_INTERVAL) {
                Err(RecvTimeoutError::Timeout) => {}
                _ => return None,
            }
        }
    }
}

fn starting(detail: &str) -> TunnelInfo {
    TunnelInfo::starting(TunnelKind::Quick, detail)
}
