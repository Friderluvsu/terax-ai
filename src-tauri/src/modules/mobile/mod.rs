//! Phone access: a loopback-only HTTP server that serves a small web client
//! and proxies a fixed set of terminal methods to the main window. Remote
//! reach comes from a cloudflared quick tunnel or an SSH reverse tunnel to a
//! relay host. Every API call needs the per-session bearer token, which
//! travels in the link's URL fragment, or Telegram Mini App init data signed
//! for the configured owner.

mod http;
mod notify;
mod quick;
mod relay;
mod telegram;
mod tunnel;

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use shared_child::SharedChild;
use tauri::{Emitter, Manager};

use crate::modules::control::{constant_time_eq, generate_token};
use crate::modules::secrets::{self, SecretsState};

const REQUEST_EVENT: &str = "terax:mobile-request";
const STATUS_EVENT: &str = "terax:mobile-status";
const METHODS: &[&str] = &["list", "screen", "send", "key", "new", "close"];
const FRONTEND_TIMEOUT: Duration = Duration::from_secs(5);
const IO_TIMEOUT: Duration = Duration::from_secs(10);
const AUTH_FAILURE_DELAY: Duration = Duration::from_millis(300);
const TELEGRAM_MAX_AGE_SECS: u64 = 24 * 60 * 60;
const STDERR_DRAIN_TIMEOUT: Duration = Duration::from_secs(1);
const MAX_CONNECTIONS: usize = 16;
const MAX_PENDING: usize = 32;

const INDEX_HTML: &str = include_str!("page/index.html");
const APP_JS: &str = include_str!("page/app.js");
const APP_CSS: &str = include_str!("page/app.css");

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum TunnelState {
    #[default]
    Off,
    Starting,
    Ready,
    Missing,
    Failed,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum TunnelKind {
    #[default]
    Quick,
    Relay,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum TelegramState {
    #[default]
    Off,
    Ready,
    NoToken,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelInfo {
    state: TunnelState,
    kind: TunnelKind,
    public_url: Option<String>,
    link: Option<String>,
    qr_svg: Option<String>,
    error: Option<String>,
    detail: Option<String>,
}

impl TunnelInfo {
    fn starting(kind: TunnelKind, detail: &str) -> Self {
        Self {
            state: TunnelState::Starting,
            kind,
            detail: Some(detail.into()),
            ..Self::default()
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileStatus {
    running: bool,
    tunnel: TunnelInfo,
    last_client_ms: Option<u64>,
    telegram: TelegramState,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MobileStartOptions {
    relay: Option<RelayOptions>,
    telegram_owner_id: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayOptions {
    host: String,
    remote_port: u16,
    public_url: String,
}

#[derive(Deserialize)]
pub struct FrontendReply {
    ok: bool,
    #[serde(default)]
    result: Value,
    #[serde(default)]
    error: Option<String>,
}

struct Server {
    generation: u64,
    stop: Arc<AtomicBool>,
    port: u16,
    last_client_ms: Arc<AtomicU64>,
    tunnel: TunnelInfo,
    tunnel_child: Option<Arc<SharedChild>>,
    supervisor_stop: Option<Sender<()>>,
    telegram: TelegramState,
}

#[derive(Default)]
struct Inner {
    server: Mutex<Option<Server>>,
    pending: Mutex<HashMap<u64, SyncSender<FrontendReply>>>,
    next_request: AtomicU64,
    generation: AtomicU64,
    /// Set once QUIC to Cloudflare fails; later tunnels in this app session use HTTP/2.
    quick_http2: AtomicBool,
    bot_token: Mutex<Option<Arc<str>>>,
    bot_token_epoch: AtomicU64,
    notify_limit: Mutex<notify::RateLimiter>,
}

#[derive(Clone, Default)]
pub struct MobileState(Arc<Inner>);

impl MobileState {
    pub fn shutdown(&self) {
        let server = self.0.server.lock().expect("mobile server poisoned").take();
        if let Some(server) = server {
            stop_server(server);
        }
    }

    fn status(&self) -> MobileStatus {
        status_of(
            self.0
                .server
                .lock()
                .expect("mobile server poisoned")
                .as_ref(),
        )
    }
}

fn status_of(server: Option<&Server>) -> MobileStatus {
    match server {
        None => MobileStatus {
            running: false,
            tunnel: TunnelInfo::default(),
            last_client_ms: None,
            telegram: TelegramState::Off,
        },
        Some(server) => MobileStatus {
            running: true,
            tunnel: server.tunnel.clone(),
            last_client_ms: match server.last_client_ms.load(Ordering::Acquire) {
                0 => None,
                ms => Some(ms),
            },
            telegram: server.telegram,
        },
    }
}

fn stop_server(mut server: Server) {
    server.stop.store(true, Ordering::Release);
    let _ = TcpStream::connect_timeout(
        &([127, 0, 0, 1], server.port).into(),
        Duration::from_millis(200),
    );
    drop(server.supervisor_stop.take());
    if let Some(child) = server.tunnel_child.take() {
        let _ = child.kill();
    }
}

fn with_server(state: &MobileState, generation: u64, update: impl FnOnce(&mut Server)) -> bool {
    let mut guard = state.0.server.lock().expect("mobile server poisoned");
    match guard
        .as_mut()
        .filter(|server| server.generation == generation)
    {
        Some(server) => {
            update(server);
            true
        }
        None => false,
    }
}

fn emit_status(app: &tauri::AppHandle, state: &MobileState) {
    let _ = app.emit_to("main", STATUS_EVENT, state.status());
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn qr_svg(text: &str) -> Option<String> {
    let code = qrcode::QrCode::new(text.as_bytes()).ok()?;
    Some(
        code.render::<qrcode::render::svg::Color<'_>>()
            .min_dimensions(232, 232)
            .quiet_zone(true)
            .build(),
    )
}

#[tauri::command]
pub fn mobile_status(state: tauri::State<'_, MobileState>) -> MobileStatus {
    state.status()
}

#[tauri::command]
pub async fn mobile_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, MobileState>,
    options: Option<MobileStartOptions>,
) -> Result<MobileStatus, String> {
    let state = state.inner().clone();
    if state
        .0
        .server
        .lock()
        .expect("mobile server poisoned")
        .is_some()
    {
        return Ok(state.status());
    }
    let options = options.unwrap_or_default();
    let relay_config = options
        .relay
        .map(|relay| relay::validate(&relay.host, relay.remote_port, &relay.public_url))
        .transpose()?;
    let telegram_auth = if relay_config.is_some() {
        Some(bot_token(&app, &state).await.map(|token| TelegramAuth {
            secret: telegram::secret_key(&token),
            owner_id: options.telegram_owner_id,
        }))
    } else {
        None
    };
    let telegram_state = match &telegram_auth {
        None => TelegramState::Off,
        Some(None) => TelegramState::NoToken,
        Some(Some(_)) => TelegramState::Ready,
    };
    let telegram_auth = telegram_auth.flatten().map(Arc::new);

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("bind phone access socket: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("read phone access address: {error}"))?
        .port();
    let token: Arc<str> = generate_token()?.into();
    let stop = Arc::new(AtomicBool::new(false));
    let last_client_ms = Arc::new(AtomicU64::new(0));
    let generation = state.0.generation.fetch_add(1, Ordering::AcqRel) + 1;

    {
        let ctx = ServeContext {
            app: app.clone(),
            state: state.clone(),
            token: token.clone(),
            telegram: telegram_auth,
            stop: stop.clone(),
            last_client_ms: last_client_ms.clone(),
            active: Arc::new(AtomicUsize::new(0)),
        };
        thread::Builder::new()
            .name("terax-mobile-listener".into())
            .stack_size(256 * 1024)
            .spawn(move || accept_loop(listener, ctx))
            .map_err(|error| format!("spawn phone access listener: {error}"))?;
    }

    let (supervisor_stop, supervisor_stop_rx) = mpsc::channel::<()>();
    let tunnel = match &relay_config {
        None => TunnelInfo::starting(TunnelKind::Quick, quick::DETAIL_CONNECTING),
        Some(config) => {
            let link = format!("{}/#k={token}", config.public_url);
            TunnelInfo {
                state: TunnelState::Starting,
                kind: TunnelKind::Relay,
                public_url: Some(config.public_url.clone()),
                qr_svg: qr_svg(&link),
                link: Some(link),
                error: None,
                detail: None,
            }
        }
    };
    let server = Server {
        generation,
        stop,
        port,
        last_client_ms,
        tunnel,
        tunnel_child: None,
        supervisor_stop: Some(supervisor_stop),
        telegram: telegram_state,
    };

    {
        let mut guard = state.0.server.lock().expect("mobile server poisoned");
        if guard.is_some() {
            drop(guard);
            stop_server(server);
            return Ok(state.status());
        }
        *guard = Some(server);
    }

    let tunnel_outcome: Result<(), (TunnelState, Option<String>)> =
        if let Some(config) = relay_config {
            match relay::find_ssh() {
                None => Err((TunnelState::Missing, Some("ssh not found".into()))),
                Some(ssh) => {
                    let relay = RelayRun {
                        app: app.clone(),
                        state: state.clone(),
                        generation,
                        port,
                        ssh,
                        config,
                        stop: supervisor_stop_rx,
                    };
                    thread::Builder::new()
                        .name("terax-mobile-relay".into())
                        .stack_size(128 * 1024)
                        .spawn(move || relay.run())
                        .map(|_| ())
                        .map_err(|error| {
                            (
                                TunnelState::Failed,
                                Some(format!("start relay supervisor: {error}")),
                            )
                        })
                }
            }
        } else {
            match tunnel::find_cloudflared() {
                None => Err((TunnelState::Missing, None)),
                Some(binary) => {
                    let run = quick::QuickRun {
                        app: app.clone(),
                        state: state.clone(),
                        generation,
                        port,
                        binary,
                        token,
                        stop: supervisor_stop_rx,
                    };
                    thread::Builder::new()
                        .name("terax-mobile-tunnel".into())
                        .stack_size(128 * 1024)
                        .spawn(move || run.run())
                        .map(|_| ())
                        .map_err(|error| {
                            (
                                TunnelState::Failed,
                                Some(format!("start tunnel supervisor: {error}")),
                            )
                        })
                }
            }
        };

    if let Err((tunnel_state, error)) = tunnel_outcome {
        with_server(&state, generation, |server| {
            server.tunnel.state = tunnel_state;
            server.tunnel.error = error;
            server.tunnel.detail = None;
        });
    }
    let status = state.status();
    emit_status(&app, &state);
    Ok(status)
}

#[tauri::command]
pub async fn mobile_stop(
    app: tauri::AppHandle,
    state: tauri::State<'_, MobileState>,
) -> Result<(), String> {
    let state = state.inner().clone();
    state.shutdown();
    emit_status(&app, &state);
    Ok(())
}

#[tauri::command]
pub fn mobile_respond(
    state: tauri::State<'_, MobileState>,
    request_id: u64,
    reply: FrontendReply,
) -> bool {
    let sender = state
        .0
        .pending
        .lock()
        .expect("mobile pending poisoned")
        .remove(&request_id);
    sender.is_some_and(|sender| sender.send(reply).is_ok())
}

#[derive(Clone)]
struct ServeContext {
    app: tauri::AppHandle,
    state: MobileState,
    token: Arc<str>,
    telegram: Option<Arc<TelegramAuth>>,
    stop: Arc<AtomicBool>,
    last_client_ms: Arc<AtomicU64>,
    active: Arc<AtomicUsize>,
}

struct ConnectionSlot(Arc<AtomicUsize>);

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn accept_loop(listener: TcpListener, ctx: ServeContext) {
    for incoming in listener.incoming() {
        if ctx.stop.load(Ordering::Acquire) {
            break;
        }
        let Ok(mut stream) = incoming else { continue };
        if ctx.active.fetch_add(1, Ordering::AcqRel) >= MAX_CONNECTIONS {
            ctx.active.fetch_sub(1, Ordering::AcqRel);
            let _ = http::write_response(&mut stream, 503, "text/plain", b"busy");
            continue;
        }
        let slot = ConnectionSlot(ctx.active.clone());
        let ctx = ctx.clone();
        let _ = thread::Builder::new()
            .name("terax-mobile-request".into())
            .stack_size(256 * 1024)
            .spawn(move || {
                let _slot = slot;
                handle_connection(stream, &ctx);
            });
    }
}

fn handle_connection(mut stream: TcpStream, ctx: &ServeContext) {
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    let request = match http::read_request(&mut BufReader::new(&mut stream)) {
        Ok(request) => request,
        Err(http::HttpError::Closed) => return,
        Err(error) => {
            let _ = http::write_response(&mut stream, error.status(), "text/plain", b"bad request");
            return;
        }
    };
    let (status, content_type, body) = route(&request, ctx);
    let _ = http::write_response(&mut stream, status, content_type, body.as_bytes());
}

type Reply = (u16, &'static str, String);

fn route(request: &http::Request, ctx: &ServeContext) -> Reply {
    match (request.method.as_str(), request.path.as_str()) {
        ("POST", path) if path.starts_with("/api/") => api(request, &path[5..], ctx),
        (method, path) => public_route(method, path),
    }
}

/// Everything served without a token: the page assets and the tunnel health check.
fn public_route(method: &str, path: &str) -> Reply {
    match (method, path) {
        ("GET", "/") => (200, "text/html; charset=utf-8", INDEX_HTML.to_string()),
        ("GET", "/app.js") => (200, "text/javascript; charset=utf-8", APP_JS.to_string()),
        ("GET", "/app.css") => (200, "text/css; charset=utf-8", APP_CSS.to_string()),
        ("GET", "/healthz") => (200, "text/plain; charset=utf-8", "ok".into()),
        (_, path)
            if path.starts_with("/api/")
                || matches!(path, "/" | "/app.js" | "/app.css" | "/healthz") =>
        {
            (405, "text/plain", "method not allowed".into())
        }
        _ => (404, "text/plain", "not found".into()),
    }
}

fn api(request: &http::Request, method: &str, ctx: &ServeContext) -> Reply {
    let json_type = "application/json";
    match authorize(request, ctx) {
        Auth::Allowed => {}
        Auth::Forbidden(telegram_id) => {
            return (
                403,
                json_type,
                json!({ "error": "not allowed", "telegramId": telegram_id }).to_string(),
            )
        }
        Auth::Unauthorized => {
            thread::sleep(AUTH_FAILURE_DELAY);
            return (
                401,
                json_type,
                json!({ "error": "unauthorized" }).to_string(),
            );
        }
    }
    let Some(method) = METHODS.iter().copied().find(|known| *known == method) else {
        return (
            404,
            json_type,
            json!({ "error": "unknown method" }).to_string(),
        );
    };
    let params = if request.body.is_empty() {
        Value::Null
    } else {
        match serde_json::from_slice::<Value>(&request.body) {
            Ok(value) => value,
            Err(_) => {
                return (
                    400,
                    json_type,
                    json!({ "error": "invalid json" }).to_string(),
                )
            }
        }
    };
    ctx.last_client_ms.store(now_ms(), Ordering::Release);
    match forward(ctx, method, params) {
        Ok(result) => (200, json_type, result.to_string()),
        Err((status, error)) => (status, json_type, json!({ "error": error }).to_string()),
    }
}

enum Auth {
    Allowed,
    Forbidden(i64),
    Unauthorized,
}

fn authorize(request: &http::Request, ctx: &ServeContext) -> Auth {
    if let Some(token) = request.bearer_token() {
        return if constant_time_eq(token.as_bytes(), ctx.token.as_bytes()) {
            Auth::Allowed
        } else {
            Auth::Unauthorized
        };
    }
    let (Some(auth), Some((scheme, init_data))) = (&ctx.telegram, request.authorization()) else {
        return Auth::Unauthorized;
    };
    if !scheme.eq_ignore_ascii_case("tma") {
        return Auth::Unauthorized;
    }
    match telegram::verify_with_secret(init_data, &auth.secret, now_secs(), TELEGRAM_MAX_AGE_SECS) {
        Ok(user) if auth.owner_id == Some(user.id) => Auth::Allowed,
        Ok(user) => Auth::Forbidden(user.id),
        Err(_) => Auth::Unauthorized,
    }
}

fn forward(ctx: &ServeContext, method: &str, params: Value) -> Result<Value, (u16, String)> {
    let inner = &ctx.state.0;
    let id = inner.next_request.fetch_add(1, Ordering::AcqRel);
    let (sender, receiver) = mpsc::sync_channel(1);
    {
        let mut pending = inner.pending.lock().expect("mobile pending poisoned");
        if pending.len() >= MAX_PENDING {
            return Err((429, "too many pending requests".into()));
        }
        pending.insert(id, sender);
    }
    let payload = json!({ "id": id, "method": method, "params": params });
    if ctx.app.emit_to("main", REQUEST_EVENT, payload).is_err() {
        inner
            .pending
            .lock()
            .expect("mobile pending poisoned")
            .remove(&id);
        return Err((502, "Terax window unavailable".into()));
    }
    match receiver.recv_timeout(FRONTEND_TIMEOUT) {
        Ok(reply) if reply.ok => Ok(reply.result),
        Ok(reply) => Err((400, reply.error.unwrap_or_else(|| "request failed".into()))),
        Err(_) => {
            inner
                .pending
                .lock()
                .expect("mobile pending poisoned")
                .remove(&id);
            Err((504, "Terax window did not respond".into()))
        }
    }
}

struct TelegramAuth {
    secret: [u8; 32],
    owner_id: Option<i64>,
}

async fn read_bot_token(app: &tauri::AppHandle) -> Option<String> {
    let token = secrets::secrets_get(
        app.clone(),
        app.state::<SecretsState>(),
        telegram::TOKEN_SERVICE.into(),
        telegram::TOKEN_ACCOUNT.into(),
    )
    .await;
    match token {
        Ok(token) => token.filter(|token| telegram::is_valid_bot_token(token)),
        Err(error) => {
            log::warn!("phone access: read Telegram bot token: {error}");
            None
        }
    }
}

/// The keychain token, cached for the app session. The epoch keeps a read that
/// raced `mobile_telegram_set_token` from caching the replaced value.
async fn bot_token(app: &tauri::AppHandle, state: &MobileState) -> Option<Arc<str>> {
    let epoch = {
        let cached = state.0.bot_token.lock().expect("bot token poisoned");
        if let Some(token) = cached.as_ref() {
            return Some(token.clone());
        }
        state.0.bot_token_epoch.load(Ordering::Acquire)
    };
    let token: Arc<str> = read_bot_token(app).await?.into();
    let mut cached = state.0.bot_token.lock().expect("bot token poisoned");
    if state.0.bot_token_epoch.load(Ordering::Acquire) == epoch {
        *cached = Some(token.clone());
    }
    Some(token)
}

#[tauri::command]
pub async fn mobile_telegram_set_token(
    app: tauri::AppHandle,
    secrets_state: tauri::State<'_, SecretsState>,
    state: tauri::State<'_, MobileState>,
    token: Option<String>,
) -> Result<(), String> {
    let service = telegram::TOKEN_SERVICE.to_string();
    let account = telegram::TOKEN_ACCOUNT.to_string();
    let result = match token {
        None => secrets::secrets_delete(app, secrets_state, service, account).await,
        Some(token) => {
            let token = token.trim();
            if !telegram::is_valid_bot_token(token) {
                return Err("invalid Telegram bot token".into());
            }
            secrets::secrets_set(app, secrets_state, service, account, token.to_string()).await
        }
    };
    let mut cached = state.0.bot_token.lock().expect("bot token poisoned");
    state.0.bot_token_epoch.fetch_add(1, Ordering::AcqRel);
    *cached = None;
    result
}

#[tauri::command]
pub async fn mobile_telegram_notify(
    app: tauri::AppHandle,
    state: tauri::State<'_, MobileState>,
    owner_id: i64,
    public_url: Option<String>,
    text: String,
    open_leaf: Option<u32>,
) -> Result<(), String> {
    if owner_id <= 0 {
        return Err("invalid Telegram user id".into());
    }
    let text = notify::cap_text(&text).ok_or("empty notification")?;
    let button = public_url
        .as_deref()
        .and_then(|url| notify::button_url(url, open_leaf));
    let body = notify::payload(owner_id, &text, button.as_deref()).to_string();
    let state = state.inner().clone();
    let dropped = {
        let mut limit = state.0.notify_limit.lock().expect("notify limit poisoned");
        match limit.admit(std::time::Instant::now()) {
            None => return Ok(()),
            Some(dropped) => dropped,
        }
    };
    if dropped > 0 {
        log::warn!("phone access: rate limit dropped {dropped} Telegram notifications");
    }
    tauri::async_runtime::spawn(async move {
        let Some(token) = bot_token(&app, &state).await else {
            log::warn!("phone access: Telegram notification skipped, no bot token");
            return;
        };
        if let Err(error) = notify::send(&token, body).await {
            log::warn!("phone access: Telegram notification failed: {error}");
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn mobile_telegram_has_token(
    app: tauri::AppHandle,
    secrets_state: tauri::State<'_, SecretsState>,
) -> Result<bool, String> {
    secrets::secrets_get(
        app,
        secrets_state,
        telegram::TOKEN_SERVICE.into(),
        telegram::TOKEN_ACCOUNT.into(),
    )
    .await
    .map(|token| token.is_some_and(|token| telegram::is_valid_bot_token(&token)))
}

struct RelayRun {
    app: tauri::AppHandle,
    state: MobileState,
    generation: u64,
    port: u16,
    ssh: PathBuf,
    config: relay::RelayConfig,
    stop: Receiver<()>,
}

impl RelayRun {
    fn run(self) {
        let mut attempt = 0_u32;
        loop {
            let Some(error) = self.connect(&mut attempt) else {
                return;
            };
            let failed = with_server(&self.state, self.generation, |server| {
                server.tunnel_child = None;
                server.tunnel.state = TunnelState::Failed;
                server.tunnel.error = Some(error);
            });
            if !failed {
                return;
            }
            emit_status(&self.app, &self.state);
            match self.stop.recv_timeout(relay::backoff(attempt)) {
                Err(RecvTimeoutError::Timeout) => {}
                _ => return,
            }
            attempt = attempt.saturating_add(1);
            if !self.set_state(TunnelState::Starting) {
                return;
            }
        }
    }

    fn set_state(&self, tunnel_state: TunnelState) -> bool {
        let updated = with_server(&self.state, self.generation, |server| {
            server.tunnel.state = tunnel_state;
            server.tunnel.error = None;
        });
        if updated {
            emit_status(&self.app, &self.state);
        }
        updated
    }

    /// Runs one ssh session; `None` means the server is gone and the loop must end.
    fn connect(&self, attempt: &mut u32) -> Option<String> {
        let mut command = relay::command(&self.ssh, &self.config, self.port);
        let child = match SharedChild::spawn(&mut command) {
            Ok(child) => Arc::new(child),
            Err(error) => return Some(format!("start ssh: {error}")),
        };
        let tail = Arc::new(Mutex::new(String::new()));
        let (drained, drained_rx) = mpsc::channel::<()>();
        if let Some(stderr) = child.take_stderr() {
            let tail = tail.clone();
            let _ = thread::Builder::new()
                .name("terax-mobile-relay-log".into())
                .stack_size(64 * 1024)
                .spawn(move || {
                    let _drained = drained;
                    for line in BufReader::new(stderr).lines() {
                        let Ok(line) = line else { break };
                        relay::push_tail(&mut tail.lock().expect("relay log poisoned"), &line);
                    }
                });
        }
        let stored = with_server(&self.state, self.generation, |server| {
            server.tunnel_child = Some(child.clone());
        });
        if !stored {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        let status = match child.wait_timeout(relay::READY_AFTER) {
            Ok(None) => {
                if !self.set_state(TunnelState::Ready) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                *attempt = 0;
                child.wait()
            }
            Ok(Some(status)) => Ok(status),
            Err(error) => Err(error),
        };
        let _ = drained_rx.recv_timeout(STDERR_DRAIN_TIMEOUT);
        let tail = std::mem::take(&mut *tail.lock().expect("relay log poisoned"));
        Some(match (tail.is_empty(), status) {
            (false, _) => tail,
            (true, Ok(status)) => format!("ssh exited ({status})"),
            (true, Err(error)) => format!("ssh wait failed: {error}"),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_check_is_public_plain_text() {
        assert_eq!(
            public_route("GET", "/healthz"),
            (200, "text/plain; charset=utf-8", "ok".to_string())
        );
        assert_eq!(public_route("POST", "/healthz").0, 405);
        assert_eq!(public_route("GET", "/healthz/x").0, 404);
        assert_eq!(public_route("GET", "/api/list").0, 405);
        assert_eq!(public_route("GET", "/").0, 200);
    }
}
