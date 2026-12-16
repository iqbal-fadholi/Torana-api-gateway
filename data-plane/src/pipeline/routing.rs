use crate::config::{
    ConditionOperator, ConditionSource, LoadBalancerAlgorithm, OutboundAuthConfig,
    OutboundAuthType, PathRewriteConfig, RouteSpec, RoutingCondition, RoutingConditionMatch,
    RoutingPolicy, RoutingStrategy, StickyKeyBy, TrafficSplitPolicy, UpstreamTarget,
};
use crate::pipeline::resilience::{
    backoff_duration, CircuitBreakerRegistry, ServiceDiscoveryRegistry, UpstreamConnectionTracker,
};
use crate::variables::VariableContext;
use base64::Engine;
use http::Uri;
use pingora::http::RequestHeader;
use pingora::upstreams::peer::HttpPeer;
use pingora::{Error, ErrorType};
use regex::Regex;
use std::net::{SocketAddr, ToSocketAddrs};
use std::time::Duration;

/// Errors raised while resolving routes or building upstream Pingora peers.
#[derive(Debug, thiserror::Error)]
pub enum RoutingError {
    #[error("route '{route_id}' has no configured upstreams")]
    NoUpstreams { route_id: String },

    #[error("invalid upstream URL '{url}': {reason}")]
    InvalidUpstreamUrl { url: String, reason: String },

    #[error("failed to resolve upstream host '{host}:{port}': {source}")]
    AddressResolution {
        host: String,
        port: u16,
        #[source]
        source: std::io::Error,
    },

    #[error("invalid path_rewrite regex '{pattern}': {reason}")]
    InvalidPathRewriteRegex { pattern: String, reason: String },
}

/// Parsed and socket-resolved upstream target metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpstreamEndpoint {
    pub sock_addr: SocketAddr,
    pub tls: bool,
    pub sni: String,
    pub host_header: String,
    pub base_path: String,
}

/// Parses an upstream base URL (`http://host[:port][/base]` or `https://...`)
/// and resolves its target socket address without panicking.
pub fn parse_upstream_url(raw_url: &str) -> Result<UpstreamEndpoint, RoutingError> {
    let uri: Uri = raw_url
        .parse()
        .map_err(|err| RoutingError::InvalidUpstreamUrl {
            url: raw_url.to_string(),
            reason: format!("URI parse error: {err}"),
        })?;

    let scheme = uri
        .scheme_str()
        .ok_or_else(|| RoutingError::InvalidUpstreamUrl {
            url: raw_url.to_string(),
            reason: "missing URL scheme".to_string(),
        })?;

    let (tls, default_port) = match scheme {
        "http" => (false, 80_u16),
        "https" => (true, 443_u16),
        other => {
            return Err(RoutingError::InvalidUpstreamUrl {
                url: raw_url.to_string(),
                reason: format!("unsupported scheme '{other}'"),
            });
        }
    };

    let host = uri.host().ok_or_else(|| RoutingError::InvalidUpstreamUrl {
        url: raw_url.to_string(),
        reason: "missing host".to_string(),
    })?;
    let port = uri.port_u16().unwrap_or(default_port);

    let host_header = if uri.port_u16().is_some() {
        format!("{host}:{port}")
    } else {
        host.to_string()
    };

    let raw_path = uri.path().trim_end_matches('/');
    let base_path = if raw_path.is_empty() || raw_path == "/" {
        String::new()
    } else {
        raw_path.to_string()
    };

    let sock_addr = (host, port)
        .to_socket_addrs()
        .map_err(|source| RoutingError::AddressResolution {
            host: host.to_string(),
            port,
            source,
        })?
        .next()
        .ok_or_else(|| RoutingError::InvalidUpstreamUrl {
            url: raw_url.to_string(),
            reason: format!("no socket address resolved for '{host}:{port}'"),
        })?;

    Ok(UpstreamEndpoint {
        sock_addr,
        tls,
        sni: if tls { host.to_string() } else { String::new() },
        host_header,
        base_path,
    })
}

/// Selects the target upstream according to Stage 5 Routing strategy and
/// algorithm (`STRAIGHT_THROUGH`, `ROUND_ROBIN`, or `WEIGHTED_ROUND_ROBIN`),
/// without evaluating conditional rules.
pub fn select_upstream<'a>(
    route_id: &str,
    policy: &'a RoutingPolicy,
    sequence: usize,
) -> Result<&'a UpstreamTarget, RoutingError> {
    select_upstream_from_pool(route_id, policy, &policy.upstreams, sequence)
}

/// Evaluates `routing.conditions[]` (header, query param, JWT claim, and/or
/// Canary percentage) using `var_ctx` and falls back to `policy.upstreams`
/// when no condition matches.
pub fn select_upstream_for_request<'a>(
    route_id: &str,
    policy: &'a RoutingPolicy,
    sequence: usize,
    var_ctx: Option<&VariableContext<'_>>,
) -> Result<&'a UpstreamTarget, RoutingError> {
    let pool = resolve_candidate_pool(policy, sequence, var_ctx);
    select_upstream_from_pool(route_id, policy, pool, sequence)
}

fn condition_matches(
    cond: &RoutingCondition,
    sequence: usize,
    var_ctx: Option<&VariableContext<'_>>,
) -> bool {
    if let Some(predicate) = &cond.r#match {
        let Some(ctx) = var_ctx else {
            return false;
        };
        if !evaluate_predicate(predicate, ctx) {
            return false;
        }
    }

    if let Some(pct) = cond.canary_percent {
        if pct < 100 {
            let bucket = sequence % 100;
            if bucket >= usize::from(pct) {
                return false;
            }
        }
    }

    true
}

pub(crate) fn evaluate_predicate(
    predicate: &RoutingConditionMatch,
    ctx: &VariableContext<'_>,
) -> bool {
    let actual: Option<String> = match predicate.source {
        ConditionSource::Header => ctx.lookup(&format!("request.headers.{}", predicate.key)),
        ConditionSource::Query => ctx.lookup(&format!("request.query.{}", predicate.key)),
        ConditionSource::JwtClaim => {
            let norm_key = normalize_claim_key(&predicate.key);
            ctx.lookup(&format!("auth.jwt.claims.{norm_key}"))
        }
    };

    let operator = predicate.operator.unwrap_or(if predicate.value.is_some() {
        ConditionOperator::Equals
    } else {
        ConditionOperator::Exists
    });

    match operator {
        ConditionOperator::Exists => actual.is_some(),
        ConditionOperator::Equals => match (actual, predicate.value.as_deref()) {
            (Some(val), Some(expected)) => val == expected,
            _ => false,
        },
        ConditionOperator::Prefix => match (actual, predicate.value.as_deref()) {
            (Some(val), Some(prefix)) => val.starts_with(prefix),
            _ => false,
        },
        ConditionOperator::Regex => match (actual, predicate.value.as_deref()) {
            (Some(val), Some(pattern)) => Regex::new(pattern)
                .map(|re| re.is_match(&val))
                .unwrap_or(false),
            _ => false,
        },
    }
}

fn normalize_claim_key(raw: &str) -> &str {
    let trimmed = raw.trim();
    let unwrapped = trimmed
        .strip_prefix("${")
        .and_then(|s| s.strip_suffix('}'))
        .map(str::trim)
        .unwrap_or(trimmed);
    unwrapped
        .strip_prefix("auth.jwt.claims.")
        .unwrap_or(unwrapped)
}

fn select_upstream_from_pool<'a>(
    route_id: &str,
    policy: &'a RoutingPolicy,
    pool: &'a [UpstreamTarget],
    sequence: usize,
) -> Result<&'a UpstreamTarget, RoutingError> {
    select_upstream_from_pool_with_conn(route_id, policy, pool, sequence, None)
}

fn select_upstream_from_pool_with_conn<'a>(
    route_id: &str,
    policy: &'a RoutingPolicy,
    pool: &'a [UpstreamTarget],
    sequence: usize,
    conn_tracker: Option<&UpstreamConnectionTracker>,
) -> Result<&'a UpstreamTarget, RoutingError> {
    if pool.is_empty() {
        return Err(RoutingError::NoUpstreams {
            route_id: route_id.to_string(),
        });
    }

    match policy.strategy {
        RoutingStrategy::StraightThrough => Ok(&pool[0]),
        RoutingStrategy::LoadBalancer | RoutingStrategy::Conditional | RoutingStrategy::Dynamic => {
            if pool.len() == 1 {
                return Ok(&pool[0]);
            }

            match policy.algorithm {
                Some(LoadBalancerAlgorithm::RoundRobin) => {
                    let idx = sequence % pool.len();
                    Ok(&pool[idx])
                }
                Some(LoadBalancerAlgorithm::LeastConn) => match conn_tracker {
                    Some(tracker) => Ok(select_least_connections(pool, sequence, tracker)),
                    None => select_weighted_round_robin(pool, sequence),
                },
                Some(LoadBalancerAlgorithm::WeightedRoundRobin) | None => {
                    select_weighted_round_robin(pool, sequence)
                }
            }
        }
    }
}

/// Selects the upstream with the lowest active in-flight load ratio
/// (`in_flight / weight`), rotating start offset by `sequence` to break ties evenly.
pub fn select_least_connections<'a>(
    upstreams: &'a [UpstreamTarget],
    sequence: usize,
    tracker: &UpstreamConnectionTracker,
) -> &'a UpstreamTarget {
    let len = upstreams.len();
    let start = sequence % len;
    let mut best_idx = start;
    let mut best_in_flight = u128::try_from(tracker.in_flight(&upstreams[start].url)).unwrap_or(0);
    let mut best_weight = u128::from(upstreams[start].weight.max(1));

    for offset in 1..len {
        let idx = (start + offset) % len;
        let cand = &upstreams[idx];
        let cand_in_flight = u128::try_from(tracker.in_flight(&cand.url)).unwrap_or(0);
        let cand_weight = u128::from(cand.weight.max(1));
        if cand_in_flight * best_weight < best_in_flight * cand_weight {
            best_idx = idx;
            best_in_flight = cand_in_flight;
            best_weight = cand_weight;
        }
    }

    &upstreams[best_idx]
}

fn fnv1a_hash64(input: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Selects a weighted traffic-split variant deterministically when `sticky_by`
/// is configured (`HEADER`, `CONSUMER`, `IP`) or by `sequence` otherwise.
pub fn select_traffic_split<'a>(
    split: &'a TrafficSplitPolicy,
    sequence: usize,
    var_ctx: Option<&VariableContext<'_>>,
) -> Option<(&'a str, &'a [UpstreamTarget])> {
    if split.splits.is_empty() {
        return None;
    }
    let total_weight: u64 = split
        .splits
        .iter()
        .map(|v| u64::from(v.weight.max(1)))
        .sum();
    if total_weight == 0 {
        let first = &split.splits[0];
        return Some((first.name.as_str(), first.upstreams.as_slice()));
    }

    let sticky_key: Option<String> = match (split.sticky_by.unwrap_or_default(), var_ctx) {
        (StickyKeyBy::Header, Some(ctx)) => split
            .sticky_header
            .as_deref()
            .filter(|h| !h.trim().is_empty())
            .and_then(|h| {
                ctx.headers.iter().find_map(|(k, v)| {
                    if k.as_str().eq_ignore_ascii_case(h) {
                        v.to_str().ok().map(ToString::to_string)
                    } else {
                        None
                    }
                })
            }),
        (StickyKeyBy::Consumer, Some(ctx)) => ctx.auth.map(|a| a.application_id.clone()),
        (StickyKeyBy::Ip, Some(ctx)) => ctx.client_ip.map(|ip| ip.to_string()),
        _ => None,
    };

    let slot = match sticky_key.as_deref().filter(|s| !s.is_empty()) {
        Some(key) => fnv1a_hash64(key) % total_weight,
        None => (sequence as u64) % total_weight,
    };

    let mut cumulative: u64 = 0;
    for variant in &split.splits {
        cumulative = cumulative.saturating_add(u64::from(variant.weight.max(1)));
        if slot < cumulative {
            return Some((variant.name.as_str(), variant.upstreams.as_slice()));
        }
    }
    let first = &split.splits[0];
    Some((first.name.as_str(), first.upstreams.as_slice()))
}

fn select_weighted_round_robin(
    upstreams: &[UpstreamTarget],
    sequence: usize,
) -> Result<&UpstreamTarget, RoutingError> {
    let total_weight: u64 = upstreams
        .iter()
        .map(|target| u64::from(target.weight))
        .sum();
    if total_weight == 0 {
        return Ok(&upstreams[sequence % upstreams.len()]);
    }

    let slot = (sequence as u64) % total_weight;
    let mut cumulative: u64 = 0;
    for target in upstreams {
        cumulative = cumulative.saturating_add(u64::from(target.weight));
        if slot < cumulative {
            return Ok(target);
        }
    }

    Ok(&upstreams[0])
}

/// Builds a configured Pingora [`HttpPeer`] with connect and read/write
/// timeouts derived from the route's Stage 5 [`RoutingPolicy`].
pub fn build_http_peer(
    route: &RouteSpec,
    sequence: usize,
) -> Result<(Box<HttpPeer>, UpstreamTarget, UpstreamEndpoint), Box<Error>> {
    build_http_peer_for_request(route, sequence, None)
}

/// Builds a configured Pingora [`HttpPeer`] evaluating `routing.conditions[]`
/// against `var_ctx` when provided.
pub fn build_http_peer_for_request(
    route: &RouteSpec,
    sequence: usize,
    var_ctx: Option<&VariableContext<'_>>,
) -> Result<(Box<HttpPeer>, UpstreamTarget, UpstreamEndpoint), Box<Error>> {
    let policy = &route.effective_policy.routing;
    let target = select_upstream_for_request(&route.route_id, policy, sequence, var_ctx)
        .map_err(|err| Error::explain(ErrorType::InternalError, err.to_string()))?
        .clone();

    build_peer_from_target(&target, policy)
}

/// Builds a configured Pingora [`HttpPeer`] with exponential retry backoff,
/// passive circuit-breaker filtering, failover, weighted Traffic Splitting,
/// true Least-Connections selection, and active Service Discovery pools.
#[allow(clippy::too_many_arguments)]
pub async fn build_http_peer_resilient_full(
    route: &RouteSpec,
    sequence: usize,
    var_ctx: Option<&VariableContext<'_>>,
    circuit_breaker: &CircuitBreakerRegistry,
    conn_tracker: Option<&UpstreamConnectionTracker>,
    discovery: Option<&ServiceDiscoveryRegistry>,
    failed_upstreams: &[String],
    retry_attempt: u32,
) -> Result<
    (
        Box<HttpPeer>,
        UpstreamTarget,
        UpstreamEndpoint,
        Option<String>,
    ),
    Box<Error>,
> {
    let policy = &route.effective_policy.routing;
    if retry_attempt > 0 {
        if let Some(retry_cfg) = &policy.retry {
            let delay = backoff_duration(retry_cfg, retry_attempt);
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
        }
    }

    let (pool, split_variant) =
        resolve_candidate_pool_full(&route.route_id, policy, sequence, var_ctx, discovery);
    if pool.is_empty() {
        return Err(Error::explain(
            ErrorType::ConnectError,
            "no healthy upstream endpoints available from service discovery",
        ));
    }

    let healthy_pool: Vec<UpstreamTarget> = match &policy.circuit_breaker {
        Some(cb_policy) => pool
            .iter()
            .filter(|u| circuit_breaker.allow_request(&u.url, cb_policy))
            .cloned()
            .collect(),
        None => pool,
    };

    if healthy_pool.is_empty() {
        return Err(Error::explain(
            ErrorType::ConnectError,
            "all upstream targets are currently open-circuit",
        ));
    }

    let preferred_pool: Vec<UpstreamTarget> = if retry_attempt > 0 && !failed_upstreams.is_empty() {
        let non_failed: Vec<UpstreamTarget> = healthy_pool
            .iter()
            .filter(|u| !failed_upstreams.iter().any(|failed| failed == &u.url))
            .cloned()
            .collect();
        if non_failed.is_empty() {
            healthy_pool
        } else {
            non_failed
        }
    } else {
        healthy_pool
    };

    let target = select_upstream_from_pool_with_conn(
        &route.route_id,
        policy,
        &preferred_pool,
        sequence,
        conn_tracker,
    )
    .map_err(|err| Error::explain(ErrorType::InternalError, err.to_string()))?
    .clone();

    let (peer, chosen, endpoint) = build_peer_from_target(&target, policy)?;
    Ok((peer, chosen, endpoint, split_variant))
}

/// Backward-compatible wrapper around [`build_http_peer_resilient_full`].
pub async fn build_http_peer_resilient(
    route: &RouteSpec,
    sequence: usize,
    var_ctx: Option<&VariableContext<'_>>,
    circuit_breaker: &CircuitBreakerRegistry,
    failed_upstreams: &[String],
    retry_attempt: u32,
) -> Result<(Box<HttpPeer>, UpstreamTarget, UpstreamEndpoint), Box<Error>> {
    let (peer, target, endpoint, _) = build_http_peer_resilient_full(
        route,
        sequence,
        var_ctx,
        circuit_breaker,
        None,
        None,
        failed_upstreams,
        retry_attempt,
    )
    .await?;
    Ok((peer, target, endpoint))
}

fn resolve_candidate_pool_full(
    route_id: &str,
    policy: &RoutingPolicy,
    sequence: usize,
    var_ctx: Option<&VariableContext<'_>>,
    discovery: Option<&ServiceDiscoveryRegistry>,
) -> (Vec<UpstreamTarget>, Option<String>) {
    if let Some(conditions) = &policy.conditions {
        for cond in conditions {
            if condition_matches(cond, sequence, var_ctx) && !cond.upstreams.is_empty() {
                return (cond.upstreams.clone(), None);
            }
        }
    }
    if let Some(split) = &policy.traffic_split {
        if let Some((variant_name, upstreams)) = select_traffic_split(split, sequence, var_ctx) {
            if !upstreams.is_empty() {
                return (upstreams.to_vec(), Some(variant_name.to_string()));
            }
        }
    }
    if policy.service_discovery.is_some() {
        if let Some(discovered) = discovery.and_then(|reg| reg.get_discovered_upstreams(route_id)) {
            return (discovered, None);
        }
    }
    (policy.upstreams.clone(), None)
}

fn resolve_candidate_pool<'a>(
    policy: &'a RoutingPolicy,
    sequence: usize,
    var_ctx: Option<&VariableContext<'_>>,
) -> &'a [UpstreamTarget] {
    if let Some(conditions) = &policy.conditions {
        for cond in conditions {
            if condition_matches(cond, sequence, var_ctx) && !cond.upstreams.is_empty() {
                return &cond.upstreams;
            }
        }
    }
    if let Some(split) = &policy.traffic_split {
        if let Some((_, upstreams)) = select_traffic_split(split, sequence, var_ctx) {
            if !upstreams.is_empty() {
                return upstreams;
            }
        }
    }
    &policy.upstreams
}

fn build_peer_from_target(
    target: &UpstreamTarget,
    policy: &RoutingPolicy,
) -> Result<(Box<HttpPeer>, UpstreamTarget, UpstreamEndpoint), Box<Error>> {
    let endpoint = parse_upstream_url(&target.url)
        .map_err(|err| Error::explain(ErrorType::ConnectError, err.to_string()))?;

    let mut peer = HttpPeer::new(endpoint.sock_addr, endpoint.tls, endpoint.sni.clone());
    let connect_timeout = Duration::from_millis(policy.connect_timeout_ms);
    let read_timeout = Duration::from_millis(policy.read_timeout_ms);
    peer.options.connection_timeout = Some(connect_timeout);
    peer.options.total_connection_timeout = Some(connect_timeout);
    peer.options.read_timeout = Some(read_timeout);
    peer.options.write_timeout = Some(read_timeout);

    Ok((Box::new(peer), target.clone(), endpoint))
}

/// Returns `true` if `req` carries an HTTP `Upgrade: websocket` header.
pub fn is_websocket_upgrade(req: &RequestHeader) -> bool {
    req.headers
        .get("upgrade")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("websocket"))
}

/// Ensures WebSocket upgrade handshake headers (`Upgrade`, `Connection`, and
/// `Sec-WebSocket-*`) from `orig_req` are preserved on `upstream_request`.
pub fn prepare_websocket_upstream_headers(
    upstream_request: &mut RequestHeader,
    orig_req: &RequestHeader,
) -> Result<(), Box<Error>> {
    if !is_websocket_upgrade(orig_req) {
        return Ok(());
    }
    for name in [
        "upgrade",
        "connection",
        "sec-websocket-key",
        "sec-websocket-version",
        "sec-websocket-protocol",
        "sec-websocket-extensions",
    ] {
        if let Some(val) = orig_req.headers.get(name) {
            if let Ok(s) = val.to_str() {
                upstream_request.insert_header(name.to_string(), s)?;
            }
        }
    }
    Ok(())
}

/// Computes the upstream path-and-query after applying optional `strip_prefix`
/// and prepending any upstream `base_path`.
pub fn rewrite_upstream_path(
    orig_path: &str,
    orig_query: Option<&str>,
    strip_prefix: Option<&str>,
    upstream_base_path: &str,
) -> String {
    rewrite_upstream_path_full(
        orig_path,
        orig_query,
        strip_prefix,
        None,
        upstream_base_path,
    )
    .unwrap_or_else(|_| orig_path.to_string())
}

/// Computes the upstream path-and-query after applying optional `strip_prefix`,
/// optional regex `path_rewrite`, and prepending any upstream `base_path`.
pub fn rewrite_upstream_path_full(
    orig_path: &str,
    orig_query: Option<&str>,
    strip_prefix: Option<&str>,
    path_rewrite: Option<&PathRewriteConfig>,
    upstream_base_path: &str,
) -> Result<String, RoutingError> {
    let stripped = match strip_prefix {
        Some(prefix) if !prefix.is_empty() && prefix != "/" => {
            let normalized_prefix = prefix.trim_end_matches('/');
            if orig_path == normalized_prefix {
                "/"
            } else if let Some(rest) = orig_path.strip_prefix(normalized_prefix) {
                if rest.starts_with('/') {
                    rest
                } else {
                    orig_path
                }
            } else {
                orig_path
            }
        }
        _ => orig_path,
    };

    let rewritten_path = if let Some(pr) = path_rewrite {
        let re = Regex::new(&pr.pattern).map_err(|err| RoutingError::InvalidPathRewriteRegex {
            pattern: pr.pattern.clone(),
            reason: err.to_string(),
        })?;
        let replaced = re.replace(stripped, pr.replacement.as_str()).into_owned();
        if replaced.is_empty() {
            "/".to_string()
        } else if replaced.starts_with('/') {
            replaced
        } else {
            format!("/{replaced}")
        }
    } else {
        stripped.to_string()
    };

    let combined_path = if upstream_base_path.is_empty() {
        rewritten_path
    } else if rewritten_path == "/" {
        upstream_base_path.to_string()
    } else {
        format!("{upstream_base_path}{rewritten_path}")
    };

    Ok(match orig_query {
        Some(query) if !query.is_empty() => format!("{combined_path}?{query}"),
        _ => combined_path,
    })
}

/// Injects `routing.outbound_auth` credentials (compiled from `${alias.*}`)
/// onto the outgoing `upstream_request` headers.
pub fn apply_outbound_auth(
    upstream_request: &mut RequestHeader,
    outbound_auth: &OutboundAuthConfig,
) -> Result<(), Box<Error>> {
    let header_name = outbound_auth.effective_header_name();
    let header_value = match outbound_auth.auth_type.unwrap_or_default() {
        OutboundAuthType::Bearer => {
            let raw = outbound_auth.value.as_deref().unwrap_or("");
            if raw.len() >= 7 && raw[..7].eq_ignore_ascii_case("bearer ") {
                raw.to_string()
            } else {
                format!("Bearer {raw}")
            }
        }
        OutboundAuthType::ApiKey | OutboundAuthType::Header => {
            outbound_auth.value.as_deref().unwrap_or("").to_string()
        }
        OutboundAuthType::Basic => {
            if outbound_auth.username.is_some() || outbound_auth.password.is_some() {
                let creds = format!(
                    "{}:{}",
                    outbound_auth.username.as_deref().unwrap_or(""),
                    outbound_auth.password.as_deref().unwrap_or("")
                );
                let encoded = base64::engine::general_purpose::STANDARD.encode(creds.as_bytes());
                format!("Basic {encoded}")
            } else {
                let raw = outbound_auth.value.as_deref().unwrap_or("");
                if raw.len() >= 6 && raw[..6].eq_ignore_ascii_case("basic ") {
                    raw.to_string()
                } else {
                    let encoded = base64::engine::general_purpose::STANDARD.encode(raw.as_bytes());
                    format!("Basic {encoded}")
                }
            }
        }
    };

    upstream_request.insert_header(header_name.to_string(), header_value)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        ApiProtocol, CircuitBreakerPolicy, ConfigSnapshot, EffectivePolicy, ErrorFormat,
        ErrorHandlingPolicy, GlobalThreatProtection, HttpMethod, MockConfig, RetryPolicy,
        TransportPolicy,
    };
    use crate::pipeline::GatewayProxy;
    use pingora::protocols::http::ServerSession;
    use pingora::protocols::l4::stream::Stream as L4Stream;
    use pingora::proxy::http_proxy;
    use pingora::server::configuration::ServerConf;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::watch;

    fn make_route(
        route_id: &str,
        method: HttpMethod,
        path_pattern: &str,
        routing: RoutingPolicy,
    ) -> RouteSpec {
        RouteSpec {
            route_id: route_id.to_string(),
            api_id: "api_test_v1".to_string(),
            protocol: None,
            method,
            path_pattern: path_pattern.to_string(),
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
                routing,
                traffic_monitoring: None,
                response_processing: None,
                error_handling: ErrorHandlingPolicy {
                    format: ErrorFormat::Rfc7807,
                    hide_upstream_details: true,
                    custom_responses: None,
                },
            },
        }
    }

    fn make_snapshot(routes: Vec<RouteSpec>) -> ConfigSnapshot {
        ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "b".repeat(64)),
            generated_at: "2026-12-04T00:00:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes,
            applications: HashMap::new(),
        }
    }

    async fn spawn_mock_http_server(
        tag: &'static str,
        delay: Duration,
    ) -> (SocketAddr, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock server");
        let addr = listener.local_addr().expect("mock local_addr");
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
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    hits_req.fetch_add(1, Ordering::SeqCst);
                    if !delay.is_zero() {
                        tokio::time::sleep(delay).await;
                    }

                    let req_text = String::from_utf8_lossy(&buf[..n]);
                    let request_line = req_text.lines().next().unwrap_or("GET / HTTP/1.1");
                    let target = request_line.split_whitespace().nth(1).unwrap_or("/");
                    let body = format!(r#"{{"upstream":"{tag}","target":"{target}"}}"#);
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        (addr, hits)
    }

    async fn spawn_gateway_proxy(snapshot: ConfigSnapshot) -> (SocketAddr, watch::Sender<bool>) {
        let state = GatewayRuntimeState::from_snapshot(snapshot).expect("valid test snapshot");
        let shared = new_shared_state(state);
        let conf = Arc::new(ServerConf::default());
        let proxy = Arc::new(http_proxy(&conf, GatewayProxy::new(shared)));
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind proxy listener");
        let addr = listener.local_addr().expect("proxy local_addr");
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

    async fn send_http_request(
        addr: SocketAddr,
        method: &str,
        path: &str,
    ) -> (u16, String, String) {
        let mut stream = tokio::net::TcpStream::connect(addr)
            .await
            .expect("connect to proxy");
        let raw_req =
            format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        stream
            .write_all(raw_req.as_bytes())
            .await
            .expect("write request");

        let mut raw_resp = Vec::new();
        stream
            .read_to_end(&mut raw_resp)
            .await
            .expect("read response");
        let resp_str = String::from_utf8_lossy(&raw_resp).into_owned();
        let (head, body) = resp_str
            .split_once("\r\n\r\n")
            .expect("HTTP response should contain header/body separator");
        let status_code = head
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse::<u16>().ok())
            .expect("HTTP status code");
        (status_code, head.to_string(), body.to_string())
    }

    #[test]
    fn straight_through_and_weighted_round_robin_selection() {
        let upstreams = vec![
            UpstreamTarget {
                url: "http://127.0.0.1:9001".to_string(),
                weight: 3,
            },
            UpstreamTarget {
                url: "http://127.0.0.1:9002".to_string(),
                weight: 1,
            },
        ];

        let st_policy = RoutingPolicy {
            strategy: RoutingStrategy::StraightThrough,
            algorithm: None,
            connect_timeout_ms: 500,
            read_timeout_ms: 1500,
            strip_prefix: None,
            path_rewrite: None,
            conditions: None,
            outbound_auth: None,
            retry: None,
            circuit_breaker: None,
            traffic_split: None,
            service_discovery: None,
            upstreams: upstreams.clone(),
        };
        for seq in 0..8 {
            let selected = select_upstream("rt_st", &st_policy, seq).expect("straight-through");
            assert_eq!(selected.url, "http://127.0.0.1:9001");
        }

        let wrr_policy = RoutingPolicy {
            strategy: RoutingStrategy::LoadBalancer,
            algorithm: Some(LoadBalancerAlgorithm::WeightedRoundRobin),
            connect_timeout_ms: 500,
            read_timeout_ms: 1500,
            strip_prefix: None,
            path_rewrite: None,
            conditions: None,
            outbound_auth: None,
            retry: None,
            circuit_breaker: None,
            traffic_split: None,
            service_discovery: None,
            upstreams,
        };
        let mut counts: HashMap<String, usize> = HashMap::new();
        for seq in 0..8 {
            let selected = select_upstream("rt_wrr", &wrr_policy, seq).expect("wrr");
            *counts.entry(selected.url.clone()).or_insert(0) += 1;
        }
        assert_eq!(counts.get("http://127.0.0.1:9001").copied(), Some(6));
        assert_eq!(counts.get("http://127.0.0.1:9002").copied(), Some(2));
    }

    #[test]
    fn builds_http_peer_with_timeouts_and_rejects_invalid_urls() {
        let route = make_route(
            "rt_peer",
            HttpMethod::Get,
            "/v1/items/{id}",
            RoutingPolicy {
                strategy: RoutingStrategy::StraightThrough,
                algorithm: None,
                connect_timeout_ms: 750,
                read_timeout_ms: 3250,
                strip_prefix: Some("/v1".to_string()),
                path_rewrite: None,
                conditions: None,
                outbound_auth: None,
                retry: None,
                circuit_breaker: None,
                traffic_split: None,
                service_discovery: None,
                upstreams: vec![UpstreamTarget {
                    url: "http://127.0.0.1:9000/base".to_string(),
                    weight: 1,
                }],
            },
        );

        let (peer, _target, endpoint) = build_http_peer(&route, 0).expect("peer builds");
        assert!(!peer.is_tls());
        assert_eq!(
            peer.options.connection_timeout,
            Some(Duration::from_millis(750))
        );
        assert_eq!(peer.options.read_timeout, Some(Duration::from_millis(3250)));
        assert_eq!(endpoint.base_path, "/base");
        assert_eq!(endpoint.host_header, "127.0.0.1:9000");

        assert!(parse_upstream_url("ftp://127.0.0.1:9000").is_err());
        assert!(parse_upstream_url("http://").is_err());
    }

    #[test]
    fn rewrites_path_with_strip_prefix_and_base_path() {
        assert_eq!(
            rewrite_upstream_path("/v1/echo/42", Some("status=200"), Some("/v1"), ""),
            "/echo/42?status=200"
        );
        assert_eq!(rewrite_upstream_path("/v1", None, Some("/v1"), ""), "/");
        assert_eq!(
            rewrite_upstream_path("/v10/echo", None, Some("/v1"), ""),
            "/v10/echo"
        );
        assert_eq!(
            rewrite_upstream_path("/v1/orders", Some("a=1"), Some("/v1"), "/internal"),
            "/internal/orders?a=1"
        );
    }

    #[tokio::test]
    async fn proxies_straight_through_and_returns_404_on_unmatched_route() {
        let (upstream_addr, hits) = spawn_mock_http_server("primary", Duration::ZERO).await;
        let snapshot = make_snapshot(vec![make_route(
            "rt_echo",
            HttpMethod::Get,
            "/v1/echo/{item_id}",
            RoutingPolicy {
                strategy: RoutingStrategy::StraightThrough,
                algorithm: None,
                connect_timeout_ms: 1000,
                read_timeout_ms: 2000,
                strip_prefix: Some("/v1".to_string()),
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
        )]);

        let (proxy_addr, shutdown_tx) = spawn_gateway_proxy(snapshot).await;

        let (status, head, body) = send_http_request(proxy_addr, "GET", "/v1/echo/42?ok=1").await;
        assert_eq!(status, 200);
        assert!(head.to_ascii_lowercase().contains("x-request-id:"));
        assert!(body.contains(r#""upstream":"primary""#));
        assert!(body.contains(r#""target":"/echo/42?ok=1""#));
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // Unmatched path -> 404 RFC 7807
        let (status_404, head_404, body_404) =
            send_http_request(proxy_addr, "GET", "/v1/missing").await;
        assert_eq!(status_404, 404);
        assert!(head_404
            .to_ascii_lowercase()
            .contains("content-type: application/problem+json"));
        assert!(head_404.to_ascii_lowercase().contains("x-request-id:"));
        assert!(body_404.contains(r#""status":404"#));

        // Unmatched HTTP method on existing path -> 404
        let (status_wrong_method, _, _) =
            send_http_request(proxy_addr, "POST", "/v1/echo/42").await;
        assert_eq!(status_wrong_method, 404);

        let _ = shutdown_tx.send(true);
    }

    #[tokio::test]
    async fn proxies_weighted_round_robin_and_enforces_read_timeout() {
        let (u1_addr, u1_hits) = spawn_mock_http_server("u1", Duration::ZERO).await;
        let (u2_addr, u2_hits) = spawn_mock_http_server("u2", Duration::ZERO).await;
        let (slow_addr, _slow_hits) =
            spawn_mock_http_server("slow", Duration::from_millis(400)).await;

        let snapshot = make_snapshot(vec![
            make_route(
                "rt_lb",
                HttpMethod::Get,
                "/v1/lb",
                RoutingPolicy {
                    strategy: RoutingStrategy::LoadBalancer,
                    algorithm: Some(LoadBalancerAlgorithm::WeightedRoundRobin),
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
                    upstreams: vec![
                        UpstreamTarget {
                            url: format!("http://{u1_addr}"),
                            weight: 3,
                        },
                        UpstreamTarget {
                            url: format!("http://{u2_addr}"),
                            weight: 1,
                        },
                    ],
                },
            ),
            make_route(
                "rt_slow",
                HttpMethod::Get,
                "/v1/slow",
                RoutingPolicy {
                    strategy: RoutingStrategy::StraightThrough,
                    algorithm: None,
                    connect_timeout_ms: 1000,
                    read_timeout_ms: 120,
                    strip_prefix: None,
                    path_rewrite: None,
                    conditions: None,
                    outbound_auth: None,
                    retry: None,
                    circuit_breaker: None,
                    traffic_split: None,
                    service_discovery: None,
                    upstreams: vec![UpstreamTarget {
                        url: format!("http://{slow_addr}"),
                        weight: 1,
                    }],
                },
            ),
        ]);

        let (proxy_addr, shutdown_tx) = spawn_gateway_proxy(snapshot).await;

        for _ in 0..8 {
            let (status, _, _) = send_http_request(proxy_addr, "GET", "/v1/lb").await;
            assert_eq!(status, 200);
        }
        assert_eq!(u1_hits.load(Ordering::SeqCst), 6);
        assert_eq!(u2_hits.load(Ordering::SeqCst), 2);

        // Read timeout (120ms < 400ms delay) -> 504 Gateway Timeout
        let (status_timeout, head_timeout, body_timeout) =
            send_http_request(proxy_addr, "GET", "/v1/slow").await;
        assert_eq!(status_timeout, 504);
        assert!(head_timeout
            .to_ascii_lowercase()
            .contains("content-type: application/problem+json"));
        assert!(body_timeout.contains(r#""status":504"#));

        let _ = shutdown_tx.send(true);
    }

    async fn spawn_echo_headers_upstream(tag: &'static str) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind echo upstream");
        let addr = listener.local_addr().expect("echo addr");

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0_u8; 8192];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let raw = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let body = serde_json::to_string(&serde_json::json!({
                        "upstream": tag,
                        "raw_request": raw
                    }))
                    .expect("json");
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

    #[test]
    fn conditional_and_canary_routing_selects_expected_upstreams() {
        use crate::config::AuthMethod;
        use crate::pipeline::auth::AuthIdentity;
        use http::header::{HeaderName, HeaderValue};
        use http::HeaderMap;
        use serde_json::json;

        let policy = RoutingPolicy {
            strategy: RoutingStrategy::Conditional,
            algorithm: Some(LoadBalancerAlgorithm::RoundRobin),
            connect_timeout_ms: 1000,
            read_timeout_ms: 2000,
            strip_prefix: None,
            path_rewrite: None,
            conditions: Some(vec![
                RoutingCondition {
                    r#match: Some(RoutingConditionMatch {
                        source: ConditionSource::Header,
                        key: "X-Tenant-Tier".to_string(),
                        operator: Some(ConditionOperator::Equals),
                        value: Some("vip".to_string()),
                    }),
                    canary_percent: None,
                    upstreams: vec![UpstreamTarget {
                        url: "http://vip:8080".to_string(),
                        weight: 1,
                    }],
                },
                RoutingCondition {
                    r#match: Some(RoutingConditionMatch {
                        source: ConditionSource::JwtClaim,
                        key: "${auth.jwt.claims.org.tier}".to_string(),
                        operator: Some(ConditionOperator::Equals),
                        value: Some("enterprise".to_string()),
                    }),
                    canary_percent: None,
                    upstreams: vec![UpstreamTarget {
                        url: "http://enterprise:8080".to_string(),
                        weight: 1,
                    }],
                },
                RoutingCondition {
                    r#match: Some(RoutingConditionMatch {
                        source: ConditionSource::Query,
                        key: "beta".to_string(),
                        operator: Some(ConditionOperator::Prefix),
                        value: Some("v2".to_string()),
                    }),
                    canary_percent: None,
                    upstreams: vec![UpstreamTarget {
                        url: "http://beta:8080".to_string(),
                        weight: 1,
                    }],
                },
                RoutingCondition {
                    r#match: None,
                    canary_percent: Some(10),
                    upstreams: vec![UpstreamTarget {
                        url: "http://canary:8080".to_string(),
                        weight: 1,
                    }],
                },
            ]),
            outbound_auth: None,
            retry: None,
            circuit_breaker: None,
            traffic_split: None,
            service_discovery: None,
            upstreams: vec![UpstreamTarget {
                url: "http://default:8080".to_string(),
                weight: 1,
            }],
        };

        let path_params = HashMap::new();

        // 1. Header match -> vip
        let mut vip_headers = HeaderMap::new();
        vip_headers.insert(
            HeaderName::from_static("x-tenant-tier"),
            HeaderValue::from_static("vip"),
        );
        let vip_ctx = VariableContext::new("r1", None, &vip_headers, None, &path_params, None);
        assert_eq!(
            select_upstream_for_request("rt", &policy, 50, Some(&vip_ctx))
                .expect("vip")
                .url,
            "http://vip:8080"
        );

        // 2. JWT claim match -> enterprise
        let empty_headers = HeaderMap::new();
        let mut claims = HashMap::new();
        claims.insert("org".to_string(), json!({ "tier": "enterprise" }));
        let auth = AuthIdentity {
            application_id: "app_1".to_string(),
            consumer_name: "Enterprise App".to_string(),
            method: AuthMethod::Jwt,
            jwt_claims: claims,
        };
        let jwt_ctx =
            VariableContext::new("r2", None, &empty_headers, None, &path_params, Some(&auth));
        assert_eq!(
            select_upstream_for_request("rt", &policy, 50, Some(&jwt_ctx))
                .expect("enterprise")
                .url,
            "http://enterprise:8080"
        );

        // 3. Query param match -> beta
        let query_ctx = VariableContext::new(
            "r3",
            None,
            &empty_headers,
            Some("beta=v2-preview"),
            &path_params,
            None,
        );
        assert_eq!(
            select_upstream_for_request("rt", &policy, 50, Some(&query_ctx))
                .expect("beta")
                .url,
            "http://beta:8080"
        );

        // 4. Canary 10% split across 100 requests -> exactly 10 canary, 90 default
        let plain_ctx = VariableContext::new("r4", None, &empty_headers, None, &path_params, None);
        let mut canary_hits = 0usize;
        let mut default_hits = 0usize;
        for seq in 0..100 {
            let target = select_upstream_for_request("rt", &policy, seq, Some(&plain_ctx))
                .expect("canary/default");
            if target.url == "http://canary:8080" {
                canary_hits += 1;
            } else if target.url == "http://default:8080" {
                default_hits += 1;
            }
        }
        assert_eq!(canary_hits, 10);
        assert_eq!(default_hits, 90);
    }

    #[test]
    fn regex_path_rewrite_and_outbound_auth_redaction() {
        let rewrite = PathRewriteConfig {
            pattern: r"^/v1/orders/([0-9]+)$".to_string(),
            replacement: "/internal/v2/orders/$1".to_string(),
        };
        assert_eq!(
            rewrite_upstream_path_full(
                "/v1/orders/987",
                Some("expand=lines"),
                None,
                Some(&rewrite),
                "/svc"
            )
            .expect("rewrite"),
            "/svc/internal/v2/orders/987?expand=lines"
        );

        let bad_rewrite = PathRewriteConfig {
            pattern: "[unclosed".to_string(),
            replacement: "/x".to_string(),
        };
        assert!(matches!(
            rewrite_upstream_path_full("/a", None, None, Some(&bad_rewrite), ""),
            Err(RoutingError::InvalidPathRewriteRegex { .. })
        ));

        // Outbound auth Bearer, Basic, and custom Debug redaction
        let bearer = OutboundAuthConfig {
            auth_type: Some(OutboundAuthType::Bearer),
            header_name: None,
            value: Some("tok-secret-999".to_string()),
            username: None,
            password: None,
        };
        assert!(!format!("{bearer:?}").contains("tok-secret-999"));
        assert!(format!("{bearer:?}").contains("[REDACTED]"));

        let mut req = RequestHeader::build("GET", b"/v1/test", None).expect("req");
        apply_outbound_auth(&mut req, &bearer).expect("bearer auth");
        assert_eq!(
            req.headers
                .get("authorization")
                .and_then(|v| v.to_str().ok()),
            Some("Bearer tok-secret-999")
        );

        let basic = OutboundAuthConfig {
            auth_type: Some(OutboundAuthType::Basic),
            header_name: None,
            value: None,
            username: Some("gw".to_string()),
            password: Some("s3cr3t".to_string()),
        };
        assert!(!format!("{basic:?}").contains("s3cr3t"));
        let mut req_basic = RequestHeader::build("GET", b"/v1/test", None).expect("req");
        apply_outbound_auth(&mut req_basic, &basic).expect("basic auth");
        assert_eq!(
            req_basic
                .headers
                .get("authorization")
                .and_then(|v| v.to_str().ok()),
            Some("Basic Z3c6czNjcjN0")
        );
    }

    #[tokio::test]
    async fn proxies_conditional_routing_regex_rewrite_and_outbound_auth_without_log_leakage() {
        use crate::telemetry::{build_access_log, emit_access_log};

        let primary_addr = spawn_echo_headers_upstream("primary").await;
        let vip_addr = spawn_echo_headers_upstream("vip").await;
        let canary_addr = spawn_echo_headers_upstream("canary").await;

        let outbound_secret = "sk_upstream_alias_secret_987654";
        let outbound_auth = OutboundAuthConfig {
            auth_type: Some(OutboundAuthType::ApiKey),
            header_name: Some("X-Upstream-Secret".to_string()),
            value: Some(outbound_secret.to_string()),
            username: None,
            password: None,
        };

        let snapshot = make_snapshot(vec![make_route(
            "rt_cond",
            HttpMethod::Get,
            "/v1/items/{id}",
            RoutingPolicy {
                strategy: RoutingStrategy::Conditional,
                algorithm: None,
                connect_timeout_ms: 1000,
                read_timeout_ms: 2000,
                strip_prefix: None,
                path_rewrite: Some(PathRewriteConfig {
                    pattern: r"^/v1/items/([0-9]+)$".to_string(),
                    replacement: "/api/v2/catalog/$1".to_string(),
                }),
                conditions: Some(vec![
                    RoutingCondition {
                        r#match: Some(RoutingConditionMatch {
                            source: ConditionSource::Header,
                            key: "X-Tier".to_string(),
                            operator: Some(ConditionOperator::Equals),
                            value: Some("vip".to_string()),
                        }),
                        canary_percent: None,
                        upstreams: vec![UpstreamTarget {
                            url: format!("http://{vip_addr}"),
                            weight: 1,
                        }],
                    },
                    RoutingCondition {
                        r#match: Some(RoutingConditionMatch {
                            source: ConditionSource::Query,
                            key: "canary".to_string(),
                            operator: Some(ConditionOperator::Equals),
                            value: Some("1".to_string()),
                        }),
                        canary_percent: None,
                        upstreams: vec![UpstreamTarget {
                            url: format!("http://{canary_addr}"),
                            weight: 1,
                        }],
                    },
                ]),
                outbound_auth: Some(outbound_auth.clone()),
                retry: None,
                circuit_breaker: None,
                traffic_split: None,
                service_discovery: None,
                upstreams: vec![UpstreamTarget {
                    url: format!("http://{primary_addr}"),
                    weight: 1,
                }],
            },
        )]);

        let (proxy_addr, shutdown_tx) = spawn_gateway_proxy(snapshot).await;

        // 1. Default request -> primary, regex path rewrite, outbound secret header injected
        let (status_p, _, body_p) =
            send_http_request(proxy_addr, "GET", "/v1/items/42?foo=bar").await;
        assert_eq!(status_p, 200);
        assert!(body_p.contains(r#""upstream":"primary""#), "body: {body_p}");
        assert!(
            body_p.contains("GET /api/v2/catalog/42?foo=bar HTTP/1.1"),
            "expected regex rewritten path in {body_p}"
        );
        assert!(
            body_p
                .to_ascii_lowercase()
                .contains("x-upstream-secret: sk_upstream_alias_secret_987654"),
            "expected injected outbound auth header in {body_p}"
        );

        // 2. Header X-Tier: vip -> vip upstream
        let mut vip_stream = tokio::net::TcpStream::connect(proxy_addr)
            .await
            .expect("connect");
        vip_stream
            .write_all(
                b"GET /v1/items/77 HTTP/1.1\r\nHost: localhost\r\nX-Tier: vip\r\nConnection: close\r\n\r\n",
            )
            .await
            .expect("write");
        let mut vip_resp = Vec::new();
        vip_stream.read_to_end(&mut vip_resp).await.expect("read");
        let vip_text = String::from_utf8_lossy(&vip_resp);
        assert!(vip_text.contains(r#""upstream":"vip""#), "vip: {vip_text}");

        // 3. Query ?canary=1 -> canary upstream
        let (status_c, _, body_c) =
            send_http_request(proxy_addr, "GET", "/v1/items/88?canary=1").await;
        assert_eq!(status_c, 200);
        assert!(
            body_c.contains(r#""upstream":"canary""#),
            "canary: {body_c}"
        );

        // 4. Verify access log masks outbound_auth header name and never leaks secret
        let mut logged_headers = http::HeaderMap::new();
        logged_headers.insert(
            http::header::HeaderName::from_static("x-upstream-secret"),
            http::HeaderValue::from_static(outbound_secret),
        );
        let mask_fields = vec![outbound_auth.effective_header_name().to_string()];
        let record = build_access_log(
            "req-outbound-test",
            Some("rt_cond"),
            Some("api_test_v1"),
            Some("anonymous"),
            "GET",
            "/v1/items/42",
            200,
            5,
            &logged_headers,
            b"",
            &mask_fields,
        );
        let json_log = emit_access_log(&record);
        assert!(!json_log.contains(outbound_secret));
        assert!(json_log.contains("***MASKED***"));

        let _ = shutdown_tx.send(true);
    }

    #[tokio::test]
    async fn retries_idempotent_requests_and_circuit_breaker_recovers_via_half_open() {
        use std::sync::atomic::AtomicBool;

        let upstream_a_unhealthy = Arc::new(AtomicBool::new(true));
        let upstream_a_hits = Arc::new(AtomicUsize::new(0));
        let listener_a = TcpListener::bind("127.0.0.1:0").await.expect("bind A");
        let addr_a = listener_a.local_addr().expect("addr A");
        let flag_a = Arc::clone(&upstream_a_unhealthy);
        let hits_a = Arc::clone(&upstream_a_hits);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener_a.accept().await else {
                    break;
                };
                let flag = Arc::clone(&flag_a);
                let hits = Arc::clone(&hits_a);
                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    hits.fetch_add(1, Ordering::SeqCst);
                    let resp = if flag.load(Ordering::SeqCst) {
                        "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 11\r\nConnection: close\r\n\r\nunavailable"
                    } else {
                        "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\nrecovered!"
                    };
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        let (addr_b, hits_b) = spawn_mock_http_server("healthy-b", Duration::ZERO).await;

        let snapshot = make_snapshot(vec![
            make_route(
                "rt_retry_get",
                HttpMethod::Get,
                "/v1/retry-target",
                RoutingPolicy {
                    strategy: RoutingStrategy::LoadBalancer,
                    algorithm: Some(LoadBalancerAlgorithm::RoundRobin),
                    connect_timeout_ms: 500,
                    read_timeout_ms: 1000,
                    strip_prefix: None,
                    path_rewrite: None,
                    conditions: None,
                    outbound_auth: None,
                    retry: Some(RetryPolicy {
                        max_retries: Some(2),
                        backoff_ms: Some(15),
                        max_backoff_ms: Some(100),
                        retry_on_statuses: Some(vec![502, 503, 504]),
                        retry_non_idempotent_with_header: None,
                    }),
                    circuit_breaker: None,
                    traffic_split: None,
                    service_discovery: None,
                    upstreams: vec![
                        UpstreamTarget {
                            url: format!("http://{addr_a}"),
                            weight: 1,
                        },
                        UpstreamTarget {
                            url: format!("http://{addr_b}"),
                            weight: 1,
                        },
                    ],
                },
            ),
            make_route(
                "rt_retry_post",
                HttpMethod::Post,
                "/v1/retry-target",
                RoutingPolicy {
                    strategy: RoutingStrategy::LoadBalancer,
                    algorithm: Some(LoadBalancerAlgorithm::RoundRobin),
                    connect_timeout_ms: 500,
                    read_timeout_ms: 1000,
                    strip_prefix: None,
                    path_rewrite: None,
                    conditions: None,
                    outbound_auth: None,
                    retry: Some(RetryPolicy {
                        max_retries: Some(2),
                        backoff_ms: Some(15),
                        max_backoff_ms: Some(100),
                        retry_on_statuses: Some(vec![502, 503, 504]),
                        retry_non_idempotent_with_header: None,
                    }),
                    circuit_breaker: None,
                    traffic_split: None,
                    service_discovery: None,
                    upstreams: vec![
                        UpstreamTarget {
                            url: format!("http://{addr_a}"),
                            weight: 1,
                        },
                        UpstreamTarget {
                            url: format!("http://{addr_b}"),
                            weight: 1,
                        },
                    ],
                },
            ),
            make_route(
                "rt_cb",
                HttpMethod::Get,
                "/v1/cb",
                RoutingPolicy {
                    strategy: RoutingStrategy::StraightThrough,
                    algorithm: None,
                    connect_timeout_ms: 500,
                    read_timeout_ms: 1000,
                    strip_prefix: None,
                    path_rewrite: None,
                    conditions: None,
                    outbound_auth: None,
                    retry: None,
                    circuit_breaker: Some(CircuitBreakerPolicy {
                        failure_threshold: 2,
                        open_duration_ms: 150,
                        half_open_max_requests: Some(1),
                    }),
                    traffic_split: None,
                    service_discovery: None,
                    upstreams: vec![UpstreamTarget {
                        url: format!("http://{addr_a}"),
                        weight: 1,
                    }],
                },
            ),
        ]);

        let (proxy_addr, shutdown_tx) = spawn_gateway_proxy(snapshot).await;

        // 1. GET hits unhealthy A first, retries with backoff, fails over to B -> 200 OK
        let (st1, _, body1) = send_http_request(proxy_addr, "GET", "/v1/retry-target").await;
        assert_eq!(st1, 200);
        assert!(
            body1.contains(r#""upstream":"healthy-b""#),
            "body1: {body1}"
        );
        assert_eq!(upstream_a_hits.load(Ordering::SeqCst), 1);
        assert_eq!(hits_b.load(Ordering::SeqCst), 1);

        // 2. POST without X-Idempotency-Key does NOT retry when hitting unhealthy A -> 502
        let (st_post_no_key, _, _) =
            send_http_request(proxy_addr, "POST", "/v1/retry-target").await;
        assert_eq!(st_post_no_key, 502);
        assert_eq!(upstream_a_hits.load(Ordering::SeqCst), 2);
        assert_eq!(hits_b.load(Ordering::SeqCst), 1);

        // 3. POST WITH X-Idempotency-Key retries even after hitting A -> fails over to B -> 200 OK
        let (st_post_b, _, _) = send_http_request(proxy_addr, "POST", "/v1/retry-target").await;
        assert_eq!(st_post_b, 200);
        let mut idem_stream = tokio::net::TcpStream::connect(proxy_addr)
            .await
            .expect("connect");
        idem_stream
            .write_all(
                b"POST /v1/retry-target HTTP/1.1\r\nHost: localhost\r\nX-Idempotency-Key: k1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .await
            .expect("write");
        let mut idem_resp = Vec::new();
        idem_stream.read_to_end(&mut idem_resp).await.expect("read");
        let idem_text = String::from_utf8_lossy(&idem_resp);
        assert!(
            idem_text.starts_with("HTTP/1.1 200 OK"),
            "idem: {idem_text}"
        );
        assert!(idem_text.contains(r#""upstream":"healthy-b""#));

        // 4. Circuit Breaker on /v1/cb: 2 consecutive failures trip circuit OPEN
        let hits_before_cb = upstream_a_hits.load(Ordering::SeqCst);
        let (cb1, _, _) = send_http_request(proxy_addr, "GET", "/v1/cb").await;
        let (cb2, _, _) = send_http_request(proxy_addr, "GET", "/v1/cb").await;
        assert_eq!(cb1, 502);
        assert_eq!(cb2, 502);
        assert_eq!(upstream_a_hits.load(Ordering::SeqCst), hits_before_cb + 2);

        // Request 3 while circuit is OPEN -> fast-rejected with 502 WITHOUT hitting upstream A
        let (cb3, _, _) = send_http_request(proxy_addr, "GET", "/v1/cb").await;
        assert_eq!(cb3, 502);
        assert_eq!(upstream_a_hits.load(Ordering::SeqCst), hits_before_cb + 2);

        // Wait open_duration_ms (150ms), heal upstream A, verify half-open probe recovers to 200 OK
        tokio::time::sleep(Duration::from_millis(180)).await;
        upstream_a_unhealthy.store(false, Ordering::SeqCst);
        let (cb4, _, body4) = send_http_request(proxy_addr, "GET", "/v1/cb").await;
        assert_eq!(cb4, 200);
        assert_eq!(body4, "recovered!");
        assert_eq!(upstream_a_hits.load(Ordering::SeqCst), hits_before_cb + 3);

        // Subsequent request succeeds normally (circuit is CLOSED)
        let (cb5, _, body5) = send_http_request(proxy_addr, "GET", "/v1/cb").await;
        assert_eq!(cb5, 200);
        assert_eq!(body5, "recovered!");

        let _ = shutdown_tx.send(true);
    }

    #[tokio::test]
    async fn websocket_route_passes_through_upgrade_handshake_and_duplex_stream() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind ws");
        let ws_addr = listener.local_addr().expect("ws addr");

        tokio::spawn(async move {
            let Ok((mut socket, _)) = listener.accept().await else {
                return;
            };
            let mut buf = [0_u8; 4096];
            let n = socket.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            assert!(
                req.to_ascii_lowercase().contains("upgrade: websocket"),
                "upstream missing Upgrade: websocket in {req}"
            );
            assert!(
                req.to_ascii_lowercase().contains("sec-websocket-key:"),
                "upstream missing Sec-WebSocket-Key in {req}"
            );

            let resp = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n";
            let _ = socket.write_all(resp.as_bytes()).await;
            let _ = socket.flush().await;

            let mut ws_buf = [0_u8; 1024];
            if let Ok(m) = socket.read(&mut ws_buf).await {
                if m > 0 {
                    let mut reply = b"echo:".to_vec();
                    reply.extend_from_slice(&ws_buf[..m]);
                    let _ = socket.write_all(&reply).await;
                    let _ = socket.flush().await;
                }
            }
            let _ = socket.shutdown().await;
        });

        let mut ws_route = make_route(
            "rt_ws",
            HttpMethod::Get,
            "/ws/chat",
            RoutingPolicy {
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
                    url: format!("http://{ws_addr}"),
                    weight: 1,
                }],
            },
        );
        ws_route.protocol = Some(ApiProtocol::WebSocket);

        let snapshot = make_snapshot(vec![ws_route]);
        let (proxy_addr, shutdown_tx) = spawn_gateway_proxy(snapshot).await;

        let mut client = tokio::net::TcpStream::connect(proxy_addr)
            .await
            .expect("connect ws proxy");
        let handshake = "GET /ws/chat HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n";
        client
            .write_all(handshake.as_bytes())
            .await
            .expect("write ws handshake");

        let mut head_buf = Vec::new();
        let mut tmp = [0_u8; 512];
        loop {
            let n = client.read(&mut tmp).await.expect("read 101");
            assert!(n > 0, "unexpected EOF before 101");
            head_buf.extend_from_slice(&tmp[..n]);
            if head_buf.windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
        }
        let head_str = String::from_utf8_lossy(&head_buf);
        assert!(
            head_str.starts_with("HTTP/1.1 101 Switching Protocols"),
            "expected 101 response: {head_str}"
        );
        assert!(head_str.to_ascii_lowercase().contains("upgrade: websocket"));

        client
            .write_all(b"hello-ws")
            .await
            .expect("write ws payload");

        let mut echo_buf = [0_u8; 64];
        let mut received = Vec::new();
        while !String::from_utf8_lossy(&received).contains("echo:hello-ws") {
            let n = tokio::time::timeout(Duration::from_secs(2), client.read(&mut echo_buf))
                .await
                .expect("timed out waiting for ws echo")
                .expect("read ws echo");
            assert!(n > 0, "unexpected EOF waiting for ws echo");
            received.extend_from_slice(&echo_buf[..n]);
        }
        let _ = client.shutdown().await;
        let full = format!("{}{}", head_str, String::from_utf8_lossy(&received));
        assert!(
            full.contains("echo:hello-ws"),
            "expected tunneled WebSocket echo payload in: {full}"
        );

        let _ = shutdown_tx.send(true);
    }

    #[test]
    fn traffic_split_least_conn_and_discovery_selects_sticky_variants_and_least_loaded() {
        use crate::config::{StickyKeyBy, TrafficSplitPolicy, TrafficSplitVariant};

        // 1) Weighted traffic splitting with sticky HEADER
        let split_policy = TrafficSplitPolicy {
            sticky_by: Some(StickyKeyBy::Header),
            sticky_header: Some("X-User-Id".to_string()),
            splits: vec![
                TrafficSplitVariant {
                    name: "v1".to_string(),
                    weight: 70,
                    upstreams: vec![UpstreamTarget {
                        url: "http://127.0.0.1:9101".to_string(),
                        weight: 1,
                    }],
                },
                TrafficSplitVariant {
                    name: "v2".to_string(),
                    weight: 20,
                    upstreams: vec![UpstreamTarget {
                        url: "http://127.0.0.1:9102".to_string(),
                        weight: 1,
                    }],
                },
                TrafficSplitVariant {
                    name: "v3".to_string(),
                    weight: 10,
                    upstreams: vec![UpstreamTarget {
                        url: "http://127.0.0.1:9103".to_string(),
                        weight: 1,
                    }],
                },
            ],
        };

        let mut h_user = http::HeaderMap::new();
        h_user.insert("x-user-id", "user-alpha-42".parse().expect("hdr"));
        let empty_params = HashMap::new();
        let var_ctx = VariableContext::new("req-1", None, &h_user, None, &empty_params, None);

        // Same sticky header always maps to the exact same variant across different sequences
        let (first_variant, _) =
            select_traffic_split(&split_policy, 0, Some(&var_ctx)).expect("split");
        for seq in 1..25 {
            let (variant, _) =
                select_traffic_split(&split_policy, seq, Some(&var_ctx)).expect("split");
            assert_eq!(variant, first_variant);
        }

        // Non-sticky distribution across 100 sequential calls matches 70/20/10 weights
        let non_sticky = TrafficSplitPolicy {
            sticky_by: Some(StickyKeyBy::None),
            sticky_header: None,
            splits: split_policy.splits.clone(),
        };
        let mut counts = HashMap::<String, usize>::new();
        for seq in 0..100 {
            let (v, _) = select_traffic_split(&non_sticky, seq, None).expect("split");
            *counts.entry(v.to_string()).or_insert(0) += 1;
        }
        assert_eq!(counts.get("v1").copied(), Some(70));
        assert_eq!(counts.get("v2").copied(), Some(20));
        assert_eq!(counts.get("v3").copied(), Some(10));

        // 2) True Least-Connections selects the least-loaded upstream & drops guard cleanly
        let tracker = UpstreamConnectionTracker::default();
        let pool = vec![
            UpstreamTarget {
                url: "http://127.0.0.1:9201".to_string(),
                weight: 1,
            },
            UpstreamTarget {
                url: "http://127.0.0.1:9202".to_string(),
                weight: 1,
            },
        ];

        let g1 = tracker.acquire("http://127.0.0.1:9201");
        let g2 = tracker.acquire("http://127.0.0.1:9201");
        assert_eq!(tracker.in_flight("http://127.0.0.1:9201"), 2);
        assert_eq!(tracker.in_flight("http://127.0.0.1:9202"), 0);

        // Must pick 9202 regardless of sequence offset
        for seq in 0..4 {
            let chosen = select_least_connections(&pool, seq, &tracker);
            assert_eq!(chosen.url, "http://127.0.0.1:9202");
        }

        drop(g1);
        drop(g2);
        assert_eq!(tracker.in_flight("http://127.0.0.1:9201"), 0);
    }

    #[tokio::test]
    async fn traffic_split_least_conn_and_discovery_routes_with_header_and_active_health() {
        use crate::config::{
            ServiceDiscoveryMode, ServiceDiscoveryPolicy, StickyKeyBy, TrafficSplitPolicy,
            TrafficSplitVariant,
        };

        // Spawn v1 & v2 upstreams for sticky traffic splitting
        let (v1_addr, _) = spawn_mock_http_server("v1-body", Duration::ZERO).await;
        let (v2_addr, _) = spawn_mock_http_server("v2-body", Duration::ZERO).await;

        // Spawn one healthy HTTP upstream (/health -> 200) and one unhealthy (/health -> 503)
        let healthy_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let healthy_addr = healthy_listener.local_addr().expect("addr");
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = healthy_listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0_u8; 2048];
                    let _ = socket.read(&mut buf).await;
                    let body = "healthy-node";
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        let unhealthy_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let unhealthy_addr = unhealthy_listener.local_addr().expect("addr");
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = unhealthy_listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0_u8; 2048];
                    let _ = socket.read(&mut buf).await;
                    let resp = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 4\r\nConnection: close\r\n\r\ndown";
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        let split_route = make_route(
            "rt_split",
            HttpMethod::Get,
            "/v1/split",
            RoutingPolicy {
                strategy: RoutingStrategy::LoadBalancer,
                algorithm: Some(LoadBalancerAlgorithm::LeastConn),
                connect_timeout_ms: 1000,
                read_timeout_ms: 2000,
                strip_prefix: None,
                path_rewrite: None,
                conditions: None,
                outbound_auth: None,
                retry: None,
                circuit_breaker: None,
                traffic_split: Some(TrafficSplitPolicy {
                    sticky_by: Some(StickyKeyBy::Header),
                    sticky_header: Some("X-Canary-Key".to_string()),
                    splits: vec![
                        TrafficSplitVariant {
                            name: "v1".to_string(),
                            weight: 50,
                            upstreams: vec![UpstreamTarget {
                                url: format!("http://{v1_addr}"),
                                weight: 1,
                            }],
                        },
                        TrafficSplitVariant {
                            name: "v2".to_string(),
                            weight: 50,
                            upstreams: vec![UpstreamTarget {
                                url: format!("http://{v2_addr}"),
                                weight: 1,
                            }],
                        },
                    ],
                }),
                service_discovery: None,
                upstreams: vec![UpstreamTarget {
                    url: format!("http://{v1_addr}"),
                    weight: 1,
                }],
            },
        );

        let discovery_route = make_route(
            "rt_discovery",
            HttpMethod::Get,
            "/v1/discovered",
            RoutingPolicy {
                strategy: RoutingStrategy::LoadBalancer,
                algorithm: Some(LoadBalancerAlgorithm::RoundRobin),
                connect_timeout_ms: 1000,
                read_timeout_ms: 2000,
                strip_prefix: None,
                path_rewrite: None,
                conditions: None,
                outbound_auth: None,
                retry: None,
                circuit_breaker: None,
                traffic_split: None,
                service_discovery: Some(ServiceDiscoveryPolicy {
                    mode: ServiceDiscoveryMode::ActiveHealth,
                    service_host: None,
                    service_port: None,
                    scheme: None,
                    base_path: None,
                    health_check_path: Some("/health".to_string()),
                    refresh_interval_secs: Some(5),
                    health_timeout_ms: Some(1000),
                }),
                upstreams: vec![
                    UpstreamTarget {
                        url: format!("http://{unhealthy_addr}"),
                        weight: 1,
                    },
                    UpstreamTarget {
                        url: format!("http://{healthy_addr}"),
                        weight: 1,
                    },
                ],
            },
        );

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "9".repeat(64)),
            generated_at: "2026-12-16T23:40:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![split_route, discovery_route],
            applications: HashMap::new(),
        };

        let runtime = GatewayRuntimeState::from_snapshot(snapshot).expect("runtime");
        let shared = new_shared_state(runtime);
        let proxy = GatewayProxy::new(Arc::clone(&shared));
        // Run one immediate active health check refresh on the discovery registry
        proxy.discovery_registry().refresh_all(&shared).await;
        let discovered = proxy
            .discovery_registry()
            .get_discovered_upstreams("rt_discovery")
            .expect("discovered pool");
        assert_eq!(discovered.len(), 1);
        assert_eq!(discovered[0].url, format!("http://{healthy_addr}"));

        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind proxy");
        let proxy_addr = proxy_listener.local_addr().expect("proxy addr");
        let app = Arc::new(http_proxy(&Arc::new(ServerConf::default()), proxy));
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

        tokio::spawn(async move {
            use pingora::apps::HttpServerApp;
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => break,
                    accept_res = proxy_listener.accept() => {
                        let Ok((stream, _)) = accept_res else { break; };
                        let app_clone = Arc::clone(&app);
                        let rx_clone = shutdown_rx.clone();
                        tokio::spawn(async move {
                            let l4 = L4Stream::from(stream);
                            let mut session = ServerSession::new_http1(Box::new(l4));
                            session.set_keepalive(None);
                            let _ = app_clone.process_new_http(session, &rx_clone).await;
                        });
                    }
                }
            }
        });

        async fn send_raw_bytes(addr: SocketAddr, raw_req: &str) -> (u16, String, String) {
            let mut stream = tokio::net::TcpStream::connect(addr)
                .await
                .expect("connect to proxy");
            stream
                .write_all(raw_req.as_bytes())
                .await
                .expect("write request");
            let mut raw_resp = Vec::new();
            stream
                .read_to_end(&mut raw_resp)
                .await
                .expect("read response");
            let resp_str = String::from_utf8_lossy(&raw_resp).into_owned();
            let (head, body) = resp_str.split_once("\r\n\r\n").expect("http separator");
            let status_code = head
                .lines()
                .next()
                .and_then(|line| line.split_whitespace().nth(1))
                .and_then(|code| code.parse::<u16>().ok())
                .expect("status");
            (status_code, head.to_string(), body.to_string())
        }

        // 1) Sticky Traffic Split emits X-Traffic-Split header and pins same key to same version
        let split_req = "GET /v1/split HTTP/1.1\r\nHost: localhost\r\nX-Canary-Key: tenant-sticky-1\r\nConnection: close\r\n\r\n";
        let (s1, h1, b1) = send_raw_bytes(proxy_addr, split_req).await;
        assert_eq!(s1, 200);
        let lower_h1 = h1.to_ascii_lowercase();
        assert!(
            lower_h1.contains("x-traffic-split: v1") || lower_h1.contains("x-traffic-split: v2")
        );
        let (s2, _h2, b2) = send_raw_bytes(proxy_addr, split_req).await;
        assert_eq!(s2, 200);
        assert_eq!(b1, b2);

        // 2) Active Service Discovery routes 100% of calls to healthy_addr (skipping 503 unhealthy_addr)
        for _ in 0..4 {
            let (sd, _, bd) = send_http_request(proxy_addr, "GET", "/v1/discovered").await;
            assert_eq!(sd, 200);
            assert_eq!(bd, "healthy-node");
        }

        let _ = shutdown_tx.send(true);
    }
}
