//! The local stats API (Settings → Stats → Local API): a small HTTP server other apps can push
//! reading sessions into and read stats from, in the spirit of AnkiConnect. Off by default; it
//! runs only while it is switched on, and stops when it is switched off. No outbound requests.
//!
//! - Listens on `127.0.0.1` (default) or, when the person chooses, every network interface (LAN).
//! - An optional key: when set, every request carries `Authorization: Bearer <key>`, compared in
//!   constant time. The key is a setting named `apiKey`, so it never syncs and is redacted from
//!   debug reports (`profile::is_private`); it is never logged.
//! - Versioned paths (`/v1/...`); JSON in and out; errors as `{"error": {"code", "message"}}`.
//! - Without a key, a request from a web page on another origin is refused (any site could
//!   otherwise write to it from the person's browser); with a key, CORS is open to any origin.
//!   While it listens on localhost only, the Host must be a loopback name (DNS rebinding).
//!
//! The writes and reads are [`Backend`]'s, which the `kimochi stats` command uses too (the CLI's
//! wire, cli/server.rs), over the one store in stats_store.rs. The user's reference is
//! site-docs/src/content/docs/reference/stats-api.mdx; the settings and events are in COMMANDS.md.
use crate::stats_store::{self as store, By, Entry, Query, Rules, SessionRef};
use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::response::Response;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

/// The setting.
pub const SETTING: &str = "statsApi";
pub const DEFAULT_PORT: u16 = 4649;
/// The API's version: in every path (`/v1/`) and in the ping.
pub const API_VERSION: u32 = 1;
/// Largest request body.
pub const BODY_LIMIT: usize = 64 * 1024;
/// How long one request may take, start to end (a Log asked to make a session included).
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Entries listed when no limit is asked for.
const DEFAULT_LIST: usize = 100;

// ------------------------------------------------------------------------------ backend

type DirFn = dyn Fn() -> Result<PathBuf, String> + Send + Sync;
type EnsureFn = dyn Fn(&Path, &str) -> Result<SessionRef, String> + Send + Sync;
type RulesFn = dyn Fn() -> Rules + Send + Sync;
type ChangedFn = dyn Fn() + Send + Sync;

/// Where stats are read and written, for the command line and the API alike.
#[derive(Clone)]
pub struct Backend {
    /// The open profile's folder.
    pub dir: Arc<DirFn>,
    /// Makes a Log session by name (the Log owns them).
    pub ensure: Arc<EnsureFn>,
    /// The reading rules (Settings → Stats).
    pub rules: Arc<RulesFn>,
    /// Tells the windows the stats changed.
    pub changed: Arc<ChangedFn>,
}

impl Backend {
    /// The running app's: its profile, its Log, its settings, its windows.
    pub fn app(app: &tauri::AppHandle) -> Self {
        let for_ensure = app.clone();
        let for_rules = app.clone();
        let for_changed = app.clone();
        Backend {
            dir: Arc::new(|| crate::account::active_profile_dir().ok_or_else(|| "busy: no profile is open yet".into())),
            ensure: Arc::new(move |_dir, name| crate::cli::server::ensure_log_session(&for_ensure, name)),
            rules: Arc::new(move || {
                use tauri::Manager;
                let settings = for_rules.try_state::<crate::state::Shared>().map(|s| s.settings.all());
                store::rules_from(&settings.unwrap_or(Value::Null))
            }),
            changed: Arc::new(move || {
                use tauri::Emitter;
                let _ = for_changed.emit("reading-history:changed", json!({ "kind": "entry" }));
            }),
        }
    }

    fn write<T>(&self, run: impl FnOnce(&Path, store::Ensure) -> Result<T, String>) -> Result<T, String> {
        let dir = (self.dir)()?;
        let ensure = |name: &str| (self.ensure)(&dir, name);
        let result = run(&dir, &ensure)?;
        (self.changed)();
        Ok(result)
    }

    /// Make an entry from a request body (`id` optional).
    pub fn create(&self, body: &Value, client: &str) -> Result<Entry, String> {
        let id = store::body_id(body)?;
        let fields = store::parse_fields(body)?;
        self.write(|dir, ensure| store::create(dir, id, fields, client, ensure))
    }

    /// Make or replace entry `id`. Says whether it was new.
    pub fn put(&self, id: &str, body: &Value, client: &str) -> Result<(Entry, bool), String> {
        if store::body_id(body)?.is_some_and(|given| given != id) {
            return Err("invalid: the body's id is not the path's".into());
        }
        let fields = store::parse_fields(body)?;
        self.write(|dir, ensure| store::put(dir, id, fields, client, ensure))
    }

    pub fn update(&self, id: &str, body: &Value, client: &str) -> Result<Entry, String> {
        if store::body_id(body)?.is_some_and(|given| given != id) {
            return Err("invalid: an entry's id cannot change".into());
        }
        let fields = store::parse_fields(body)?;
        self.write(|dir, ensure| store::update(dir, id, fields, client, ensure))
    }

    pub fn delete(&self, id: &str) -> Result<Entry, String> {
        self.write(|dir, _| store::delete(dir, id))
    }

    pub fn entry(&self, id: &str) -> Result<Entry, String> {
        store::check_id(id)?;
        store::find(&(self.dir)()?, id).ok_or_else(|| format!("gone: no entry {id:?}"))
    }

    pub fn entries(&self, query: Query) -> Result<Vec<Entry>, String> {
        let query = query.checked()?;
        store::list(&(self.dir)()?, &query, (self.rules)().2)
    }

    pub fn totals(&self, query: Query, by: By) -> Result<Value, String> {
        let query = query.checked()?;
        store::totals(&(self.dir)()?, (self.rules)(), store::local_tz_at(store::now_ms()), &query, by)
    }

    pub fn sessions(&self) -> Result<Value, String> {
        Ok(store::sessions(&(self.dir)()?, (self.rules)(), store::local_tz_at(store::now_ms())))
    }
}

// ------------------------------------------------------------------------------ settings

/// What the setting asks for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub enabled: bool,
    pub port: u16,
    /// Every network interface, not only this computer.
    pub lan: bool,
    pub key: Option<String>,
}

impl Config {
    pub fn from_setting(value: &Value) -> Self {
        let key = value["apiKey"].as_str().map(str::trim).filter(|k| !k.is_empty()).map(str::to_string);
        Config {
            enabled: value["enabled"].as_bool().unwrap_or(false),
            port: value["port"].as_u64().and_then(|p| u16::try_from(p).ok()).unwrap_or(DEFAULT_PORT),
            lan: value["lan"].as_bool().unwrap_or(false),
            key,
        }
    }

    /// The address to listen on, or why the port cannot be used.
    pub fn address(&self) -> Result<SocketAddr, String> {
        if self.port < 1024 {
            return Err(format!("Port {} is reserved by the system; choose one from 1024 to 65535.", self.port));
        }
        let ip = if self.lan { IpAddr::V4(Ipv4Addr::UNSPECIFIED) } else { IpAddr::V4(Ipv4Addr::LOCALHOST) };
        Ok(SocketAddr::new(ip, self.port))
    }
}

/// Bind, or say in a sentence why not.
pub fn bind(config: &Config) -> Result<TcpListener, String> {
    let address = config.address()?;
    TcpListener::bind(address).map_err(|error| match error.kind() {
        std::io::ErrorKind::AddrInUse => {
            format!("Port {} is already in use by another program. Choose another port.", config.port)
        }
        std::io::ErrorKind::PermissionDenied => format!("Kimochi isn't allowed to listen on port {}.", config.port),
        _ => format!("Couldn't listen on port {}: {error}", config.port),
    })
}

// ------------------------------------------------------------------------------ the server

/// What one listening server answers with.
#[derive(Clone)]
pub struct Server {
    pub backend: Backend,
    /// Read on every request, so a new key applies at once.
    pub key: Arc<RwLock<Option<String>>>,
    pub lan: bool,
    pub version: String,
}

/// The constant-time comparison of a given key with the one set: both hashed first, so neither
/// their lengths nor where they differ change how long it takes.
fn same_key(given: &str, key: &str) -> bool {
    use sha2::{Digest, Sha256};
    let (a, b) = (Sha256::digest(given.as_bytes()), Sha256::digest(key.as_bytes()));
    a.iter().zip(b.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Whether a Host header names this computer (`localhost`, `127.0.0.1`, `[::1]`, any port).
fn loopback_host(host: &str) -> bool {
    let name = if let Some(rest) = host.strip_prefix('[') {
        rest.split(']').next().unwrap_or_default()
    } else {
        host.rsplit_once(':').map_or(host, |(name, port)| if port.parse::<u16>().is_ok() { name } else { host })
    };
    let name = name.to_ascii_lowercase();
    name == "localhost" || name.ends_with(".localhost") || name.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// Whether a web page's Origin is on this computer.
fn loopback_origin(origin: &str) -> bool {
    let Some(rest) = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://")) else {
        return false;
    };
    loopback_host(rest.trim_end_matches('/'))
}

struct Failure {
    status: StatusCode,
    code: &'static str,
    message: String,
}

fn failure(status: StatusCode, code: &'static str, message: impl Into<String>) -> Failure {
    Failure { status, code, message: message.into() }
}

/// A store error (`invalid: …`, `gone: …`) as an HTTP failure.
fn from_store(error: String) -> Failure {
    let (prefix, message) = error.split_once(": ").unwrap_or(("", error.as_str()));
    let (status, code) = match prefix {
        "invalid" => (StatusCode::BAD_REQUEST, "invalid_request"),
        "gone" => (StatusCode::NOT_FOUND, "not_found"),
        "conflict" => (StatusCode::CONFLICT, "conflict"),
        "busy" => (StatusCode::SERVICE_UNAVAILABLE, "busy"),
        "timeout" => (StatusCode::SERVICE_UNAVAILABLE, "busy"),
        _ => (StatusCode::INTERNAL_SERVER_ERROR, "internal"),
    };
    let message = if prefix.is_empty() { error.clone() } else { message.to_string() };
    failure(status, code, message)
}

fn json_response(status: StatusCode, value: &Value) -> Response {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(value.to_string()))
        .unwrap_or_default()
}

fn error_response(failure: Failure) -> Response {
    let mut response =
        json_response(failure.status, &json!({ "error": { "code": failure.code, "message": failure.message } }));
    if failure.status == StatusCode::UNAUTHORIZED {
        response.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
    }
    response
}

fn query_of(uri: &Uri) -> Result<HashMap<String, String>, Failure> {
    axum::extract::Query::<HashMap<String, String>>::try_from_uri(uri)
        .map(|q| q.0)
        .map_err(|_| failure(StatusCode::BAD_REQUEST, "invalid_request", "the query string could not be read"))
}

fn read_query(params: &HashMap<String, String>, allowed: &[&str]) -> Result<Query, Failure> {
    if let Some(unknown) = params.keys().find(|k| !allowed.contains(&k.as_str())) {
        return Err(failure(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            format!("unknown parameter {unknown:?}; the parameters are {}", allowed.join(", ")),
        ));
    }
    let limit = match params.get("limit") {
        Some(raw) => Some(
            raw.parse::<usize>()
                .map_err(|_| failure(StatusCode::BAD_REQUEST, "invalid_request", "limit must be a whole number"))?,
        ),
        None => None,
    };
    Ok(Query {
        session: params.get("session").cloned(),
        from: params.get("from").cloned(),
        to: params.get("to").cloned(),
        limit,
    })
}

/// The request's parts that the routes need, read before the body.
struct Asked {
    method: Method,
    uri: Uri,
    headers: HeaderMap,
}

fn client_name(headers: &HeaderMap) -> Result<String, Failure> {
    match headers.get("x-kimochi-client") {
        None => Ok("api".into()),
        Some(value) => {
            let text = value.to_str().map_err(|_| {
                failure(StatusCode::BAD_REQUEST, "invalid_request", "X-Kimochi-Client must be plain text")
            })?;
            store::check_client(text).map_err(from_store)
        }
    }
}

async fn body_json(headers: &HeaderMap, body: Body) -> Result<Value, Failure> {
    let content_type = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or_default();
    if !content_type.trim().to_ascii_lowercase().starts_with("application/json") {
        return Err(failure(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "send the body as JSON, with Content-Type: application/json",
        ));
    }
    let declared = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()?.parse::<usize>().ok());
    if declared.is_some_and(|n| n > BODY_LIMIT) {
        return Err(too_large());
    }
    let bytes = axum::body::to_bytes(body, BODY_LIMIT).await.map_err(|_| too_large())?;
    serde_json::from_slice(&bytes)
        .map_err(|e| failure(StatusCode::BAD_REQUEST, "invalid_json", format!("the body is not valid JSON: {e}")))
}

fn too_large() -> Failure {
    failure(StatusCode::PAYLOAD_TOO_LARGE, "too_large", format!("the body is larger than {} KB", BODY_LIMIT / 1024))
}

/// Run a backend call off the async threads (it reads files, and may wait for the Log).
async fn blocking<T: Send + 'static>(run: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, Failure> {
    tokio::task::spawn_blocking(run)
        .await
        .map_err(|e| failure(StatusCode::INTERNAL_SERVER_ERROR, "internal", e.to_string()))?
        .map_err(from_store)
}

fn not_allowed(allow: &'static str) -> Failure {
    failure(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", format!("this path takes {allow}"))
}

/// One request, answered. Everything but CORS headers (added by [`handle`]).
async fn route(server: &Server, asked: &Asked, body: Body) -> Result<Response, Failure> {
    let path = asked.uri.path().trim_end_matches('/');
    let segments: Vec<&str> = path.split('/').skip(1).collect();
    let version = segments.first().copied().unwrap_or_default();
    match version.strip_prefix('v').and_then(|n| n.parse::<u32>().ok()) {
        Some(API_VERSION) => {}
        Some(other) => {
            return Err(failure(
                StatusCode::NOT_FOUND,
                "unsupported_version",
                format!(
                    "this Kimochi speaks version {API_VERSION} of the stats API, not {other}; use /v{API_VERSION}/"
                ),
            ))
        }
        None if path.is_empty() || segments == ["ping"] => {
            return Err(failure(StatusCode::NOT_FOUND, "not_found", format!("try /v{API_VERSION}/ping")))
        }
        None => return Err(failure(StatusCode::NOT_FOUND, "not_found", format!("no such path {path:?}"))),
    }
    let backend = server.backend.clone();
    let method = &asked.method;
    match &segments[1..] {
        [] | ["ping"] => {
            if method != Method::GET {
                return Err(not_allowed("GET"));
            }
            Ok(json_response(
                StatusCode::OK,
                &json!({
                    "ok": true,
                    "app": "kimochi",
                    "version": server.version,
                    "apiVersion": API_VERSION,
                    "auth": server.key.read().map(|k| k.is_some()).unwrap_or(true),
                }),
            ))
        }
        ["sessions"] => {
            if method != Method::GET {
                return Err(not_allowed("GET"));
            }
            read_query(&query_of(&asked.uri)?, &[])?;
            let sessions = blocking(move || backend.sessions()).await?;
            Ok(json_response(StatusCode::OK, &json!({ "sessions": sessions })))
        }
        ["totals"] => {
            if method != Method::GET {
                return Err(not_allowed("GET"));
            }
            let params = query_of(&asked.uri)?;
            let query = read_query(&params, &["by", "session", "from", "to", "limit"])?;
            let by = By::parse(params.get("by").map_or("day", String::as_str)).map_err(from_store)?;
            let totals = blocking(move || backend.totals(query, by)).await?;
            Ok(json_response(StatusCode::OK, &totals))
        }
        ["entries"] => match *method {
            Method::GET => {
                let mut query = read_query(&query_of(&asked.uri)?, &["session", "from", "to", "limit"])?;
                query.limit = Some(query.limit.unwrap_or(DEFAULT_LIST));
                let entries = blocking(move || backend.entries(query)).await?;
                Ok(json_response(StatusCode::OK, &json!({ "entries": entries })))
            }
            Method::POST => {
                let client = client_name(&asked.headers)?;
                let body = body_json(&asked.headers, body).await?;
                let entry = blocking(move || backend.create(&body, &client)).await?;
                let mut response = json_response(StatusCode::CREATED, &json!({ "entry": entry }));
                if let Ok(location) = HeaderValue::from_str(&format!("/v{API_VERSION}/entries/{}", entry.id)) {
                    response.headers_mut().insert(header::LOCATION, location);
                }
                Ok(response)
            }
            _ => Err(not_allowed("GET, POST")),
        },
        ["entries", id] => {
            let id = id.to_string();
            store::check_id(&id).map_err(from_store)?;
            match *method {
                Method::GET => {
                    let entry = blocking(move || backend.entry(&id)).await?;
                    Ok(json_response(StatusCode::OK, &json!({ "entry": entry })))
                }
                Method::PUT => {
                    let client = client_name(&asked.headers)?;
                    let body = body_json(&asked.headers, body).await?;
                    let (entry, created) = blocking(move || backend.put(&id, &body, &client)).await?;
                    let status = if created { StatusCode::CREATED } else { StatusCode::OK };
                    Ok(json_response(status, &json!({ "entry": entry })))
                }
                Method::PATCH => {
                    let client = client_name(&asked.headers)?;
                    let body = body_json(&asked.headers, body).await?;
                    let entry = blocking(move || backend.update(&id, &body, &client)).await?;
                    Ok(json_response(StatusCode::OK, &json!({ "entry": entry })))
                }
                Method::DELETE => {
                    let entry = blocking(move || backend.delete(&id)).await?;
                    Ok(json_response(StatusCode::OK, &json!({ "deleted": entry.id })))
                }
                _ => Err(not_allowed("GET, PUT, PATCH, DELETE")),
            }
        }
        _ => Err(failure(StatusCode::NOT_FOUND, "not_found", format!("no such path {path:?}"))),
    }
}

/// The CORS headers for a request from `origin` (a web page).
fn cors(response: &mut Response, origin: Option<&HeaderValue>) {
    let Some(origin) = origin else { return };
    let headers = response.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
    headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    headers.insert(header::ACCESS_CONTROL_EXPOSE_HEADERS, HeaderValue::from_static("Location"));
}

/// Every request: the checks that come before any route, then the route, all within the timeout.
pub async fn handle(server: Server, request: axum::extract::Request) -> Response {
    let (parts, body) = request.into_parts();
    let asked = Asked { method: parts.method, uri: parts.uri, headers: parts.headers };
    let key = server.key.read().map(|k| k.clone()).unwrap_or(None);
    let origin = asked.headers.get(header::ORIGIN).cloned();

    // Localhost only: a page on another site that rebinds its name to 127.0.0.1 sends its own Host.
    if !server.lan {
        let host = asked.headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or_default();
        if !loopback_host(host) {
            return error_response(failure(
                StatusCode::FORBIDDEN,
                "forbidden_host",
                "this server answers only requests addressed to localhost or 127.0.0.1",
            ));
        }
    }
    // A web page elsewhere may use the API only with the key.
    let origin_ok = match origin.as_ref().and_then(|o| o.to_str().ok()) {
        None => true,
        Some(origin) => key.is_some() || loopback_origin(origin),
    };
    if !origin_ok {
        return error_response(failure(
            StatusCode::FORBIDDEN,
            "origin_not_allowed",
            "web pages on other sites can use the stats API only when it has a key (Settings → Stats)",
        ));
    }
    if asked.method == Method::OPTIONS {
        let mut response = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, POST, PUT, PATCH, DELETE, OPTIONS")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Authorization, Content-Type, X-Kimochi-Client")
            .header(header::ACCESS_CONTROL_MAX_AGE, "600")
            .body(Body::empty())
            .unwrap_or_default();
        cors(&mut response, origin.as_ref());
        return response;
    }
    if let Some(key) = &key {
        let given = asked
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
            .map(str::trim);
        let ok = given.is_some_and(|given| same_key(given, key));
        if !ok {
            let message = if given.is_some() {
                "the API key is wrong"
            } else {
                "this server needs its API key: Authorization: Bearer <key>"
            };
            let mut response = error_response(failure(StatusCode::UNAUTHORIZED, "unauthorized", message));
            cors(&mut response, origin.as_ref());
            return response;
        }
    }
    let mut response = match tokio::time::timeout(REQUEST_TIMEOUT, route(&server, &asked, body)).await {
        Ok(Ok(response)) => response,
        Ok(Err(failure)) => error_response(failure),
        Err(_) => {
            error_response(failure(StatusCode::SERVICE_UNAVAILABLE, "timeout", "Kimochi took too long to answer"))
        }
    };
    cors(&mut response, origin.as_ref());
    response
}

async fn serve(
    axum::extract::State(server): axum::extract::State<Server>,
    request: axum::extract::Request,
) -> Response {
    handle(server, request).await
}

// ------------------------------------------------------------------------------ lifecycle

struct Running {
    config: Config,
    stop: tokio::sync::oneshot::Sender<()>,
}

/// The server's state, for Settings → Stats (`stats_api_status`, `stats-api:status`).
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub running: bool,
    /// Where to reach it from this computer, e.g. `http://127.0.0.1:4649`.
    pub url: Option<String>,
    /// Where other devices reach it, when it listens on the network: this computer's address on
    /// the network its default route leaves by.
    pub lan_url: Option<String>,
    pub lan: bool,
    pub port: Option<u16>,
    pub key_set: bool,
    /// Why it isn't running although it is switched on.
    pub error: Option<String>,
}

pub struct StatsApi {
    app: tauri::AppHandle,
    settings: Arc<crate::settings::Settings>,
    running: Mutex<Option<Running>>,
    key: Arc<RwLock<Option<String>>>,
    status: Mutex<Status>,
}

impl StatsApi {
    pub fn new(app: tauri::AppHandle, settings: Arc<crate::settings::Settings>) -> Arc<Self> {
        Arc::new(StatsApi {
            app,
            settings,
            running: Mutex::new(None),
            key: Arc::new(RwLock::new(None)),
            status: Mutex::new(Status::default()),
        })
    }

    fn config(&self) -> Config {
        Config::from_setting(&self.settings.get(SETTING).ok().flatten().unwrap_or(Value::Null))
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn publish(&self, status: Status) {
        use tauri::{Emitter, Manager};
        *self.status.lock().unwrap_or_else(|e| e.into_inner()) = status.clone();
        let _ = self.app.emit("stats-api:status", &status);
        if let Some(service) = self.app.try_state::<crate::state::Shared>() {
            // Never the key.
            service.log(json!({
                "check": "stats-api",
                "status": if status.running { "listening" } else if status.error.is_some() { "unavailable" } else { "stopped" },
                "port": status.port,
                "lan": status.lan,
                "detail": status.error,
            }));
        }
    }

    /// Start, stop or restart to match the setting. A new key alone applies without a restart.
    pub fn settings_changed(&self) {
        let config = self.config();
        *self.key.write().unwrap_or_else(|e| e.into_inner()) = config.key.clone();
        let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
        let same = |a: &Config, b: &Config| a.enabled == b.enabled && a.port == b.port && a.lan == b.lan;
        if let Some(current) = running.as_ref() {
            if config.enabled && same(&current.config, &config) {
                drop(running);
                let mut status = self.status();
                if status.key_set != config.key.is_some() {
                    status.key_set = config.key.is_some();
                    self.publish(status);
                }
                return;
            }
        }
        if let Some(current) = running.take() {
            let _ = current.stop.send(());
        }
        if !config.enabled {
            drop(running);
            self.publish(Status::default());
            return;
        }
        let listener = match bind(&config).and_then(|l| l.set_nonblocking(true).map(|_| l).map_err(|e| e.to_string())) {
            Ok(listener) => listener,
            Err(error) => {
                drop(running);
                self.publish(Status {
                    port: Some(config.port),
                    lan: config.lan,
                    key_set: config.key.is_some(),
                    error: Some(error),
                    ..Status::default()
                });
                return;
            }
        };
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let server = Server {
            backend: Backend::app(&self.app),
            key: self.key.clone(),
            lan: config.lan,
            version: self.app.package_info().version.to_string(),
        };
        tauri::async_runtime::spawn(async move {
            let Ok(listener) = tokio::net::TcpListener::from_std(listener) else { return };
            let router = axum::Router::new().fallback(serve).with_state(server);
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = stopped.await;
                })
                .await;
        });
        *running = Some(Running { config: config.clone(), stop });
        drop(running);
        self.publish(Status {
            running: true,
            url: Some(format!("http://127.0.0.1:{}", config.port)),
            lan_url: config.lan.then(|| network_address().map(|ip| format!("http://{ip}:{}", config.port))).flatten(),
            lan: config.lan,
            port: Some(config.port),
            key_set: config.key.is_some(),
            error: None,
        });
    }
}

/// This computer's address on its network: the source address the system would use to reach a
/// documentation address (192.0.2.1, TEST-NET-1). Connecting a UDP socket only picks a route; no
/// packet is sent.
fn network_address() -> Option<IpAddr> {
    let socket = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_unspecified() && !ip.is_loopback()).then_some(ip)
}

/// Start it if it is switched on, and keep it for `setting_side_effects`.
pub fn install(app: &tauri::AppHandle, settings: Arc<crate::settings::Settings>) -> Arc<StatsApi> {
    let api = StatsApi::new(app.clone(), settings);
    api.settings_changed();
    api
}

/// Whether the API is running, where, and why not (Settings → Stats).
#[tauri::command]
pub fn stats_api_status(api: tauri::State<'_, Arc<StatsApi>>) -> Status {
    api.status()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Request;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kimochi-stats-api-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        crate::profile::write_json(
            &dir.join("sessions.json"),
            &json!({"activeId": "s1", "sessions": [{"id": "s1", "name": "Sakura"}]}),
        )
        .unwrap();
        dir
    }

    fn server(dir: &Path, key: Option<&str>, lan: bool) -> (Server, Arc<std::sync::atomic::AtomicUsize>) {
        let changes = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = changes.clone();
        let dir = dir.to_path_buf();
        let backend = Backend {
            dir: Arc::new(move || Ok(dir.clone())),
            ensure: Arc::new(|dir, name| {
                let path = dir.join("sessions.json");
                let mut manifest = crate::profile::read_json(&path).unwrap();
                let id = format!("x-{}", name.to_lowercase());
                manifest["sessions"].as_array_mut().unwrap().push(json!({"id": id, "name": name}));
                crate::profile::write_json(&path, &manifest).unwrap();
                Ok(SessionRef { id, name: name.into() })
            }),
            rules: Arc::new(|| (300_000, true, 4)),
            changed: Arc::new(move || {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }),
        };
        let server =
            Server { backend, key: Arc::new(RwLock::new(key.map(str::to_string))), lan, version: "9.9.9".into() };
        (server, changes)
    }

    struct Reply {
        status: StatusCode,
        headers: HeaderMap,
        body: Value,
    }

    fn call(server: &Server, method: &str, path: &str, headers: &[(&str, &str)], body: Option<&str>) -> Reply {
        let mut request = Request::builder().method(method).uri(path).header("host", "127.0.0.1:4649");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let request = request.body(Body::from(body.unwrap_or_default().to_string())).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let response = handle(server.clone(), request).await;
            let status = response.status();
            let headers = response.headers().clone();
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let body = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap() };
            Reply { status, headers, body }
        })
    }

    const JSON: (&str, &str) = ("content-type", "application/json");

    #[test]
    fn ping_reports_the_version() {
        let dir = temp("ping");
        let (server, _) = server(&dir, None, false);
        let reply = call(&server, "GET", "/v1/ping", &[], None);
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.body["apiVersion"], 1);
        assert_eq!(reply.body["version"], "9.9.9");
        assert_eq!(reply.body["auth"], false);
        let other = call(&server, "GET", "/v2/ping", &[], None);
        assert_eq!(
            (other.status, other.body["error"]["code"].as_str()),
            (StatusCode::NOT_FOUND, Some("unsupported_version"))
        );
        let bare = call(&server, "GET", "/ping", &[], None);
        assert_eq!(bare.status, StatusCode::NOT_FOUND);
        assert_eq!(call(&server, "POST", "/v1/ping", &[JSON], Some("{}")).status, StatusCode::METHOD_NOT_ALLOWED);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_key_is_required_when_set() {
        let dir = temp("auth");
        let (server, _) = server(&dir, Some("s3cret-key"), false);
        let none = call(&server, "GET", "/v1/ping", &[], None);
        assert_eq!(none.status, StatusCode::UNAUTHORIZED);
        assert_eq!(none.headers.get("www-authenticate").unwrap(), "Bearer");
        assert_eq!(none.body["error"]["code"], "unauthorized");
        let wrong = call(&server, "GET", "/v1/ping", &[("authorization", "Bearer nope")], None);
        assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
        assert_eq!(wrong.body["error"]["message"], "the API key is wrong");
        let basic = call(&server, "GET", "/v1/ping", &[("authorization", "Basic s3cret-key")], None);
        assert_eq!(basic.status, StatusCode::UNAUTHORIZED);
        let right = call(&server, "GET", "/v1/ping", &[("authorization", "Bearer s3cret-key")], None);
        assert_eq!((right.status, right.body["auth"].as_bool()), (StatusCode::OK, Some(true)));
        // A new key applies at once.
        *server.key.write().unwrap() = None;
        assert_eq!(call(&server, "GET", "/v1/ping", &[], None).status, StatusCode::OK);
        assert!(same_key("abc", "abc") && !same_key("abc", "abd") && !same_key("abc", "abcd"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn entries_go_in_come_out_and_go_away() {
        let dir = temp("crud");
        let (server, changes) = server(&dir, None, false);
        let body = r#"{"session": "Clannad", "startedAt": "2025-11-28T20:10:00+09:00", "durationSec": 1800, "chars": 9000, "lines": 120}"#;
        let made = call(&server, "POST", "/v1/entries", &[JSON, ("x-kimochi-client", "bee")], Some(body));
        assert_eq!(made.status, StatusCode::CREATED, "{}", made.body);
        let id = made.body["entry"]["id"].as_str().unwrap().to_string();
        assert_eq!(made.headers.get("location").unwrap(), &format!("/v1/entries/{id}"));
        assert_eq!(made.body["entry"]["client"], "bee");
        assert_eq!(made.body["entry"]["session"], "x-clannad");
        assert_eq!(changes.load(std::sync::atomic::Ordering::SeqCst), 1);

        let got = call(&server, "GET", &format!("/v1/entries/{id}"), &[], None);
        assert_eq!(got.body["entry"]["chars"], 9000);
        let patched = call(&server, "PATCH", &format!("/v1/entries/{id}"), &[JSON], Some(r#"{"chars": 9100}"#));
        assert_eq!((patched.status, patched.body["entry"]["chars"].as_u64()), (StatusCode::OK, Some(9100)));
        let listed = call(&server, "GET", "/v1/entries?session=clannad", &[], None);
        assert_eq!(listed.body["entries"].as_array().unwrap().len(), 1);
        let totals = call(&server, "GET", "/v1/totals?by=session", &[], None);
        assert_eq!(totals.body["rows"][0]["name"], "Clannad");
        assert_eq!(totals.body["total"]["chars"], 9100);
        let sessions = call(&server, "GET", "/v1/sessions", &[], None);
        assert_eq!(sessions.body["sessions"].as_array().unwrap().len(), 2);

        let put = call(&server, "PUT", "/v1/entries/bee-7", &[JSON], Some(r#"{"session": "Sakura", "chars": 5}"#));
        assert_eq!(put.status, StatusCode::CREATED);
        let again = call(&server, "PUT", "/v1/entries/bee-7", &[JSON], Some(r#"{"session": "Sakura", "chars": 6}"#));
        assert_eq!(again.status, StatusCode::OK);
        let taken =
            call(&server, "POST", "/v1/entries", &[JSON], Some(r#"{"id": "bee-7", "session": "Sakura", "chars": 6}"#));
        assert_eq!((taken.status, taken.body["error"]["code"].as_str()), (StatusCode::CONFLICT, Some("conflict")));

        let deleted = call(&server, "DELETE", &format!("/v1/entries/{id}"), &[], None);
        assert_eq!((deleted.status, deleted.body["deleted"].as_str()), (StatusCode::OK, Some(id.as_str())));
        let gone = call(&server, "GET", &format!("/v1/entries/{id}"), &[], None);
        assert_eq!((gone.status, gone.body["error"]["code"].as_str()), (StatusCode::NOT_FOUND, Some("not_found")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bad_requests_get_clear_errors() {
        let dir = temp("bad");
        let (server, changes) = server(&dir, None, false);
        let cases: &[(&str, &str, &[(&str, &str)], Option<&str>, StatusCode, &str)] = &[
            (
                "POST",
                "/v1/entries",
                &[],
                Some(r#"{"session": "a", "chars": 1}"#),
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "unsupported_media_type",
            ),
            ("POST", "/v1/entries", &[JSON], Some("{nope"), StatusCode::BAD_REQUEST, "invalid_json"),
            (
                "POST",
                "/v1/entries",
                &[JSON],
                Some(r#"{"session": "a", "chars": -3}"#),
                StatusCode::BAD_REQUEST,
                "invalid_request",
            ),
            (
                "POST",
                "/v1/entries",
                &[JSON],
                Some(r#"{"session": "a", "durationSec": 999999}"#),
                StatusCode::BAD_REQUEST,
                "invalid_request",
            ),
            ("POST", "/v1/entries", &[JSON], Some(r#"{"chars": 3}"#), StatusCode::BAD_REQUEST, "invalid_request"),
            (
                "POST",
                "/v1/entries",
                &[JSON, ("x-kimochi-client", "a\tb")],
                Some(r#"{"session": "a", "chars": 3}"#),
                StatusCode::BAD_REQUEST,
                "invalid_request",
            ),
            ("GET", "/v1/entries/..%2Fetc", &[], None, StatusCode::BAD_REQUEST, "invalid_request"),
            ("GET", "/v1/entries?from=yesterday", &[], None, StatusCode::BAD_REQUEST, "invalid_request"),
            ("GET", "/v1/entries?limit=0", &[], None, StatusCode::BAD_REQUEST, "invalid_request"),
            ("GET", "/v1/entries?sesion=a", &[], None, StatusCode::BAD_REQUEST, "invalid_request"),
            ("GET", "/v1/totals?by=week", &[], None, StatusCode::BAD_REQUEST, "invalid_request"),
            ("PATCH", "/v1/entries/missing", &[JSON], Some(r#"{"chars": 3}"#), StatusCode::NOT_FOUND, "not_found"),
            ("DELETE", "/v1/entries", &[], None, StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed"),
            ("GET", "/v1/nothing", &[], None, StatusCode::NOT_FOUND, "not_found"),
        ];
        for (method, path, headers, body, status, code) in cases {
            let reply = call(&server, method, path, headers, *body);
            assert_eq!(reply.status, *status, "{method} {path}: {}", reply.body);
            assert_eq!(reply.body["error"]["code"], *code, "{method} {path}");
            assert!(reply.body["error"]["message"].as_str().is_some_and(|m| !m.is_empty()));
        }
        let huge = format!(r#"{{"session": "a", "note": "{}"}}"#, "x".repeat(BODY_LIMIT));
        assert_eq!(call(&server, "POST", "/v1/entries", &[JSON], Some(&huge)).status, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(changes.load(std::sync::atomic::Ordering::SeqCst), 0, "nothing was written");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn web_pages_need_the_key_and_hosts_must_be_local() {
        let dir = temp("origins");
        let (open, _) = server(&dir, None, false);
        let elsewhere = ("origin", "https://example.com");
        let refused = call(&open, "GET", "/v1/ping", &[elsewhere], None);
        assert_eq!(
            (refused.status, refused.body["error"]["code"].as_str()),
            (StatusCode::FORBIDDEN, Some("origin_not_allowed"))
        );
        let local = call(&open, "GET", "/v1/ping", &[("origin", "http://localhost:5173")], None);
        assert_eq!(local.status, StatusCode::OK);
        assert_eq!(local.headers.get("access-control-allow-origin").unwrap(), "http://localhost:5173");

        let (keyed, _) = server(&dir, Some("k"), false);
        let preflight = call(&keyed, "OPTIONS", "/v1/entries", &[elsewhere], None);
        assert_eq!(preflight.status, StatusCode::NO_CONTENT);
        assert!(preflight
            .headers
            .get("access-control-allow-headers")
            .unwrap()
            .to_str()
            .unwrap()
            .contains("Authorization"));
        let with_key = call(&keyed, "GET", "/v1/ping", &[elsewhere, ("authorization", "Bearer k")], None);
        assert_eq!(with_key.status, StatusCode::OK);
        assert_eq!(with_key.headers.get("access-control-allow-origin").unwrap(), "https://example.com");

        // DNS rebinding: localhost only answers loopback names.
        let mut request = Request::builder().method("GET").uri("/v1/ping").header("host", "evil.example:4649");
        request = request.header("accept", "*/*");
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let status =
            runtime.block_on(async { handle(open.clone(), request.body(Body::empty()).unwrap()).await.status() });
        assert_eq!(status, StatusCode::FORBIDDEN);
        for host in ["localhost:4649", "127.0.0.1", "[::1]:4649", "LOCALHOST"] {
            assert!(loopback_host(host), "{host}");
        }
        for host in ["evil.example", "192.168.1.5:4649", "localhost.evil.example", ""] {
            assert!(!loopback_host(host), "{host}");
        }
        // On the LAN any Host is fine (it is reached by the computer's address).
        let (lan, _) = server(&dir, Some("k"), true);
        let mut request = Request::builder().method("GET").uri("/v1/ping").header("host", "192.168.1.5:4649");
        request = request.header("authorization", "Bearer k");
        let status =
            runtime.block_on(async { handle(lan.clone(), request.body(Body::empty()).unwrap()).await.status() });
        assert_eq!(status, StatusCode::OK);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_choose_the_address() {
        let config = Config::from_setting(&json!({}));
        assert_eq!(config, Config { enabled: false, port: DEFAULT_PORT, lan: false, key: None });
        assert_eq!(config.address().unwrap(), "127.0.0.1:4649".parse().unwrap());
        let lan = Config::from_setting(&json!({"enabled": true, "port": 5000, "lan": true, "apiKey": "  k  "}));
        assert_eq!(lan.address().unwrap(), "0.0.0.0:5000".parse().unwrap());
        assert_eq!(lan.key.as_deref(), Some("k"));
        assert_eq!(Config::from_setting(&json!({"apiKey": "   "})).key, None);
        assert!(Config::from_setting(&json!({"port": 80})).address().unwrap_err().contains("reserved"));
        assert_eq!(Config::from_setting(&json!({"port": 70000})).port, DEFAULT_PORT);

        // A taken port says so.
        let holder = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = holder.local_addr().unwrap().port();
        let taken = Config { enabled: true, port, lan: false, key: None };
        assert!(bind(&taken).unwrap_err().contains("already in use"), "{port}");
    }
}
