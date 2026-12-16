use crate::config::{
    ApplicationConfig, RateLimitKeyBy, RateLimitRule, ThrottlingPolicy, TrafficMonitoringPolicy,
};
use crate::pipeline::auth::AuthIdentity;
use bytes::Bytes;
use http::HeaderMap;
use pingora::http::ResponseHeader;
use pingora::proxy::Session;
use pingora::Result;
use redis::aio::MultiplexedConnection;
use redis::Script;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;
use tracing::warn;

const MAX_CACHEABLE_BODY_BYTES: usize = 1_048_576;

/// Atomic Redis Lua Token Bucket script.
///
/// KEYS[1]: bucket hash key
/// ARGV[1]: capacity (max tokens)
/// ARGV[2]: window_secs
/// ARGV[3]: now_ms
///
/// Returns `{ allowed (0|1), remaining_floor, retry_after_secs }`.
const TOKEN_BUCKET_LUA: &str = r#"
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local window_secs = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])

local window_ms = window_secs * 1000
local refill_rate_per_ms = capacity / window_ms

local data = redis.call('HMGET', key, 'tokens', 'last_ts')
local tokens = tonumber(data[1])
local last_ts = tonumber(data[2])

if tokens == nil or last_ts == nil then
  tokens = capacity
  last_ts = now_ms
else
  local elapsed = math.max(0, now_ms - last_ts)
  tokens = math.min(capacity, tokens + (elapsed * refill_rate_per_ms))
  last_ts = now_ms
end

local allowed = 0
local retry_after = 0
if tokens >= 1.0 then
  tokens = tokens - 1.0
  allowed = 1
else
  local deficit = 1.0 - tokens
  local wait_secs = math.ceil(deficit / (refill_rate_per_ms * 1000.0))
  retry_after = math.max(1, wait_secs)
end

local ttl_ms = math.max(1000, window_ms * 2)
redis.call('HSET', key, 'tokens', tostring(tokens), 'last_ts', tostring(last_ts))
redis.call('PEXPIRE', key, ttl_ms)

return { allowed, math.floor(tokens), retry_after }
"#;

/// Atomic Redis Lua fixed-window counter for Stage 6 Adaptive Throttling.
///
/// KEYS[1]: throttle counter key
/// ARGV[1]: window_secs
///
/// Returns current request count in the active window.
const THROTTLE_COUNTER_LUA: &str = r#"
local key = KEYS[1]
local window_secs = tonumber(ARGV[1])
local count = redis.call('INCR', key)
if count == 1 then
  redis.call('EXPIRE', key, window_secs)
end
return count
"#;

const DEFAULT_MAX_THROTTLE_DELAY_MS: u64 = 5_000;

/// Atomic Redis monthly quota increment script.
///
/// KEYS[1]: quota counter key
/// ARGV[1]: monthly_quota limit
/// ARGV[2]: ttl_secs (seconds until end of window, e.g. 32 days)
///
/// Returns `{ allowed (0|1), remaining, retry_after_secs }`.
const MONTHLY_QUOTA_LUA: &str = r#"
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local ttl_secs = tonumber(ARGV[2])

local current = tonumber(redis.call('GET', key) or '0')
if current >= limit then
  local rem_ttl = redis.call('TTL', key)
  if rem_ttl < 1 then rem_ttl = 60 end
  return { 0, 0, rem_ttl }
end

local next_val = redis.call('INCR', key)
if next_val == 1 then
  redis.call('EXPIRE', key, ttl_secs)
end
local remaining = math.max(0, limit - next_val)
return { 1, remaining, 0 }
"#;

/// Shared multiplexed Redis client wrapper used by Stage 6 rate limiting and
/// Service Result Cache.
pub struct RedisTrafficClient {
    redis_url: String,
    conn: RwLock<Option<MultiplexedConnection>>,
}

impl RedisTrafficClient {
    /// Creates a lazy Redis traffic client pointing at `redis_url`.
    pub fn new(redis_url: impl Into<String>) -> Self {
        Self {
            redis_url: redis_url.into(),
            conn: RwLock::new(None),
        }
    }

    async fn get_connection(
        &self,
    ) -> std::result::Result<MultiplexedConnection, redis::RedisError> {
        {
            let guard = self.conn.read().await;
            if let Some(existing) = guard.as_ref() {
                return Ok(existing.clone());
            }
        }

        let mut guard = self.conn.write().await;
        if let Some(existing) = guard.as_ref() {
            return Ok(existing.clone());
        }

        let client = redis::Client::open(self.redis_url.as_str())?;
        let new_conn = client.get_multiplexed_async_connection().await?;
        *guard = Some(new_conn.clone());
        Ok(new_conn)
    }

    async fn invalidate_connection(&self) {
        let mut guard = self.conn.write().await;
        *guard = None;
    }

    /// Checks Redis connectivity with a short timeout using `PING`.
    pub async fn ping(&self) -> bool {
        let fut = async {
            let mut conn = self.get_connection().await.ok()?;
            let res: std::result::Result<String, redis::RedisError> =
                redis::cmd("PING").query_async(&mut conn).await;
            match res {
                Ok(reply) if reply == "PONG" => Some(true),
                Ok(_) => Some(false),
                Err(_) => {
                    self.invalidate_connection().await;
                    None
                }
            }
        };
        matches!(
            tokio::time::timeout(std::time::Duration::from_millis(800), fut).await,
            Ok(Some(true))
        )
    }

    /// Evaluates one Token Bucket rule atomically in Redis.
    pub async fn check_token_bucket(
        &self,
        bucket_key: &str,
        limit: u64,
        window_secs: u64,
    ) -> std::result::Result<RateLimitOutcome, redis::RedisError> {
        let now_ms = current_unix_ms();
        let mut conn = self.get_connection().await?;
        let script = Script::new(TOKEN_BUCKET_LUA);
        let res: std::result::Result<(i64, i64, i64), redis::RedisError> = script
            .key(bucket_key)
            .arg(limit)
            .arg(window_secs)
            .arg(now_ms)
            .invoke_async(&mut conn)
            .await;

        let (allowed, remaining, retry_after) = match res {
            Ok(tuple) => tuple,
            Err(err) => {
                self.invalidate_connection().await;
                return Err(err);
            }
        };

        Ok(RateLimitOutcome {
            allowed: allowed == 1,
            remaining: u64::try_from(remaining.max(0)).unwrap_or(0),
            retry_after_secs: u64::try_from(retry_after.max(0)).unwrap_or(1),
        })
    }

    /// Evaluates an application's monthly quota counter atomically in Redis.
    pub async fn check_monthly_quota(
        &self,
        quota_key: &str,
        limit: u64,
    ) -> std::result::Result<RateLimitOutcome, redis::RedisError> {
        let mut conn = self.get_connection().await?;
        let script = Script::new(MONTHLY_QUOTA_LUA);
        let ttl_secs: u64 = 32 * 24 * 3600;
        let res: std::result::Result<(i64, i64, i64), redis::RedisError> = script
            .key(quota_key)
            .arg(limit)
            .arg(ttl_secs)
            .invoke_async(&mut conn)
            .await;

        let (allowed, remaining, retry_after) = match res {
            Ok(tuple) => tuple,
            Err(err) => {
                self.invalidate_connection().await;
                return Err(err);
            }
        };

        Ok(RateLimitOutcome {
            allowed: allowed == 1,
            remaining: u64::try_from(remaining.max(0)).unwrap_or(0),
            retry_after_secs: u64::try_from(retry_after.max(0)).unwrap_or(60),
        })
    }

    /// Increments an atomic Redis throttling counter for `window_secs` and returns
    /// the current count in the window.
    pub async fn increment_throttle_counter(
        &self,
        key: &str,
        window_secs: u64,
    ) -> std::result::Result<u64, String> {
        let mut conn = self
            .get_connection()
            .await
            .map_err(|err| format!("Redis connection error: {err}"))?;
        let script = Script::new(THROTTLE_COUNTER_LUA);
        let result: redis::RedisResult<i64> = script
            .key(key)
            .arg(window_secs)
            .invoke_async(&mut conn)
            .await;

        match result {
            Ok(count) => Ok(u64::try_from(count.max(0)).unwrap_or(0)),
            Err(err) => {
                self.invalidate_connection().await;
                Err(format!("Redis throttle script error: {err}"))
            }
        }
    }

    /// Fetches a cached response payload from Redis by `cache_key`.
    pub async fn get_cached_response(&self, cache_key: &str) -> Option<CachedHttpResponse> {
        let mut conn = match self.get_connection().await {
            Ok(c) => c,
            Err(err) => {
                warn!(error = %err, "Redis connection failed during cache lookup");
                return None;
            }
        };

        let raw: Option<Vec<u8>> = match redis::cmd("GET")
            .arg(cache_key)
            .query_async(&mut conn)
            .await
        {
            Ok(val) => val,
            Err(err) => {
                self.invalidate_connection().await;
                warn!(error = %err, "Redis GET failed during cache lookup");
                return None;
            }
        };

        let bytes = raw?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Stores a response payload in Redis with `SETEX cache_key ttl_secs`.
    pub async fn set_cached_response(
        &self,
        cache_key: &str,
        ttl_secs: u64,
        entry: &CachedHttpResponse,
    ) {
        if ttl_secs == 0 || entry.body.len() > MAX_CACHEABLE_BODY_BYTES {
            return;
        }
        let Ok(payload) = serde_json::to_vec(entry) else {
            return;
        };
        let mut conn = match self.get_connection().await {
            Ok(c) => c,
            Err(err) => {
                warn!(error = %err, "Redis connection failed during cache write");
                return;
            }
        };

        if let Err(err) = redis::cmd("SETEX")
            .arg(cache_key)
            .arg(ttl_secs)
            .arg(payload)
            .query_async::<()>(&mut conn)
            .await
        {
            self.invalidate_connection().await;
            warn!(error = %err, "Redis SETEX failed during cache write");
        }
    }

    /// Pushes a structured request telemetry event to Redis `{key_prefix}:analytics:events`
    /// with a short timeout, failing open so proxy latency is never impacted.
    pub async fn record_analytics_event(&self, key_prefix: &str, event: &AnalyticsEvent) {
        let Ok(payload) = serde_json::to_string(event) else {
            return;
        };
        let list_key = format!("{key_prefix}:analytics:events");
        let work = async {
            let mut conn = self.get_connection().await?;
            let mut pipe = redis::pipe();
            pipe.cmd("LPUSH").arg(&list_key).arg(&payload).ignore();
            pipe.cmd("LTRIM").arg(&list_key).arg(0).arg(4999).ignore();
            pipe.query_async::<()>(&mut conn).await
        };
        if let Ok(Err(_)) = tokio::time::timeout(std::time::Duration::from_millis(50), work).await {
            self.invalidate_connection().await;
        }
    }
}

/// Compact per-request analytics payload recorded to Redis by the Data Plane.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalyticsEvent {
    pub api_id: String,
    pub route_id: String,
    pub consumer_id: String,
    pub method: String,
    pub path: String,
    pub status: u16,
    pub latency_ms: u64,
    pub timestamp_ms: i64,
}

/// Outcome of a rate-limit or quota evaluation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RateLimitOutcome {
    pub allowed: bool,
    pub remaining: u64,
    pub retry_after_secs: u64,
}

/// Cached HTTP GET response stored in Redis.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedHttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// Evaluates Stage 1 `global_threat_protection.global_rps_limit` atomically
/// in Redis using a 1-second Token Bucket on `{key_prefix}:rl:global`.
///
/// Fails open on transient Redis outages so gateway availability is preserved.
pub async fn enforce_global_rps_limit(
    redis: &RedisTrafficClient,
    key_prefix: &str,
    global_rps_limit: u64,
) -> std::result::Result<(), RateLimitOutcome> {
    let bucket_key = format!("{key_prefix}:rl:global");
    match redis
        .check_token_bucket(&bucket_key, global_rps_limit, 1)
        .await
    {
        Ok(outcome) => {
            if !outcome.allowed {
                return Err(outcome);
            }
            Ok(())
        }
        Err(err) => {
            warn!(
                error = %err,
                key = %bucket_key,
                "Redis global RPS check failed; failing open"
            );
            Ok(())
        }
    }
}

/// Evaluates route-level rate limit rules and application plan limits
/// (`plan_rate_limit_rpm` & `plan_monthly_quota`) in Redis.
pub async fn enforce_rate_limits(
    redis: &RedisTrafficClient,
    key_prefix: &str,
    route_id: &str,
    policy: Option<&TrafficMonitoringPolicy>,
    auth_identity: Option<&AuthIdentity>,
    app_config: Option<&ApplicationConfig>,
    client_ip: Option<IpAddr>,
) -> std::result::Result<Option<u64>, RateLimitOutcome> {
    let mut min_remaining: Option<u64> = None;

    if let Some(rules) = policy.and_then(|p| p.rate_limits.as_ref()) {
        for rule in rules {
            let bucket_key =
                build_rate_limit_key(key_prefix, route_id, rule, auth_identity, client_ip);
            match redis
                .check_token_bucket(&bucket_key, rule.limit, rule.window_secs)
                .await
            {
                Ok(outcome) => {
                    if !outcome.allowed {
                        return Err(outcome);
                    }
                    min_remaining = Some(
                        min_remaining.map_or(outcome.remaining, |prev| prev.min(outcome.remaining)),
                    );
                }
                Err(err) => {
                    warn!(error = %err, key = %bucket_key, "Redis rate-limit check failed; failing open");
                }
            }
        }
    }

    if let (Some(identity), Some(app_cfg)) = (auth_identity, app_config) {
        if let Some(rpm) = app_cfg.plan_rate_limit_rpm {
            let plan_key = format!("{key_prefix}:rl:plan:{}", identity.application_id);
            match redis.check_token_bucket(&plan_key, rpm, 60).await {
                Ok(outcome) => {
                    if !outcome.allowed {
                        return Err(outcome);
                    }
                    min_remaining = Some(
                        min_remaining.map_or(outcome.remaining, |prev| prev.min(outcome.remaining)),
                    );
                }
                Err(err) => {
                    warn!(error = %err, key = %plan_key, "Redis plan RPM check failed; failing open");
                }
            }
        }

        if let Some(monthly_quota) = app_cfg.plan_monthly_quota {
            let quota_key = format!("{key_prefix}:quota:{}:current", identity.application_id);
            match redis.check_monthly_quota(&quota_key, monthly_quota).await {
                Ok(outcome) => {
                    if !outcome.allowed {
                        return Err(outcome);
                    }
                }
                Err(err) => {
                    warn!(error = %err, key = %quota_key, "Redis monthly quota check failed; failing open");
                }
            }
        }
    }

    Ok(min_remaining)
}

/// Computes the progressive delay (in milliseconds) for a caller's current
/// window request count under [`ThrottlingPolicy`].
pub fn compute_throttle_delay_ms(count: u64, policy: &ThrottlingPolicy) -> u64 {
    if count <= policy.soft_limit {
        return 0;
    }
    let excess = count.saturating_sub(policy.soft_limit);
    let max_delay = policy
        .max_delay_ms
        .unwrap_or(DEFAULT_MAX_THROTTLE_DELAY_MS)
        .max(policy.delay_ms);
    excess.saturating_mul(policy.delay_ms).min(max_delay)
}

/// Evaluates Stage 6 Adaptive Throttling in Redis and returns the non-blocking
/// delay in milliseconds to apply before forwarding to upstream (0 = no delay).
///
/// Fails open (returns `0`) on transient Redis errors so availability is preserved.
pub async fn evaluate_throttling(
    redis: &RedisTrafficClient,
    key_prefix: &str,
    route_id: &str,
    policy: &ThrottlingPolicy,
    auth_identity: Option<&AuthIdentity>,
    client_ip: Option<IpAddr>,
) -> u64 {
    let key = build_key_by(
        key_prefix,
        "throttle",
        route_id,
        policy.key_by,
        auth_identity,
        client_ip,
    );
    match redis
        .increment_throttle_counter(&key, policy.window_secs)
        .await
    {
        Ok(count) => compute_throttle_delay_ms(count, policy),
        Err(err) => {
            warn!(error = %err, key = %key, "Redis throttling check failed; failing open");
            0
        }
    }
}

fn build_key_by(
    prefix: &str,
    namespace: &str,
    route_id: &str,
    key_by: RateLimitKeyBy,
    auth_identity: Option<&AuthIdentity>,
    client_ip: Option<IpAddr>,
) -> String {
    match key_by {
        RateLimitKeyBy::Application => {
            let app = auth_identity.map_or("anonymous", |id| id.application_id.as_str());
            format!("{prefix}:{namespace}:{route_id}:app:{app}")
        }
        RateLimitKeyBy::Ip => {
            let ip_str = client_ip.map_or_else(|| "unknown".to_string(), |ip| ip.to_string());
            format!("{prefix}:{namespace}:{route_id}:ip:{ip_str}")
        }
        RateLimitKeyBy::Global => format!("{prefix}:{namespace}:{route_id}:global"),
    }
}

fn build_rate_limit_key(
    prefix: &str,
    route_id: &str,
    rule: &RateLimitRule,
    auth_identity: Option<&AuthIdentity>,
    client_ip: Option<IpAddr>,
) -> String {
    build_key_by(
        prefix,
        "rl",
        route_id,
        rule.key_by,
        auth_identity,
        client_ip,
    )
}

/// Builds a deterministic Redis cache key for GET requests.
pub fn build_cache_key(prefix: &str, route_id: &str, path_and_query: &str) -> String {
    format!("{prefix}:cache:{route_id}:{path_and_query}")
}

/// Builds a deterministic Redis cache key incorporating optional `vary_headers`.
pub fn build_cache_key_with_vary(
    prefix: &str,
    route_id: &str,
    path_and_query: &str,
    req_headers: &HeaderMap,
    vary_headers: Option<&[String]>,
) -> String {
    let base = build_cache_key(prefix, route_id, path_and_query);
    let Some(headers) = vary_headers else {
        return base;
    };
    let mut normalized: Vec<String> = headers
        .iter()
        .map(|h| h.trim().to_ascii_lowercase())
        .filter(|h| !h.is_empty())
        .collect();
    if normalized.is_empty() {
        return base;
    }
    normalized.sort();
    normalized.dedup();

    let mut suffix = String::new();
    for name in normalized {
        let val = req_headers
            .get(name.as_str())
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .unwrap_or("");
        suffix.push('|');
        suffix.push_str(&name);
        suffix.push('=');
        suffix.push_str(val);
    }
    format!("{base}:vary{suffix}")
}

/// Returns `(bypass_lookup, forbid_store)` based on request `Cache-Control`
/// directives (`no-cache`, `no-store`) when `respect_cache_control` is enabled.
pub fn parse_request_cache_control(
    req_headers: &HeaderMap,
    respect_cache_control: bool,
) -> (bool, bool) {
    if !respect_cache_control {
        return (false, false);
    }
    let Some(raw) = req_headers
        .get("cache-control")
        .and_then(|v| v.to_str().ok())
    else {
        return (false, false);
    };
    let mut bypass = false;
    let mut no_store = false;
    for directive in raw.split(',').map(|s| s.trim().to_ascii_lowercase()) {
        if directive == "no-cache" || directive == "max-age=0" {
            bypass = true;
        } else if directive == "no-store" {
            bypass = true;
            no_store = true;
        }
    }
    (bypass, no_store)
}

/// Returns `true` if upstream response `Cache-Control` forbids shared caching
/// (`no-store`, `no-cache`, or `private`) when `respect_cache_control` is enabled.
pub fn response_forbids_cache(resp_headers: &HeaderMap, respect_cache_control: bool) -> bool {
    if !respect_cache_control {
        return false;
    }
    let Some(raw) = resp_headers
        .get("cache-control")
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    raw.split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .any(|d| d == "no-store" || d == "no-cache" || d == "private")
}

/// Writes a cached HTTP response directly to `session`, adding `X-Cache: HIT`,
/// `X-Request-ID`, optional `X-RateLimit-Remaining`, and optional `X-Throttle-Delay-Ms`.
pub async fn send_cached_response(
    session: &mut Session,
    cached: &CachedHttpResponse,
    request_id: &str,
    rate_limit_remaining: Option<u64>,
    throttle_delay_ms: Option<u64>,
) -> Result<()> {
    let extra_headers = 3
        + usize::from(rate_limit_remaining.is_some())
        + usize::from(throttle_delay_ms.is_some_and(|d| d > 0));
    let mut header =
        ResponseHeader::build(cached.status, Some(cached.headers.len() + extra_headers))?;
    for (name, value) in &cached.headers {
        if name.eq_ignore_ascii_case("content-length")
            || name.eq_ignore_ascii_case("transfer-encoding")
            || name.eq_ignore_ascii_case("server")
            || name.eq_ignore_ascii_case("x-powered-by")
            || name.eq_ignore_ascii_case("x-request-id")
            || name.eq_ignore_ascii_case("x-cache")
            || name.eq_ignore_ascii_case("x-throttle-delay-ms")
        {
            continue;
        }
        header.insert_header(name.clone(), value.clone())?;
    }

    header.insert_header("Content-Length", cached.body.len().to_string())?;
    header.insert_header("X-Request-ID", request_id)?;
    header.insert_header("X-Cache", "HIT")?;
    if let Some(rem) = rate_limit_remaining {
        header.insert_header("X-RateLimit-Remaining", rem.to_string())?;
    }
    if let Some(delay) = throttle_delay_ms.filter(|&d| d > 0) {
        header.insert_header("X-Throttle-Delay-Ms", delay.to_string())?;
    }

    session
        .write_response_header(Box::new(header), false)
        .await?;
    let payload = if cached.body.is_empty() {
        None
    } else {
        Some(Bytes::from(cached.body.clone()))
    };
    session.write_response_body(payload, true).await?;
    Ok(())
}

fn current_unix_ms() -> u64 {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    u64::try_from(millis).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        AuthMethod, CachePolicy, ConfigSnapshot, EffectivePolicy, ErrorFormat, ErrorHandlingPolicy,
        GlobalThreatProtection, HttpMethod, IdentifyAndAuthorizePolicy, LookupMode, MockConfig,
        RouteSpec, RoutingPolicy, RoutingStrategy, TransportPolicy, UpstreamTarget,
    };
    use crate::pipeline::auth::hash_api_key;
    use crate::pipeline::GatewayProxy;
    use pingora::protocols::http::ServerSession;
    use pingora::protocols::l4::stream::Stream as L4Stream;
    use pingora::proxy::http_proxy;
    use pingora::server::configuration::ServerConf;
    use std::collections::HashMap;
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::watch;
    use uuid::Uuid;

    async fn spawn_counting_upstream() -> (SocketAddr, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind upstream");
        let addr = listener.local_addr().expect("upstream addr");
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let hits_req = Arc::clone(&hits_clone);
                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    let count = hits_req.fetch_add(1, Ordering::SeqCst) + 1;
                    let body = format!(r#"{{"upstream_hit":{count}}}"#);
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nServer: internal-node\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        (addr, hits)
    }

    async fn spawn_proxy_with_prefix(
        snapshot: ConfigSnapshot,
        redis_url: &str,
        key_prefix: String,
    ) -> (SocketAddr, watch::Sender<bool>) {
        let state = GatewayRuntimeState::from_snapshot(snapshot).expect("valid snapshot");
        let shared = new_shared_state(state);
        let conf = Arc::new(ServerConf::default());
        let proxy = Arc::new(http_proxy(
            &conf,
            GatewayProxy::with_redis(shared, redis_url, key_prefix),
        ));
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind proxy");
        let addr = listener.local_addr().expect("proxy addr");
        let (shutdown_tx, shutdown_rx) = watch::channel(false);

        tokio::spawn(async move {
            use pingora::apps::HttpServerApp;
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let proxy = Arc::clone(&proxy);
                let shutdown = shutdown_rx.clone();
                tokio::spawn(async move {
                    let l4 = L4Stream::from(stream);
                    let session = ServerSession::new_http1(Box::new(l4));
                    let _ = proxy.process_new_http(session, &shutdown).await;
                });
            }
        });

        (addr, shutdown_tx)
    }

    async fn send_raw(addr: SocketAddr, raw_req: &str) -> (u16, String, String) {
        let mut stream = tokio::net::TcpStream::connect(addr)
            .await
            .expect("connect proxy");
        stream.write_all(raw_req.as_bytes()).await.expect("write");
        let mut raw_resp = Vec::new();
        stream.read_to_end(&mut raw_resp).await.expect("read");
        let text = String::from_utf8_lossy(&raw_resp).into_owned();
        let (head, body) = text.split_once("\r\n\r\n").expect("http separator");
        let status = head
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|c| c.parse::<u16>().ok())
            .expect("status");
        (status, head.to_string(), body.to_string())
    }

    #[tokio::test]
    async fn redis_lua_token_bucket_returns_429_with_retry_after_and_remaining() {
        let redis_url = "redis://127.0.0.1:6379";
        let (upstream_addr, hits) = spawn_counting_upstream().await;
        let test_prefix = format!("test_m4_rl_{}", Uuid::new_v4());

        let mut applications = HashMap::new();
        applications.insert(
            "app_rl".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("rl-secret")],
                ..Default::default()
            },
        );

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "f".repeat(64)),
            generated_at: "2026-12-04T22:50:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![RouteSpec {
                route_id: "rt_rl".to_string(),
                api_id: "api_rl_v1".to_string(),
                protocol: None,
                method: HttpMethod::Get,
                path_pattern: "/v1/limited".to_string(),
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
                    identify_and_authorize: Some(IdentifyAndAuthorizePolicy {
                        methods: vec![AuthMethod::ApiKey],
                        lookup_mode: LookupMode::RegisteredApps,
                        api_key_header: Some("X-API-Key".to_string()),
                        jwks_uri: None,
                        jwt_issuer: None,
                        jwt_audience: None,
                        allowed_app_ids: vec!["app_rl".to_string()],
                        ..Default::default()
                    }),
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
                            url: format!("http://{upstream_addr}"),
                            weight: 1,
                        }],
                    },
                    traffic_monitoring: Some(TrafficMonitoringPolicy {
                        rate_limits: Some(vec![RateLimitRule {
                            key_by: RateLimitKeyBy::Application,
                            limit: 3,
                            window_secs: 60,
                        }]),
                        throttling: None,
                        cache: None,
                        log_invocation: None,
                    }),
                    response_processing: None,
                    error_handling: ErrorHandlingPolicy {
                        format: ErrorFormat::Rfc7807,
                        hide_upstream_details: true,
                        custom_responses: None,
                    },
                },
            }],
            applications,
        };

        let (proxy_addr, shutdown_tx) =
            spawn_proxy_with_prefix(snapshot, redis_url, test_prefix).await;

        let req = "GET /v1/limited HTTP/1.1\r\nHost: localhost\r\nX-API-Key: rl-secret\r\nConnection: close\r\n\r\n";

        // Requests 1, 2, 3 succeed with X-RateLimit-Remaining 2, 1, 0
        for expected_rem in [2_u64, 1, 0] {
            let (status, head, _) = send_raw(proxy_addr, req).await;
            assert_eq!(status, 200);
            let lower = head.to_ascii_lowercase();
            assert!(
                lower.contains(&format!("x-ratelimit-remaining: {expected_rem}")),
                "expected X-RateLimit-Remaining: {expected_rem} in {head}"
            );
        }

        // Request 4 exceeds limit -> 429 Too Many Requests with Retry-After & X-RateLimit-Remaining: 0
        let (status_429, head_429, body_429) = send_raw(proxy_addr, req).await;
        assert_eq!(status_429, 429);
        let lower_429 = head_429.to_ascii_lowercase();
        assert!(lower_429.contains("content-type: application/problem+json"));
        assert!(lower_429.contains("retry-after:"));
        assert!(lower_429.contains("x-ratelimit-remaining: 0"));
        assert!(lower_429.contains("x-request-id:"));
        assert!(body_429.contains(r#""status":429"#));
        assert_eq!(hits.load(Ordering::SeqCst), 3);

        let _ = shutdown_tx.send(true);
    }

    #[tokio::test]
    async fn service_result_cache_stores_get_response_and_skips_upstream_on_hit() {
        let redis_url = "redis://127.0.0.1:6379";
        let (upstream_addr, hits) = spawn_counting_upstream().await;
        let test_prefix = format!("test_m4_cache_{}", Uuid::new_v4());

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "e".repeat(64)),
            generated_at: "2026-12-04T22:50:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![RouteSpec {
                route_id: "rt_cache".to_string(),
                api_id: "api_cache_v1".to_string(),
                protocol: None,
                method: HttpMethod::Get,
                path_pattern: "/v1/catalog/{id}".to_string(),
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
                            url: format!("http://{upstream_addr}"),
                            weight: 1,
                        }],
                    },
                    traffic_monitoring: Some(TrafficMonitoringPolicy {
                        rate_limits: None,
                        throttling: None,
                        cache: Some(CachePolicy {
                            enabled: true,
                            ttl_secs: 30,
                            ..Default::default()
                        }),
                        log_invocation: None,
                    }),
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

        let (proxy_addr, shutdown_tx) =
            spawn_proxy_with_prefix(snapshot, redis_url, test_prefix).await;

        let req =
            "GET /v1/catalog/42?lang=id HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";

        // 1) Cache MISS -> hits upstream once
        let (s1, h1, b1) = send_raw(proxy_addr, req).await;
        assert_eq!(s1, 200);
        assert!(h1.to_ascii_lowercase().contains("x-cache: miss"));
        assert_eq!(b1, r#"{"upstream_hit":1}"#);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // 2) Cache HIT -> returns exact same body without hitting upstream
        let (s2, h2, b2) = send_raw(proxy_addr, req).await;
        assert_eq!(s2, 200);
        assert!(h2.to_ascii_lowercase().contains("x-cache: hit"));
        assert!(!h2.to_ascii_lowercase().contains("server:"));
        assert_eq!(b2, r#"{"upstream_hit":1}"#);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // 3) Different query key -> Cache MISS -> hits upstream a second time
        let req_other =
            "GET /v1/catalog/42?lang=en HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
        let (s3, h3, b3) = send_raw(proxy_addr, req_other).await;
        assert_eq!(s3, 200);
        assert!(h3.to_ascii_lowercase().contains("x-cache: miss"));
        assert_eq!(b3, r#"{"upstream_hit":2}"#);
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        let _ = shutdown_tx.send(true);
    }

    #[test]
    fn throttling_and_cache_vary_computes_progressive_delay_and_vary_keys() {
        let policy = ThrottlingPolicy {
            key_by: RateLimitKeyBy::Ip,
            soft_limit: 2,
            window_secs: 60,
            delay_ms: 40,
            max_delay_ms: Some(100),
        };
        assert_eq!(compute_throttle_delay_ms(1, &policy), 0);
        assert_eq!(compute_throttle_delay_ms(2, &policy), 0);
        assert_eq!(compute_throttle_delay_ms(3, &policy), 40);
        assert_eq!(compute_throttle_delay_ms(4, &policy), 80);
        assert_eq!(compute_throttle_delay_ms(10, &policy), 100);

        let mut h_en = HeaderMap::new();
        h_en.insert("accept-language", "en-US".parse().expect("hdr"));
        let mut h_id = HeaderMap::new();
        h_id.insert("accept-language", "id-ID".parse().expect("hdr"));
        let vary = vec!["Accept-Language".to_string()];
        let k_en = build_cache_key_with_vary("gw", "rt_1", "/items", &h_en, Some(&vary));
        let k_id = build_cache_key_with_vary("gw", "rt_1", "/items", &h_id, Some(&vary));
        assert_ne!(k_en, k_id);
        assert!(k_en.contains("accept-language=en-US"));

        let mut h_nc = HeaderMap::new();
        h_nc.insert("cache-control", "no-cache".parse().expect("hdr"));
        assert_eq!(parse_request_cache_control(&h_nc, true), (true, false));
        assert_eq!(parse_request_cache_control(&h_nc, false), (false, false));

        let mut h_ns = HeaderMap::new();
        h_ns.insert("cache-control", "private, no-store".parse().expect("hdr"));
        assert!(response_forbids_cache(&h_ns, true));
        assert!(!response_forbids_cache(&h_ns, false));
    }

    #[tokio::test]
    async fn throttling_and_cache_vary_enforces_delay_and_cache_control_end_to_end() {
        let redis_url =
            std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6379".to_string());
        let (upstream_addr, hits) = spawn_counting_upstream().await;
        let test_prefix = format!("test-m12-02-{}", Uuid::new_v4());

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "7".repeat(64)),
            generated_at: "2026-12-16T23:35:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![RouteSpec {
                route_id: "rt_throttle_vary".to_string(),
                api_id: "api_catalog_v1".to_string(),
                protocol: None,
                method: HttpMethod::Get,
                path_pattern: "/v1/feed".to_string(),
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
                            url: format!("http://{upstream_addr}"),
                            weight: 1,
                        }],
                    },
                    traffic_monitoring: Some(TrafficMonitoringPolicy {
                        rate_limits: None,
                        throttling: Some(ThrottlingPolicy {
                            key_by: RateLimitKeyBy::Ip,
                            soft_limit: 2,
                            window_secs: 60,
                            delay_ms: 35,
                            max_delay_ms: Some(80),
                        }),
                        cache: Some(CachePolicy {
                            enabled: true,
                            ttl_secs: 30,
                            vary_headers: Some(vec!["Accept-Language".to_string()]),
                            respect_cache_control: Some(true),
                        }),
                        log_invocation: None,
                    }),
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

        let (proxy_addr, shutdown_tx) =
            spawn_proxy_with_prefix(snapshot, &redis_url, test_prefix).await;

        // 1) Request 1 (en-US): within soft_limit=2 -> no throttle header, cache MISS
        let req_en = "GET /v1/feed HTTP/1.1\r\nHost: localhost\r\nAccept-Language: en-US\r\nConnection: close\r\n\r\n";
        let (s1, h1, b1) = send_raw(proxy_addr, req_en).await;
        assert_eq!(s1, 200);
        assert!(h1.to_ascii_lowercase().contains("x-cache: miss"));
        assert!(!h1.to_ascii_lowercase().contains("x-throttle-delay-ms:"));
        assert_eq!(b1, r#"{"upstream_hit":1}"#);

        // 2) Request 2 (id-ID): different Accept-Language -> separate vary cache MISS, still within soft_limit=2
        let req_id = "GET /v1/feed HTTP/1.1\r\nHost: localhost\r\nAccept-Language: id-ID\r\nConnection: close\r\n\r\n";
        let (s2, h2, b2) = send_raw(proxy_addr, req_id).await;
        assert_eq!(s2, 200);
        assert!(h2.to_ascii_lowercase().contains("x-cache: miss"));
        assert!(!h2.to_ascii_lowercase().contains("x-throttle-delay-ms:"));
        assert_eq!(b2, r#"{"upstream_hit":2}"#);

        // 3) Request 3 (en-US): exceeds soft_limit=2 -> slowed by 35ms (X-Throttle-Delay-Ms: 35) & cache HIT!
        let started = std::time::Instant::now();
        let (s3, h3, b3) = send_raw(proxy_addr, req_en).await;
        let elapsed_ms = started.elapsed().as_millis();
        assert_eq!(s3, 200);
        assert!(h3.to_ascii_lowercase().contains("x-cache: hit"));
        assert!(h3.to_ascii_lowercase().contains("x-throttle-delay-ms: 35"));
        assert!(
            elapsed_ms >= 30,
            "expected >=30ms throttle delay, got {elapsed_ms}ms"
        );
        assert_eq!(b3, r#"{"upstream_hit":1}"#);
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        // 4) Request 4 (en-US + Cache-Control: no-cache): bypasses cache -> upstream hit #3 & slowed by 70ms
        let req_nocache = "GET /v1/feed HTTP/1.1\r\nHost: localhost\r\nAccept-Language: en-US\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
        let (s4, h4, b4) = send_raw(proxy_addr, req_nocache).await;
        assert_eq!(s4, 200);
        assert!(h4.to_ascii_lowercase().contains("x-cache: miss"));
        assert!(h4.to_ascii_lowercase().contains("x-throttle-delay-ms: 70"));
        assert_eq!(b4, r#"{"upstream_hit":3}"#);
        assert_eq!(hits.load(Ordering::SeqCst), 3);

        let _ = shutdown_tx.send(true);
    }
}
