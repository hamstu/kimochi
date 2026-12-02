//! Authenticated loopback WebSocket fast lane between Kimochi windows.
//!
//! On WebKitGTK (Linux / Steam Deck) and WKWebView (macOS), `BroadcastChannel` is storage-partitioned
//! between Hachidori's loopback origin (`http://127.0.0.1:<port>`) and `overlay`'s third-party
//! `lane.html` iframe, forcing every extension RPC over `ext_relay_bytes` -> Tauri `Channel::send` ->
//! `evaluateJavaScript` on the receiving webview's main thread.
//!
//! This module serves an ephemeral, per-session, token-authenticated WebSocket router on
//! `127.0.0.1:0` (`TCP_NODELAY`). Each window connects once at
//! `ws://127.0.0.1:<port>/relay?token=<token>&label=<label>` and sends `<target>\n<json>` text
//! frames; the router slices `<target>` without parsing JSON and forwards `<from>\n<json>` directly
//! to the target window's socket on Tokio worker threads — zero main-thread `eval()` blocking.
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, RwLock};

/// Maximum incoming frame / reassembled message size (32 MiB — covers large multi-dict responses
/// and local archive chunks while bounding memory).
const MAX_MESSAGE_BYTES: usize = 32 * 1024 * 1024;
const MAX_HTTP_HEAD: usize = 16 * 1024;
const OPCODE_CONTINUATION: u8 = 0x0;
const OPCODE_TEXT: u8 = 0x1;
const OPCODE_BINARY: u8 = 0x2;
const OPCODE_CLOSE: u8 = 0x8;
const OPCODE_PING: u8 = 0x9;
const OPCODE_PONG: u8 = 0xA;

#[derive(Debug, Clone, Serialize)]
pub struct WsRelayInfo {
    pub port: u16,
    pub token: String,
}

#[derive(Clone)]
struct Peer {
    id: u64,
    tx: mpsc::UnboundedSender<Outbound>,
}

enum Outbound {
    Text(String),
    Pong(Vec<u8>),
}

struct Server {
    info: WsRelayInfo,
    peers: Arc<RwLock<HashMap<String, Peer>>>,
    next_id: Arc<AtomicU64>,
}

static SERVER: OnceLock<Result<WsRelayInfo, String>> = OnceLock::new();

/// Start (or return) the process-wide loopback WebSocket relay.
pub fn info() -> Result<WsRelayInfo, String> {
    SERVER
        .get_or_init(|| {
            let std_listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
            std_listener.set_nonblocking(true).map_err(|e| e.to_string())?;
            let port = std_listener.local_addr().map_err(|e| e.to_string())?.port();
            let token = random_token()?;
            let info = WsRelayInfo { port, token };
            let server = Arc::new(Server {
                info: info.clone(),
                peers: Arc::new(RwLock::new(HashMap::new())),
                next_id: Arc::new(AtomicU64::new(1)),
            });
            tauri::async_runtime::spawn(async move {
                match TcpListener::from_std(std_listener) {
                    Ok(listener) => accept_loop(listener, server).await,
                    Err(error) => eprintln!("kimochi: ws relay failed to start: {error}"),
                }
            });
            Ok(info)
        })
        .clone()
}

fn random_token() -> Result<String, String> {
    let mut raw = [0u8; 32];
    getrandom::getrandom(&mut raw).map_err(|e| format!("ws relay rng: {e}"))?;
    let mut hex = String::with_capacity(64);
    for b in raw {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn valid_label(label: &str) -> bool {
    !label.is_empty() && label.len() <= 64 && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

async fn accept_loop(listener: TcpListener, server: Arc<Server>) {
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            continue;
        };
        let _ = stream.set_nodelay(true);
        let server = server.clone();
        tauri::async_runtime::spawn(async move {
            let _ = handle_connection(stream, server).await;
        });
    }
}

struct UpgradeRequest {
    label: String,
    ws_key: String,
}

fn parse_upgrade(head: &[u8], expected_token: &str) -> Result<UpgradeRequest, &'static str> {
    let text = std::str::from_utf8(head).map_err(|_| "bad utf8")?;
    let mut lines = text.split("\r\n");
    let first = lines.next().ok_or("empty request")?;
    let mut parts = first.split(' ');
    let method = parts.next().ok_or("no method")?;
    let path_and_query = parts.next().ok_or("no path")?;
    if method != "GET" {
        return Err("method not allowed");
    }
    let url = tauri::Url::parse(&format!("http://127.0.0.1{path_and_query}")).map_err(|_| "bad url")?;
    if url.path() != "/relay" {
        return Err("not found");
    }
    let mut token = None;
    let mut label = None;
    for (k, v) in url.query_pairs() {
        if k == "token" {
            token = Some(v.into_owned());
        } else if k == "label" {
            label = Some(v.into_owned());
        }
    }
    let token = token.ok_or("missing token")?;
    if !constant_time_eq(token.as_bytes(), expected_token.as_bytes()) {
        return Err("forbidden");
    }
    let label = label.ok_or("missing label")?;
    if !valid_label(&label) {
        return Err("invalid label");
    }
    let mut upgrade_ws = false;
    let mut ws_key = None;
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            let name = name.trim();
            let value = value.trim();
            if name.eq_ignore_ascii_case("upgrade") && value.eq_ignore_ascii_case("websocket") {
                upgrade_ws = true;
            } else if name.eq_ignore_ascii_case("sec-websocket-key") && !value.is_empty() {
                ws_key = Some(value.to_owned());
            }
        }
    }
    if !upgrade_ws {
        return Err("not websocket");
    }
    let ws_key = ws_key.ok_or("missing key")?;
    Ok(UpgradeRequest { label, ws_key })
}

async fn handle_connection(mut stream: TcpStream, server: Arc<Server>) -> Result<(), String> {
    let mut head = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    let head_end = loop {
        if let Some(pos) = head.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        if head.len() >= MAX_HTTP_HEAD {
            let _ = stream.write_all(b"HTTP/1.1 431 Request Header Fields Too Large\r\n\r\n").await;
            return Ok(());
        }
        let n = stream.read(&mut chunk).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(());
        }
        head.extend_from_slice(&chunk[..n]);
    };

    let upgrade = match parse_upgrade(&head[..head_end], &server.info.token) {
        Ok(req) => req,
        Err(reason) => {
            let status = if reason == "forbidden" || reason == "missing token" {
                "403 Forbidden"
            } else if reason == "not found" {
                "404 Not Found"
            } else {
                "400 Bad Request"
            };
            let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nConnection: close\r\n\r\n").as_bytes()).await;
            return Ok(());
        }
    };

    let accept = tungstenite::handshake::derive_accept_key(upgrade.ws_key.as_bytes());
    let response = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    stream.write_all(response.as_bytes()).await.map_err(|e| e.to_string())?;

    let leftover = head.split_off(head_end);
    let (read_half, mut write_half) = stream.into_split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Outbound>();
    let id = server.next_id.fetch_add(1, Ordering::Relaxed);
    let label = upgrade.label;
    server.peers.write().await.insert(label.clone(), Peer { id, tx: tx.clone() });

    let writer = tauri::async_runtime::spawn(async move {
        while let Some(msg) = rx.recv().await {
            let res = match msg {
                Outbound::Text(text) => write_frame(&mut write_half, OPCODE_TEXT, text.as_bytes()).await,
                Outbound::Pong(data) => write_frame(&mut write_half, OPCODE_PONG, &data).await,
            };
            if res.is_err() {
                break;
            }
        }
    });

    let mut reader = PrefixedReader { prefix: leftover, pos: 0, inner: read_half };
    let mut fragmented = Vec::new();
    let mut in_fragment = false;
    loop {
        let Some((fin, opcode, payload)) = read_frame(&mut reader).await else {
            break;
        };
        match opcode {
            OPCODE_CLOSE => break,
            OPCODE_PING => {
                let _ = tx.send(Outbound::Pong(payload));
            }
            OPCODE_PONG => {}
            OPCODE_TEXT | OPCODE_BINARY => {
                if fin {
                    in_fragment = false;
                    fragmented.clear();
                    route_message(&server, &label, payload).await;
                } else {
                    fragmented.clear();
                    fragmented.extend_from_slice(&payload);
                    in_fragment = true;
                }
            }
            OPCODE_CONTINUATION if in_fragment => {
                if fragmented.len() + payload.len() > MAX_MESSAGE_BYTES {
                    break;
                }
                fragmented.extend_from_slice(&payload);
                if fin {
                    in_fragment = false;
                    let completed = std::mem::take(&mut fragmented);
                    route_message(&server, &label, completed).await;
                }
            }
            _ => break,
        }
    }

    writer.abort();
    let mut peers = server.peers.write().await;
    if peers.get(&label).is_some_and(|peer| peer.id == id) {
        peers.remove(&label);
    }
    Ok(())
}

async fn route_message(server: &Server, from: &str, payload: Vec<u8>) {
    let Ok(text) = String::from_utf8(payload) else {
        return;
    };
    let Some((target, body)) = text.split_once('\n') else {
        return;
    };
    if target.is_empty() {
        return;
    }
    let tx = {
        let peers = server.peers.read().await;
        peers.get(target).map(|peer| peer.tx.clone())
    };
    if let Some(tx) = tx {
        let mut out = String::with_capacity(from.len() + 1 + body.len());
        out.push_str(from);
        out.push('\n');
        out.push_str(body);
        let _ = tx.send(Outbound::Text(out));
    }
}

struct PrefixedReader<R> {
    prefix: Vec<u8>,
    pos: usize,
    inner: R,
}

impl<R: AsyncRead + Unpin> PrefixedReader<R> {
    async fn read_exact(&mut self, buf: &mut [u8]) -> std::io::Result<()> {
        let mut filled = 0;
        if self.pos < self.prefix.len() {
            let take = (self.prefix.len() - self.pos).min(buf.len());
            buf[..take].copy_from_slice(&self.prefix[self.pos..self.pos + take]);
            self.pos += take;
            filled += take;
            if self.pos == self.prefix.len() {
                self.prefix = Vec::new();
                self.pos = 0;
            }
        }
        if filled < buf.len() {
            self.inner.read_exact(&mut buf[filled..]).await?;
        }
        Ok(())
    }
}

async fn read_frame<R: AsyncRead + Unpin>(reader: &mut PrefixedReader<R>) -> Option<(bool, u8, Vec<u8>)> {
    let mut hdr = [0u8; 2];
    reader.read_exact(&mut hdr).await.ok()?;
    let fin = (hdr[0] & 0x80) != 0;
    let opcode = hdr[0] & 0x0f;
    let masked = (hdr[1] & 0x80) != 0;
    let len_code = hdr[1] & 0x7f;
    let len: usize = match len_code {
        0..=125 => usize::from(len_code),
        126 => {
            let mut ext = [0u8; 2];
            reader.read_exact(&mut ext).await.ok()?;
            usize::from(u16::from_be_bytes(ext))
        }
        127 => {
            let mut ext = [0u8; 8];
            reader.read_exact(&mut ext).await.ok()?;
            usize::try_from(u64::from_be_bytes(ext)).ok()?
        }
        _ => return None,
    };
    if len > MAX_MESSAGE_BYTES {
        return None;
    }
    let mask = if masked {
        let mut m = [0u8; 4];
        reader.read_exact(&mut m).await.ok()?;
        Some(m)
    } else {
        None
    };
    let mut payload = vec![0u8; len];
    if len > 0 {
        reader.read_exact(&mut payload).await.ok()?;
        if let Some(m) = mask {
            for (i, byte) in payload.iter_mut().enumerate() {
                *byte ^= m[i & 3];
            }
        }
    }
    Some((fin, opcode, payload))
}

async fn write_frame<W: AsyncWrite + Unpin>(writer: &mut W, opcode: u8, payload: &[u8]) -> std::io::Result<()> {
    let mut hdr = [0u8; 10];
    hdr[0] = 0x80 | opcode;
    let hdr_len = if payload.len() <= 125 {
        hdr[1] = payload.len() as u8;
        2
    } else if payload.len() <= u16::MAX as usize {
        hdr[1] = 126;
        hdr[2..4].copy_from_slice(&(payload.len() as u16).to_be_bytes());
        4
    } else {
        hdr[1] = 127;
        hdr[2..10].copy_from_slice(&(payload.len() as u64).to_be_bytes());
        10
    };
    writer.write_all(&hdr[..hdr_len]).await?;
    if !payload.is_empty() {
        writer.write_all(payload).await?;
    }
    writer.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrade_parser_requires_valid_token_and_label() {
        let ok = b"GET /relay?token=abc123&label=ext-hachidori HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
        let parsed = parse_upgrade(ok, "abc123").expect("valid upgrade");
        assert_eq!(parsed.label, "ext-hachidori");
        assert_eq!(parsed.ws_key, "dGhlIHNhbXBsZSBub25jZQ==");

        assert_eq!(parse_upgrade(ok, "wrong").err(), Some("forbidden"));
        let bad_label =
            b"GET /relay?token=abc123&label=bad/label HTTP/1.1\r\nUpgrade: websocket\r\nSec-WebSocket-Key: x\r\n\r\n";
        assert_eq!(parse_upgrade(bad_label, "abc123").err(), Some("invalid label"));
    }

    #[tokio::test]
    async fn routes_large_messages_between_two_peers_and_rejects_bad_token() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = "test-secret-token".to_string();
        let server = Arc::new(Server {
            info: WsRelayInfo { port, token: token.clone() },
            peers: Arc::new(RwLock::new(HashMap::new())),
            next_id: Arc::new(AtomicU64::new(1)),
        });
        let accept_task = tokio::spawn({
            let server = server.clone();
            async move {
                loop {
                    let Ok((stream, _)) = listener.accept().await else {
                        break;
                    };
                    let _ = stream.set_nodelay(true);
                    let server = server.clone();
                    tokio::spawn(async move {
                        let _ = handle_connection(stream, server).await;
                    });
                }
            }
        });

        // Unauthenticated client is rejected with 403.
        let bad_url = format!("ws://127.0.0.1:{port}/relay?token=nope&label=overlay");
        let err = tokio::task::spawn_blocking(move || tungstenite::connect(bad_url)).await.unwrap();
        assert!(err.is_err());

        // Connect two authenticated peers (`overlay` and `ext-hachidori`) and exchange a 256 KB frame.
        let url_a = format!("ws://127.0.0.1:{port}/relay?token={token}&label=overlay");
        let url_b = format!("ws://127.0.0.1:{port}/relay?token={token}&label=ext-hachidori");
        let result = tokio::task::spawn_blocking(move || {
            let (mut a, _) = tungstenite::connect(url_a).unwrap();
            let (mut b, _) = tungstenite::connect(url_b).unwrap();
            let large_json = format!("{{\"kind\":\"ext\",\"pad\":\"{}\"}}", "あ".repeat(90_000));
            let wire = format!("overlay\n{large_json}");
            b.send(tungstenite::Message::Text(wire.into())).unwrap();
            let received = a.read().unwrap().into_text().unwrap();
            let (from, body) = received.split_once('\n').unwrap();
            assert_eq!(from, "ext-hachidori");
            assert_eq!(body, large_json);
            let _ = a.close(None);
            let _ = b.close(None);
            body.len()
        })
        .await
        .unwrap();
        assert!(result > 250_000);
        accept_task.abort();
    }
}
