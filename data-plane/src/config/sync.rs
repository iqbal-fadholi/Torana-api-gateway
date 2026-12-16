use crate::config::state::{swap_snapshot, SharedGatewayState};
use crate::config::{ConfigError, ConfigSnapshot};
use async_trait::async_trait;
use futures_util::StreamExt;
use pingora::server::ShutdownWatch;
use pingora::services::background::BackgroundService;
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::time::Duration;
use subtle::ConstantTimeEq;
use tokio::sync::watch;
use tracing::{error, info, warn};

/// Default Redis Pub/Sub channel published by Control Plane on snapshot release.
pub const DEFAULT_CONFIG_UPDATED_CHANNEL: &str = "gateway:config:updated";

/// Default fallback polling interval when Redis Pub/Sub is quiet or disconnected.
pub const DEFAULT_POLL_INTERVAL_SECS: u64 = 30;

/// Errors raised during snapshot checksum verification, fetch, or hot reload.
#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error("HTTP request to control plane failed: {0}")]
    Http(#[from] reqwest::Error),

    #[error("control plane returned non-success status {status} from {url}")]
    HttpStatus { status: u16, url: String },

    #[error("redis error: {0}")]
    Redis(#[from] redis::RedisError),

    #[error("snapshot config error: {0}")]
    Config(#[from] ConfigError),

    #[error("failed to canonicalize snapshot for checksum: {0}")]
    Canonicalize(#[from] serde_json::Error),

    #[error("snapshot SHA-256 checksum mismatch (expected {expected}, got {actual})")]
    ChecksumMismatch { expected: String, actual: String },
}

/// Configuration for the Data Plane zero-downtime config sync service.
#[derive(Debug, Clone)]
pub struct ConfigSyncConfig {
    pub control_plane_url: String,
    pub internal_token: Option<String>,
    pub redis_url: String,
    pub pubsub_channel: String,
    pub poll_interval: Duration,
    pub http_timeout: Duration,
    pub reconnect_delay: Duration,
}

impl Default for ConfigSyncConfig {
    fn default() -> Self {
        Self {
            control_plane_url: "http://127.0.0.1:3000".to_string(),
            internal_token: None,
            redis_url: "redis://127.0.0.1:6379".to_string(),
            pubsub_channel: DEFAULT_CONFIG_UPDATED_CHANNEL.to_string(),
            poll_interval: Duration::from_secs(DEFAULT_POLL_INTERVAL_SECS),
            http_timeout: Duration::from_secs(5),
            reconnect_delay: Duration::from_secs(2),
        }
    }
}

impl ConfigSyncConfig {
    /// Reads sync configuration from environment variables, returning `None`
    /// when `CONTROL_PLANE_URL` is unset or empty.
    pub fn from_env() -> Option<Self> {
        let control_plane_url = std::env::var("CONTROL_PLANE_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())?;

        let internal_token = std::env::var("INTERNAL_CONFIG_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let redis_url = std::env::var("REDIS_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "redis://127.0.0.1:6379".to_string());

        let pubsub_channel = std::env::var("CONFIG_PUBSUB_CHANNEL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_CONFIG_UPDATED_CHANNEL.to_string());

        let poll_secs = std::env::var("CONFIG_POLL_INTERVAL_SECS")
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .filter(|&secs| secs >= 1)
            .unwrap_or(DEFAULT_POLL_INTERVAL_SECS);

        Some(Self {
            control_plane_url,
            internal_token,
            redis_url,
            pubsub_channel,
            poll_interval: Duration::from_secs(poll_secs),
            ..Self::default()
        })
    }
}

#[derive(Debug, Deserialize)]
struct ConfigUpdateEvent {
    version: Option<u64>,
}

/// Computes the deterministic SHA-256 checksum (`sha256:<64 hex>`) from a
/// pre-parsed JSON [`Value`] by canonicalizing it with `"checksum": ""` and
/// recursively sorted object keys.
fn compute_value_checksum(mut value: Value) -> Result<String, SyncError> {
    if let Value::Object(ref mut map) = value {
        map.insert("checksum".to_string(), Value::String(String::new()));
    }
    let canonical = canonicalize_json(value);
    let bytes = serde_json::to_vec(&canonical)?;
    let digest = Sha256::digest(&bytes);

    let mut hex_out = String::with_capacity("sha256:".len() + 64);
    hex_out.push_str("sha256:");
    for byte in digest {
        let _ = write!(&mut hex_out, "{byte:02x}");
    }
    Ok(hex_out)
}

/// Computes the deterministic SHA-256 checksum (`sha256:<64 hex>`) of a
/// [`ConfigSnapshot`] by canonicalizing its JSON with `"checksum": ""` and
/// recursively sorted object keys.
pub fn compute_snapshot_checksum(snapshot: &ConfigSnapshot) -> Result<String, SyncError> {
    let value = serde_json::to_value(snapshot)?;
    compute_value_checksum(value)
}

/// Verifies `snapshot.checksum` against [`compute_snapshot_checksum`] using
/// constant-time byte comparison.
pub fn verify_snapshot_checksum(snapshot: &ConfigSnapshot) -> Result<(), SyncError> {
    let expected = compute_snapshot_checksum(snapshot)?;
    let matches: bool = snapshot
        .checksum
        .as_bytes()
        .ct_eq(expected.as_bytes())
        .into();
    if !matches {
        return Err(SyncError::ChecksumMismatch {
            expected,
            actual: snapshot.checksum.clone(),
        });
    }
    Ok(())
}

/// Verifies `actual_checksum` against the canonical SHA-256 of the raw JSON wire
/// payload so optional omitted fields match Control Plane's digest calculation.
pub fn verify_raw_snapshot_checksum(
    raw_json: &str,
    actual_checksum: &str,
) -> Result<(), SyncError> {
    let value: Value = serde_json::from_str(raw_json)?;
    let expected = compute_value_checksum(value)?;
    let matches: bool = actual_checksum.as_bytes().ct_eq(expected.as_bytes()).into();
    if !matches {
        return Err(SyncError::ChecksumMismatch {
            expected,
            actual: actual_checksum.to_string(),
        });
    }
    Ok(())
}

fn canonicalize_json(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let sorted: BTreeMap<String, Value> = map
                .into_iter()
                .map(|(k, v)| (k, canonicalize_json(v)))
                .collect();
            let mut out = Map::new();
            for (k, v) in sorted {
                out.insert(k, v);
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(canonicalize_json).collect()),
        other => other,
    }
}

/// Parses, validates schema invariants, checks SHA-256 checksum, and atomically
/// swaps the snapshot into `shared` via [`ArcSwap`].
///
/// On any failure, the previous runtime state in `shared` remains intact.
pub fn apply_snapshot_json(shared: &SharedGatewayState, raw_json: &str) -> Result<u64, SyncError> {
    let snapshot = ConfigSnapshot::from_json_str(raw_json)?;
    verify_raw_snapshot_checksum(raw_json, &snapshot.checksum)?;

    let current = shared.load();
    if snapshot.version == current.version() && snapshot.checksum == current.snapshot.checksum {
        return Ok(snapshot.version);
    }

    let version = swap_snapshot(shared, snapshot)?;
    Ok(version)
}

/// Fetches a snapshot from `GET /internal/config/snapshot[?version=N]` using
/// `X-Internal-Token` authentication when configured.
pub async fn fetch_snapshot_json(
    client: &Client,
    config: &ConfigSyncConfig,
    version: Option<u64>,
) -> Result<String, SyncError> {
    let base = config.control_plane_url.trim_end_matches('/');
    let url = match version {
        Some(v) => format!("{base}/internal/config/snapshot?version={v}"),
        None => format!("{base}/internal/config/snapshot"),
    };

    let mut request = client.get(&url);
    if let Some(token) = &config.internal_token {
        request = request.header("X-Internal-Token", token);
    }

    let response = request.send().await?;
    let status = response.status();
    if !status.is_success() {
        return Err(SyncError::HttpStatus {
            status: status.as_u16(),
            url,
        });
    }

    Ok(response.text().await?)
}

/// Fetches and atomically applies a snapshot. Any fetch, parse, validation, or
/// checksum error leaves `shared` serving the previous state.
pub async fn fetch_and_apply_snapshot(
    client: &Client,
    config: &ConfigSyncConfig,
    shared: &SharedGatewayState,
    version: Option<u64>,
) -> Result<u64, SyncError> {
    let raw = fetch_snapshot_json(client, config, version).await?;
    let prev_version = shared.load().version();
    let applied_version = apply_snapshot_json(shared, &raw)?;
    if applied_version != prev_version {
        info!(
            previous_version = prev_version,
            new_version = applied_version,
            "applied new gateway configuration snapshot via ArcSwap"
        );
    }
    Ok(applied_version)
}

/// Background service that listens to Redis Pub/Sub (`gateway:config:updated`)
/// and falls back to periodic HTTP polling every 30 seconds.
pub struct ConfigSyncService {
    config: ConfigSyncConfig,
    shared: SharedGatewayState,
    client: Client,
}

impl ConfigSyncService {
    /// Creates a new [`ConfigSyncService`].
    pub fn new(config: ConfigSyncConfig, shared: SharedGatewayState) -> Result<Self, SyncError> {
        let client = Client::builder().timeout(config.http_timeout).build()?;
        Ok(Self {
            config,
            shared,
            client,
        })
    }

    /// Runs the Pub/Sub + fallback polling loop until `shutdown` signals `true`.
    pub async fn run_until_shutdown(&self, mut shutdown: watch::Receiver<bool>) {
        // Initial best-effort pull so the data plane catches up on startup.
        if let Err(err) =
            fetch_and_apply_snapshot(&self.client, &self.config, &self.shared, None).await
        {
            warn!(error = %err, "initial control plane snapshot pull failed; keeping current state");
        }

        let mut poll_ticker = tokio::time::interval(self.config.poll_interval);
        poll_ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        // Consume the immediate first tick since we just ran the initial pull.
        poll_ticker.tick().await;

        loop {
            if *shutdown.borrow() {
                break;
            }

            match self.connect_pubsub().await {
                Ok(mut pubsub) => {
                    info!(
                        channel = %self.config.pubsub_channel,
                        "subscribed to Redis config update channel"
                    );
                    let mut stream = pubsub.on_message();
                    loop {
                        tokio::select! {
                            biased;
                            changed = shutdown.changed() => {
                                if changed.is_err() || *shutdown.borrow() {
                                    return;
                                }
                            }
                            maybe_msg = stream.next() => {
                                match maybe_msg {
                                    Some(msg) => {
                                        let payload: String = msg.get_payload().unwrap_or_default();
                                        let version = parse_update_version(&payload);
                                        if let Err(err) = fetch_and_apply_snapshot(
                                            &self.client,
                                            &self.config,
                                            &self.shared,
                                            version,
                                        ).await {
                                            error!(
                                                error = %err,
                                                version = ?version,
                                                "rejected config snapshot from Pub/Sub notification; keeping previous state"
                                            );
                                        }
                                    }
                                    None => {
                                        warn!("Redis Pub/Sub stream disconnected; falling back to polling until reconnect");
                                        break;
                                    }
                                }
                            }
                            _ = poll_ticker.tick() => {
                                if let Err(err) = fetch_and_apply_snapshot(
                                    &self.client,
                                    &self.config,
                                    &self.shared,
                                    None,
                                ).await {
                                    warn!(
                                        error = %err,
                                        "fallback config poll failed; keeping previous state"
                                    );
                                }
                            }
                        }
                    }
                }
                Err(err) => {
                    warn!(
                        error = %err,
                        "Redis Pub/Sub unavailable; relying on fallback polling"
                    );
                }
            }

            // Wait before retrying Redis Pub/Sub while continuing fallback polls.
            let reconnect_sleep = tokio::time::sleep(self.config.reconnect_delay);
            tokio::pin!(reconnect_sleep);
            loop {
                tokio::select! {
                    biased;
                    changed = shutdown.changed() => {
                        if changed.is_err() || *shutdown.borrow() {
                            return;
                        }
                    }
                    _ = &mut reconnect_sleep => {
                        break;
                    }
                    _ = poll_ticker.tick() => {
                        if let Err(err) = fetch_and_apply_snapshot(
                            &self.client,
                            &self.config,
                            &self.shared,
                            None,
                        ).await {
                            warn!(
                                error = %err,
                                "fallback config poll failed while Redis disconnected; keeping previous state"
                            );
                        }
                    }
                }
            }
        }
    }

    async fn connect_pubsub(&self) -> Result<redis::aio::PubSub, SyncError> {
        let client = redis::Client::open(self.config.redis_url.as_str())?;
        let mut pubsub = client.get_async_pubsub().await?;
        pubsub.subscribe(&self.config.pubsub_channel).await?;
        Ok(pubsub)
    }
}

fn parse_update_version(payload: &str) -> Option<u64> {
    let trimmed = payload.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(event) = serde_json::from_str::<ConfigUpdateEvent>(trimmed) {
        return event.version;
    }
    trimmed.parse::<u64>().ok()
}

#[async_trait]
impl BackgroundService for ConfigSyncService {
    async fn start(&self, mut shutdown: ShutdownWatch) {
        let (tx, rx) = watch::channel(*shutdown.borrow());
        let forwarder = tokio::spawn(async move {
            loop {
                if *shutdown.borrow() {
                    let _ = tx.send(true);
                    break;
                }
                if shutdown.changed().await.is_err() {
                    let _ = tx.send(true);
                    break;
                }
                if *shutdown.borrow() {
                    let _ = tx.send(true);
                    break;
                }
            }
        });

        self.run_until_shutdown(rx).await;
        forwarder.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        EffectivePolicy, ErrorFormat, ErrorHandlingPolicy, GlobalThreatProtection, HttpMethod,
        MockConfig, RouteSpec, RoutingPolicy, RoutingStrategy, TransportPolicy, UpstreamTarget,
    };
    use crate::pipeline::GatewayProxy;
    use pingora::protocols::http::ServerSession;
    use pingora::protocols::l4::stream::Stream as L4Stream;
    use pingora::proxy::http_proxy;
    use pingora::server::configuration::ServerConf;
    use redis::AsyncCommands;
    use std::collections::HashMap;
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn build_signed_snapshot(version: u64, route_path: &str, upstream_url: &str) -> ConfigSnapshot {
        let mut snapshot = ConfigSnapshot {
            version,
            checksum: format!("sha256:{}", "0".repeat(64)),
            generated_at: "2026-12-04T12:00:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![RouteSpec {
                route_id: format!("rt_v{version}"),
                api_id: "api_sync_v1".to_string(),
                protocol: None,
                method: HttpMethod::Get,
                path_pattern: route_path.to_string(),
                mock: MockConfig {
                    enabled: false,
                    status_code: None,
                    headers: None,
                    body: None,
                    rules: None,
                },
                effective_policy: EffectivePolicy {
                    threat_protection: None,
                    transport: TransportPolicy {
                        require_https: false,
                        on_plain_http: None,
                    },
                    identify_and_authorize: None,
                    request_processing: None,
                    routing: RoutingPolicy {
                        strategy: RoutingStrategy::StraightThrough,
                        algorithm: None,
                        connect_timeout_ms: 1000,
                        read_timeout_ms: 2000,
                        strip_prefix: None,
                        path_rewrite: None,
                        conditions: None,
                        outbound_auth: None,
                        retry: None,
                        circuit_breaker: None,
                        traffic_split: None,
                        service_discovery: None,
                        upstreams: vec![UpstreamTarget {
                            url: upstream_url.to_string(),
                            weight: 1,
                        }],
                    },
                    traffic_monitoring: None,
                    response_processing: None,
                    error_handling: ErrorHandlingPolicy {
                        format: ErrorFormat::Rfc7807,
                        hide_upstream_details: true,
                        custom_responses: None,
                    },
                },
            }],
            applications: HashMap::new(),
        };

        snapshot.checksum = compute_snapshot_checksum(&snapshot).expect("checksum computes");
        snapshot
    }

    async fn spawn_mock_control_plane(
        expected_token: &'static str,
        snapshots: Arc<HashMap<Option<u64>, String>>,
        request_count: Arc<AtomicUsize>,
    ) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind control plane mock");
        let addr = listener.local_addr().expect("control plane local_addr");

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let snapshots = Arc::clone(&snapshots);
                let request_count = Arc::clone(&request_count);
                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let req_str = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req_str.lines().next().unwrap_or("");
                    let target = first_line.split_whitespace().nth(1).unwrap_or("/");

                    let has_token = req_str.lines().any(|line| {
                        let lower = line.to_ascii_lowercase();
                        lower == format!("x-internal-token: {expected_token}").to_ascii_lowercase()
                    });

                    if !has_token {
                        let resp = "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        let _ = socket.write_all(resp.as_bytes()).await;
                        let _ = socket.shutdown().await;
                        return;
                    }

                    request_count.fetch_add(1, Ordering::SeqCst);
                    let version_param = target
                        .split_once("version=")
                        .and_then(|(_, rest)| rest.split('&').next())
                        .and_then(|v| v.parse::<u64>().ok());

                    if let Some(body) = snapshots
                        .get(&version_param)
                        .or_else(|| snapshots.get(&None))
                    {
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = socket.write_all(resp.as_bytes()).await;
                    } else {
                        let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        let _ = socket.write_all(resp.as_bytes()).await;
                    }
                    let _ = socket.shutdown().await;
                });
            }
        });

        addr
    }

    async fn spawn_tagged_upstream(tag: &'static str) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind tagged upstream");
        let addr = listener.local_addr().expect("upstream local_addr");

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0_u8; 2048];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let body = format!(r#"{{"upstream":"{tag}"}}"#);
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        addr
    }

    async fn send_get(addr: SocketAddr, path: &str) -> (u16, String) {
        let mut stream = tokio::net::TcpStream::connect(addr)
            .await
            .expect("connect proxy");
        let req = format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        stream.write_all(req.as_bytes()).await.expect("write req");
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).await.expect("read resp");
        let text = String::from_utf8_lossy(&raw).into_owned();
        let (head, body) = text.split_once("\r\n\r\n").expect("http separator");
        let status = head
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|c| c.parse::<u16>().ok())
            .expect("status");
        (status, body.to_string())
    }

    #[test]
    fn checksum_validation_accepts_valid_and_rejects_corrupt_snapshot() {
        let v1 = build_signed_snapshot(1, "/v1/orders", "http://127.0.0.1:9000");
        assert!(verify_snapshot_checksum(&v1).is_ok());

        let state = GatewayRuntimeState::from_snapshot(v1.clone()).expect("v1 state");
        let shared = new_shared_state(state);

        // Tampered route upstream without updating checksum -> rejected, v1 preserved
        let mut tampered = build_signed_snapshot(2, "/v1/orders", "http://127.0.0.1:9999");
        tampered.routes[0].effective_policy.routing.upstreams[0].url =
            "http://evil.invalid:9000".to_string();
        let tampered_json = serde_json::to_string(&tampered).expect("serialize tampered");

        assert!(matches!(
            apply_snapshot_json(&shared, &tampered_json),
            Err(SyncError::ChecksumMismatch { .. })
        ));
        assert_eq!(shared.load().version(), 1);

        // Malformed JSON -> rejected, v1 preserved
        assert!(matches!(
            apply_snapshot_json(&shared, "{not valid json"),
            Err(SyncError::Config(ConfigError::Json(_)))
        ));
        assert_eq!(shared.load().version(), 1);

        // Valid v2 snapshot -> accepted and swapped
        let v2 = build_signed_snapshot(2, "/v2/orders", "http://127.0.0.1:9001");
        let v2_json = serde_json::to_string(&v2).expect("serialize v2");
        let applied = apply_snapshot_json(&shared, &v2_json).expect("v2 applies");
        assert_eq!(applied, 2);
        assert_eq!(shared.load().version(), 2);
    }

    #[tokio::test]
    async fn fallback_polling_applies_snapshot_when_redis_unavailable() {
        let v1 = build_signed_snapshot(1, "/v1/a", "http://127.0.0.1:9000");
        let v2 = build_signed_snapshot(2, "/v1/b", "http://127.0.0.1:9000");
        let v2_json = serde_json::to_string(&v2).expect("serialize v2");

        let mut snapshots = HashMap::new();
        snapshots.insert(None, v2_json);
        let hits = Arc::new(AtomicUsize::new(0));
        let cp_addr =
            spawn_mock_control_plane("secret-internal-token", Arc::new(snapshots), hits.clone())
                .await;

        let shared = new_shared_state(GatewayRuntimeState::from_snapshot(v1).expect("v1 state"));
        let sync_cfg = ConfigSyncConfig {
            control_plane_url: format!("http://{cp_addr}"),
            internal_token: Some("secret-internal-token".to_string()),
            // Closed port so Redis Pub/Sub fails and fallback polling must succeed.
            redis_url: "redis://127.0.0.1:1".to_string(),
            pubsub_channel: DEFAULT_CONFIG_UPDATED_CHANNEL.to_string(),
            poll_interval: Duration::from_millis(50),
            http_timeout: Duration::from_secs(2),
            reconnect_delay: Duration::from_millis(100),
        };

        let service = ConfigSyncService::new(sync_cfg, Arc::clone(&shared)).expect("sync service");
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let handle = tokio::spawn(async move {
            service.run_until_shutdown(shutdown_rx).await;
        });

        tokio::time::timeout(Duration::from_secs(3), async {
            while shared.load().version() != 2 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("fallback polling should apply v2");

        assert!(hits.load(Ordering::SeqCst) >= 1);
        assert!(shared
            .load()
            .match_route(HttpMethod::Get, "/v1/b")
            .is_some());

        let _ = shutdown_tx.send(true);
        let _ = handle.await;
    }

    #[tokio::test]
    async fn redis_pubsub_hot_reloads_proxy_with_zero_failed_requests() {
        let redis_url = "redis://127.0.0.1:6379";
        let Ok(redis_client) = redis::Client::open(redis_url) else {
            panic!("invalid test redis url");
        };
        let mut redis_conn = redis_client
            .get_multiplexed_async_connection()
            .await
            .expect("local Redis (gw-redis on :6379) must be running for M2-03 integration test");

        let u1_addr = spawn_tagged_upstream("v1").await;
        let u2_addr = spawn_tagged_upstream("v2").await;

        let v1 = build_signed_snapshot(1, "/v1/orders", &format!("http://{u1_addr}"));
        let v2 = build_signed_snapshot(2, "/v1/orders", &format!("http://{u2_addr}"));
        let mut corrupt_v99 = build_signed_snapshot(99, "/v1/orders", &format!("http://{u2_addr}"));
        corrupt_v99.checksum = format!("sha256:{}", "f".repeat(64));

        let mut snapshots = HashMap::new();
        snapshots.insert(Some(1), serde_json::to_string(&v1).expect("v1 json"));
        snapshots.insert(Some(2), serde_json::to_string(&v2).expect("v2 json"));
        snapshots.insert(
            Some(99),
            serde_json::to_string(&corrupt_v99).expect("v99 json"),
        );
        snapshots.insert(None, serde_json::to_string(&v1).expect("latest json"));

        let cp_hits = Arc::new(AtomicUsize::new(0));
        let cp_addr = spawn_mock_control_plane("cp-token-m2", Arc::new(snapshots), cp_hits).await;

        let shared = new_shared_state(GatewayRuntimeState::from_snapshot(v1).expect("v1 state"));
        let sync_cfg = ConfigSyncConfig {
            control_plane_url: format!("http://{cp_addr}"),
            internal_token: Some("cp-token-m2".to_string()),
            redis_url: redis_url.to_string(),
            pubsub_channel: DEFAULT_CONFIG_UPDATED_CHANNEL.to_string(),
            poll_interval: Duration::from_secs(30),
            http_timeout: Duration::from_secs(2),
            reconnect_delay: Duration::from_millis(100),
        };

        let sync_service =
            ConfigSyncService::new(sync_cfg, Arc::clone(&shared)).expect("sync service");
        let (sync_shutdown_tx, sync_shutdown_rx) = watch::channel(false);
        let sync_handle = tokio::spawn(async move {
            sync_service.run_until_shutdown(sync_shutdown_rx).await;
        });

        // Start real Pingora HttpProxy
        let conf = Arc::new(ServerConf::default());
        let proxy = Arc::new(http_proxy(&conf, GatewayProxy::new(Arc::clone(&shared))));
        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind proxy");
        let proxy_addr = proxy_listener.local_addr().expect("proxy addr");
        let (proxy_shutdown_tx, proxy_shutdown_rx) = watch::channel(false);

        tokio::spawn(async move {
            use pingora::apps::HttpServerApp;
            loop {
                let Ok((stream, _)) = proxy_listener.accept().await else {
                    break;
                };
                let proxy = Arc::clone(&proxy);
                let shutdown = proxy_shutdown_rx.clone();
                tokio::spawn(async move {
                    let l4 = L4Stream::from(stream);
                    let session = ServerSession::new_http1(Box::new(l4));
                    let _ = proxy.process_new_http(session, &shutdown).await;
                });
            }
        });

        // Wait briefly for Pub/Sub subscription to establish
        tokio::time::sleep(Duration::from_millis(150)).await;

        // Continuously fire HTTP requests across Pub/Sub hot reload -> zero failed requests
        let stop_traffic = Arc::new(AtomicBool::new(false));
        let stop_traffic_clone = Arc::clone(&stop_traffic);
        let saw_v1 = Arc::new(AtomicBool::new(false));
        let saw_v2 = Arc::new(AtomicBool::new(false));
        let saw_v1_clone = Arc::clone(&saw_v1);
        let saw_v2_clone = Arc::clone(&saw_v2);
        let traffic_task = tokio::spawn(async move {
            let mut total = 0_usize;
            while !stop_traffic_clone.load(Ordering::Relaxed) {
                let (status, body) = send_get(proxy_addr, "/v1/orders").await;
                assert_eq!(status, 200, "zero failed requests expected during reload");
                if body.contains(r#""upstream":"v1""#) {
                    saw_v1_clone.store(true, Ordering::SeqCst);
                } else if body.contains(r#""upstream":"v2""#) {
                    saw_v2_clone.store(true, Ordering::SeqCst);
                } else {
                    panic!("unexpected upstream body: {body}");
                }
                total += 1;
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            total
        });

        // First publish a corrupt snapshot (version 99) -> must be rejected, stay on v1
        let _: i64 = redis_conn
            .publish(DEFAULT_CONFIG_UPDATED_CHANNEL, r#"{"version":99}"#)
            .await
            .expect("publish v99");
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(shared.load().version(), 1);

        // Now publish valid version 2 -> Data Plane reloads and switches routing to u2
        let _: i64 = redis_conn
            .publish(DEFAULT_CONFIG_UPDATED_CHANNEL, r#"{"version":2}"#)
            .await
            .expect("publish v2");

        tokio::time::timeout(Duration::from_secs(3), async {
            while !saw_v2.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("proxy should route to v2 after Redis Pub/Sub event");

        stop_traffic.store(true, Ordering::Relaxed);
        let total_requests = traffic_task.await.expect("traffic task completed");
        assert!(total_requests >= 5);
        assert!(saw_v1.load(Ordering::SeqCst));
        assert!(saw_v2.load(Ordering::SeqCst));
        assert_eq!(shared.load().version(), 2);

        let _ = proxy_shutdown_tx.send(true);
        let _ = sync_shutdown_tx.send(true);
        let _ = sync_handle.await;
    }
}
