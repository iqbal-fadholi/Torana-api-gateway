pub mod auth;
pub mod error_handler;
pub mod request_transform;
pub mod resilience;
pub mod response_transform;
pub mod routing;
pub mod threat_guard;
pub mod traffic;
pub mod transport;

use crate::config::state::{GatewayRuntimeState, SharedGatewayState};
use crate::config::{HttpMethod, RouteSpec, UpstreamTarget};
use crate::pipeline::auth::{authenticate_request_with_ip, AuthIdentity, JwksCache};
use crate::pipeline::error_handler::{
    handle_fail_to_proxy_with_policy, sanitize_response_headers, write_problem_response,
    write_problem_response_with_headers, ProblemSpec,
};
use crate::pipeline::request_transform::{
    apply_query_processing, apply_request_processing, build_mock_response, send_mock_response,
    validate_json_body_fields, validate_request_parameters,
};
use crate::pipeline::resilience::{
    can_retry_request, is_retryable_error, CircuitBreakerRegistry, InFlightGuard,
    ServiceDiscoveryRegistry, UpstreamConnectionTracker,
};
use crate::pipeline::response_transform::{
    apply_response_processing_with_ctx, build_cors_preflight_response,
    collect_response_mask_fields, mask_json_response_bytes, send_cors_preflight_response,
};
use crate::pipeline::routing::{
    apply_outbound_auth, build_http_peer_resilient_full, is_websocket_upgrade,
    prepare_websocket_upstream_headers, rewrite_upstream_path_full, UpstreamEndpoint,
};
use crate::pipeline::threat_guard::{
    check_request_headers, is_json_content_type, JsonDepthScanner,
};
use crate::pipeline::traffic::{
    build_cache_key_with_vary, enforce_global_rps_limit, enforce_rate_limits, evaluate_throttling,
    parse_request_cache_control, response_forbids_cache, send_cached_response, AnalyticsEvent,
    CachedHttpResponse, RedisTrafficClient,
};
use crate::pipeline::transport::{enforce_transport_with_problem, https_required_problem};
use crate::telemetry::metrics::GatewayMetrics;
use crate::telemetry::{build_access_log, emit_access_log};
use crate::variables::VariableContext;
use async_trait::async_trait;
use bytes::Bytes;
use http::Uri;
use pingora::http::{RequestHeader, ResponseHeader};
use pingora::proxy::{FailToProxy, ProxyHttp, Session};
use pingora::upstreams::peer::HttpPeer;
use pingora::{Error, ErrorType, Result};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use uuid::Uuid;

const MAX_LOG_BODY_SAMPLE_BYTES: usize = 4096;
const MAX_RESPONSE_MASK_BYTES: usize = 4 * 1024 * 1024;

/// Per-request context pinned to the active `GatewayRuntimeState` snapshot at
/// the beginning of the connection/request.
pub struct RequestCtx {
    pub request_id: String,
    pub started_at: Instant,
    pub runtime: Arc<GatewayRuntimeState>,
    pub client_ip: Option<IpAddr>,
    pub body_bytes_received: usize,
    pub max_body_bytes: usize,
    pub json_depth_scanner: Option<JsonDepthScanner>,
    pub req_body_sample: Vec<u8>,
    pub capture_body_sample: bool,
    pub body_validation_fields: Vec<String>,
    pub validation_body_buf: Vec<u8>,
    pub custom_problem_override: Option<ProblemSpec>,
    pub matched_route: Option<RouteSpec>,
    pub path_params: HashMap<String, String>,
    pub auth_identity: Option<AuthIdentity>,
    pub rate_limit_remaining: Option<u64>,
    pub throttle_delay_ms: Option<u64>,
    pub cache_write_key: Option<(String, u64)>,
    pub cache_respect_control: bool,
    pub pending_cache_status: Option<u16>,
    pub pending_cache_headers: Vec<(String, String)>,
    pub pending_cache_body: Vec<u8>,
    pub cache_body_overflow: bool,
    pub mask_response_body: bool,
    pub response_mask_fields: Vec<String>,
    pub pending_masked_response_body: Vec<u8>,
    pub final_status: u16,
    pub selected_upstream: Option<UpstreamTarget>,
    pub selected_endpoint: Option<UpstreamEndpoint>,
    pub traffic_split_variant: Option<String>,
    pub in_flight_guard: Option<InFlightGuard>,
    pub retry_attempt: u32,
    pub failed_upstreams: Vec<String>,
    pub attempt_recorded_cb: bool,
    pub is_websocket_upgrade: bool,
}

/// Core Pingora HTTP reverse-proxy implementing the gateway pipeline.
pub struct GatewayProxy {
    state: SharedGatewayState,
    metrics: Arc<GatewayMetrics>,
    jwks_cache: Arc<JwksCache>,
    redis: Arc<RedisTrafficClient>,
    redis_key_prefix: String,
    circuit_breaker: Arc<CircuitBreakerRegistry>,
    conn_tracker: Arc<UpstreamConnectionTracker>,
    discovery: Arc<ServiceDiscoveryRegistry>,
}

impl GatewayProxy {
    /// Creates a new [`GatewayProxy`] backed by a lock-free [`SharedGatewayState`]
    /// and default Redis URL (`REDIS_URL` env or `redis://127.0.0.1:6379`).
    pub fn new(state: SharedGatewayState) -> Self {
        let redis_url = std::env::var("REDIS_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "redis://127.0.0.1:6379".to_string());
        Self::with_redis(state, redis_url, "gw")
    }

    /// Creates a [`GatewayProxy`] with an explicit Redis URL and key prefix.
    pub fn with_redis(
        state: SharedGatewayState,
        redis_url: impl Into<String>,
        redis_key_prefix: impl Into<String>,
    ) -> Self {
        Self::with_metrics(
            state,
            Arc::new(GatewayMetrics::default()),
            redis_url,
            redis_key_prefix,
        )
    }

    /// Creates a [`GatewayProxy`] sharing an existing [`GatewayMetrics`] registry.
    pub fn with_metrics(
        state: SharedGatewayState,
        metrics: Arc<GatewayMetrics>,
        redis_url: impl Into<String>,
        redis_key_prefix: impl Into<String>,
    ) -> Self {
        Self {
            state,
            metrics,
            jwks_cache: Arc::new(JwksCache::default()),
            redis: Arc::new(RedisTrafficClient::new(redis_url)),
            redis_key_prefix: redis_key_prefix.into(),
            circuit_breaker: Arc::new(CircuitBreakerRegistry::default()),
            conn_tracker: Arc::new(UpstreamConnectionTracker::default()),
            discovery: Arc::new(ServiceDiscoveryRegistry::default()),
        }
    }

    /// Returns a handle to the shared Prometheus metrics registry.
    pub fn metrics(&self) -> Arc<GatewayMetrics> {
        Arc::clone(&self.metrics)
    }

    /// Returns a handle to the shared Redis client.
    pub fn redis_client(&self) -> Arc<RedisTrafficClient> {
        Arc::clone(&self.redis)
    }

    /// Returns a handle to the shared lock-free circuit breaker registry.
    pub fn circuit_breaker(&self) -> Arc<CircuitBreakerRegistry> {
        Arc::clone(&self.circuit_breaker)
    }

    /// Returns a handle to the shared lock-free in-flight connection tracker.
    pub fn conn_tracker(&self) -> Arc<UpstreamConnectionTracker> {
        Arc::clone(&self.conn_tracker)
    }

    /// Returns a handle to the shared lock-free service discovery registry.
    pub fn discovery_registry(&self) -> Arc<ServiceDiscoveryRegistry> {
        Arc::clone(&self.discovery)
    }

    fn handle_attempt_failure(&self, session: &Session, ctx: &mut RequestCtx, err: &mut Error) {
        let Some(route) = &ctx.matched_route else {
            err.set_retry(false);
            return;
        };
        let routing = &route.effective_policy.routing;
        if !ctx.attempt_recorded_cb {
            if let (Some(cb_policy), Some(target)) =
                (&routing.circuit_breaker, &ctx.selected_upstream)
            {
                self.circuit_breaker.record_failure(&target.url, cb_policy);
                ctx.attempt_recorded_cb = true;
            }
        }

        if can_retry_request(
            session.req_header(),
            routing.retry.as_ref(),
            ctx.retry_attempt,
        ) && is_retryable_error(err, routing.retry.as_ref())
        {
            ctx.retry_attempt = ctx.retry_attempt.saturating_add(1);
            if let Some(target) = &ctx.selected_upstream {
                ctx.failed_upstreams.push(target.url.clone());
            }
            err.set_retry(true);
        } else {
            err.set_retry(false);
        }
    }
}

#[async_trait]
impl ProxyHttp for GatewayProxy {
    type CTX = RequestCtx;

    fn new_ctx(&self) -> Self::CTX {
        let runtime = self.state.load_full();
        let max_body_bytes = runtime.snapshot.global_threat_protection.max_body_bytes;
        Self::CTX {
            request_id: Uuid::new_v4().to_string(),
            started_at: Instant::now(),
            runtime,
            client_ip: None,
            body_bytes_received: 0,
            max_body_bytes,
            json_depth_scanner: None,
            req_body_sample: Vec::new(),
            capture_body_sample: false,
            body_validation_fields: Vec::new(),
            validation_body_buf: Vec::new(),
            custom_problem_override: None,
            matched_route: None,
            path_params: HashMap::new(),
            auth_identity: None,
            rate_limit_remaining: None,
            throttle_delay_ms: None,
            cache_write_key: None,
            cache_respect_control: false,
            pending_cache_status: None,
            pending_cache_headers: Vec::new(),
            pending_cache_body: Vec::new(),
            cache_body_overflow: false,
            mask_response_body: false,
            response_mask_fields: Vec::new(),
            pending_masked_response_body: Vec::new(),
            final_status: 500,
            selected_upstream: None,
            selected_endpoint: None,
            traffic_split_variant: None,
            in_flight_guard: None,
            retry_attempt: 0,
            failed_upstreams: Vec::new(),
            attempt_recorded_cb: false,
            is_websocket_upgrade: false,
        }
    }

    async fn request_filter(&self, session: &mut Session, ctx: &mut Self::CTX) -> Result<bool> {
        let path = session.req_header().uri.path().to_string();
        let path_and_query = session
            .req_header()
            .uri
            .path_and_query()
            .map_or_else(|| path.clone(), |pq| pq.as_str().to_string());
        let method = session.req_header().method.clone();

        // Stage 1: Threat Protection (runs earliest for all incoming traffic)
        let threat_policy = &ctx.runtime.snapshot.global_threat_protection;
        ctx.max_body_bytes = threat_policy.max_body_bytes;

        let xff_header = session
            .req_header()
            .headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok());
        let content_length_header = session
            .req_header()
            .headers
            .get("content-length")
            .and_then(|v| v.to_str().ok());
        let content_type_header = session
            .req_header()
            .headers
            .get("content-type")
            .and_then(|v| v.to_str().ok());
        let peer_inet = session
            .client_addr()
            .and_then(|addr| addr.as_inet().copied());

        match check_request_headers(
            threat_policy,
            xff_header,
            peer_inet.as_ref(),
            content_length_header,
        ) {
            Ok(client_ip) => {
                ctx.client_ip = client_ip;
            }
            Err(violation) => {
                let spec = violation.problem_spec();
                ctx.final_status = spec.status;
                session.set_keepalive(None);
                write_problem_response(session, spec, &path, &ctx.request_id).await?;
                return Ok(true);
            }
        }

        if is_json_content_type(content_type_header) {
            ctx.json_depth_scanner = Some(JsonDepthScanner::new(threat_policy.max_json_depth));
        }

        // Stage 1: Global RPS Limit (atomic Redis Token Bucket before route lookup)
        if let Err(outcome) = enforce_global_rps_limit(
            &self.redis,
            &self.redis_key_prefix,
            threat_policy.global_rps_limit,
        )
        .await
        {
            let retry_str = outcome.retry_after_secs.to_string();
            ctx.final_status = 429;
            session.set_keepalive(None);
            write_problem_response_with_headers(
                session,
                ProblemSpec::for_status(429),
                &path,
                &ctx.request_id,
                &[
                    ("Retry-After", retry_str.as_str()),
                    ("X-RateLimit-Remaining", "0"),
                ],
            )
            .await?;
            return Ok(true);
        }

        let Some(matched) = ctx.runtime.match_route_http(&method, &path) else {
            // Stage 7 (Short-Circuit): Automatic CORS OPTIONS preflight handling
            if method == http::Method::OPTIONS {
                let req_header = session.req_header();
                let origin = req_header
                    .headers
                    .get("origin")
                    .and_then(|v| v.to_str().ok());
                let req_method = req_header
                    .headers
                    .get("access-control-request-method")
                    .and_then(|v| v.to_str().ok());
                let req_headers = req_header
                    .headers
                    .get("access-control-request-headers")
                    .and_then(|v| v.to_str().ok());
                if origin.is_some() {
                    if let Some(cors_matched) =
                        ctx.runtime.match_cors_preflight_route(&path, req_method)
                    {
                        let cors_route = cors_matched.route.clone();
                        let cors_params = cors_matched.params;
                        if let Some(resp_proc) = &cors_route.effective_policy.response_processing {
                            let preflight_header = {
                                let var_ctx = VariableContext::new(
                                    &ctx.request_id,
                                    ctx.client_ip,
                                    &req_header.headers,
                                    req_header.uri.query(),
                                    &cors_params,
                                    None,
                                );
                                build_cors_preflight_response(
                                    resp_proc,
                                    origin,
                                    req_headers,
                                    &ctx.request_id,
                                    Some(&var_ctx),
                                )?
                            };
                            ctx.matched_route = Some(cors_route);
                            ctx.path_params = cors_params;
                            ctx.final_status = 204;
                            send_cors_preflight_response(session, preflight_header).await?;
                            return Ok(true);
                        }
                    }
                }
            }

            ctx.final_status = 404;
            write_problem_response(
                session,
                ProblemSpec::for_status(404),
                &path,
                &ctx.request_id,
            )
            .await?;
            return Ok(true);
        };

        let route = matched.route.clone();
        let path_params = matched.params;

        // Stage 1 (Per-API / Route override): enforce route-scoped Threat Protection if configured
        let trust_xff = if let Some(route_tp) = &route.effective_policy.threat_protection {
            ctx.max_body_bytes = route_tp.max_body_bytes;
            match check_request_headers(
                route_tp,
                xff_header,
                peer_inet.as_ref(),
                content_length_header,
            ) {
                Ok(client_ip) => {
                    ctx.client_ip = client_ip;
                }
                Err(violation) => {
                    let spec = violation
                        .problem_spec()
                        .with_error_policy(Some(&route.effective_policy.error_handling), None);
                    ctx.final_status = spec.status;
                    session.set_keepalive(None);
                    write_problem_response(session, spec, &path, &ctx.request_id).await?;
                    return Ok(true);
                }
            }

            if is_json_content_type(content_type_header) {
                ctx.json_depth_scanner = Some(JsonDepthScanner::new(route_tp.max_json_depth));
            }

            let route_rps_prefix = format!("{}:rt:{}", self.redis_key_prefix, route.route_id);
            if let Err(outcome) =
                enforce_global_rps_limit(&self.redis, &route_rps_prefix, route_tp.global_rps_limit)
                    .await
            {
                let retry_str = outcome.retry_after_secs.to_string();
                let spec = ProblemSpec::for_status(429)
                    .with_error_policy(Some(&route.effective_policy.error_handling), None);
                ctx.final_status = 429;
                session.set_keepalive(None);
                write_problem_response_with_headers(
                    session,
                    spec,
                    &path,
                    &ctx.request_id,
                    &[
                        ("Retry-After", retry_str.as_str()),
                        ("X-RateLimit-Remaining", "0"),
                    ],
                )
                .await?;
                return Ok(true);
            }

            route_tp.trust_x_forwarded_for
        } else {
            threat_policy.trust_x_forwarded_for
        };

        // Stage 2: Transport Enforcement (require_https / X-Forwarded-Proto)
        let transport_problem = {
            let req_header = session.req_header();
            let var_ctx = VariableContext::new(
                &ctx.request_id,
                ctx.client_ip,
                &req_header.headers,
                req_header.uri.query(),
                &path_params,
                None,
            );
            https_required_problem()
                .with_error_policy(Some(&route.effective_policy.error_handling), Some(&var_ctx))
        };
        if let Some(status) = enforce_transport_with_problem(
            session,
            &route.effective_policy.transport,
            trust_xff,
            &path,
            &path_and_query,
            &ctx.request_id,
            Some(transport_problem),
        )
        .await?
        {
            ctx.matched_route = Some(route);
            ctx.final_status = status;
            return Ok(true);
        }

        // Stage 3: Identify & Authorize
        if let Some(auth_policy) = &route.effective_policy.identify_and_authorize {
            match authenticate_request_with_ip(
                auth_policy,
                &ctx.runtime.snapshot.applications,
                session.req_header(),
                &self.jwks_cache,
                ctx.client_ip,
            )
            .await
            {
                Ok(identity) => {
                    ctx.auth_identity = Some(identity);
                }
                Err(auth_err) => {
                    let spec = {
                        let req_header = session.req_header();
                        let var_ctx = VariableContext::new(
                            &ctx.request_id,
                            ctx.client_ip,
                            &req_header.headers,
                            req_header.uri.query(),
                            &path_params,
                            None,
                        );
                        auth_err
                            .problem_spec_for_policy(auth_policy)
                            .with_error_policy(
                                Some(&route.effective_policy.error_handling),
                                Some(&var_ctx),
                            )
                    };
                    ctx.final_status = spec.status;
                    session.set_keepalive(None);
                    write_problem_response(session, spec, &path, &ctx.request_id).await?;
                    return Ok(true);
                }
            }
        }

        ctx.capture_body_sample = route
            .effective_policy
            .traffic_monitoring
            .as_ref()
            .and_then(|tm| tm.log_invocation.as_ref())
            .is_some_and(|log| log.enabled);

        ctx.matched_route = Some(route.clone());
        ctx.path_params = path_params;

        // Stage 4 (Pre-Upstream): Parameter & Payload Validation
        if let Some(validation) = route
            .effective_policy
            .request_processing
            .as_ref()
            .and_then(|rp| rp.validation.as_ref())
        {
            if let Err(err) =
                validate_request_parameters(session.req_header(), &ctx.path_params, validation)
            {
                let spec = {
                    let req_header = session.req_header();
                    let var_ctx = VariableContext::new(
                        &ctx.request_id,
                        ctx.client_ip,
                        &req_header.headers,
                        req_header.uri.query(),
                        &ctx.path_params,
                        ctx.auth_identity.as_ref(),
                    );
                    err.problem_spec().with_error_policy(
                        Some(&route.effective_policy.error_handling),
                        Some(&var_ctx),
                    )
                };
                ctx.final_status = spec.status;
                session.set_keepalive(None);
                write_problem_response(session, spec, &path, &ctx.request_id).await?;
                return Ok(true);
            }
            if let Some(required_fields) = &validation.body_required_fields {
                if !required_fields.is_empty() {
                    ctx.body_validation_fields = required_fields.clone();
                }
            }
        }

        // Stage 6 (Pre-Upstream): Rate Limiting & Plan Quota via Redis Lua Token Bucket
        let app_config = ctx
            .auth_identity
            .as_ref()
            .and_then(|id| ctx.runtime.snapshot.applications.get(&id.application_id));
        if route.effective_policy.traffic_monitoring.is_some() || app_config.is_some() {
            match enforce_rate_limits(
                &self.redis,
                &self.redis_key_prefix,
                &route.route_id,
                route.effective_policy.traffic_monitoring.as_ref(),
                ctx.auth_identity.as_ref(),
                app_config,
                ctx.client_ip,
            )
            .await
            {
                Ok(remaining) => {
                    ctx.rate_limit_remaining = remaining;
                }
                Err(outcome) => {
                    let retry_str = outcome.retry_after_secs.to_string();
                    let spec = {
                        let req_header = session.req_header();
                        let var_ctx = VariableContext::new(
                            &ctx.request_id,
                            ctx.client_ip,
                            &req_header.headers,
                            req_header.uri.query(),
                            &ctx.path_params,
                            ctx.auth_identity.as_ref(),
                        );
                        ProblemSpec::for_status(429).with_error_policy(
                            Some(&route.effective_policy.error_handling),
                            Some(&var_ctx),
                        )
                    };
                    ctx.final_status = spec.status;
                    session.set_keepalive(None);
                    write_problem_response_with_headers(
                        session,
                        spec,
                        &path,
                        &ctx.request_id,
                        &[
                            ("Retry-After", retry_str.as_str()),
                            ("X-RateLimit-Remaining", "0"),
                        ],
                    )
                    .await?;
                    return Ok(true);
                }
            }
        }

        // Stage 6 (Pre-Upstream): Adaptive Throttling (slow heavy callers down non-blockingly)
        if let Some(throttle_cfg) = route
            .effective_policy
            .traffic_monitoring
            .as_ref()
            .and_then(|tm| tm.throttling.as_ref())
        {
            let delay_ms = evaluate_throttling(
                &self.redis,
                &self.redis_key_prefix,
                &route.route_id,
                throttle_cfg,
                ctx.auth_identity.as_ref(),
                ctx.client_ip,
            )
            .await;
            if delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                ctx.throttle_delay_ms = Some(delay_ms);
            }
        }

        // Stage 4 (Short-Circuit): API Mocking
        if route.mock.enabled {
            let (mut header, mut body_bytes) = {
                let req_header = session.req_header();
                let var_ctx = VariableContext::new(
                    &ctx.request_id,
                    ctx.client_ip,
                    &req_header.headers,
                    req_header.uri.query(),
                    &ctx.path_params,
                    ctx.auth_identity.as_ref(),
                );
                build_mock_response(&route.mock, &var_ctx)?
            };
            if let Some(resp_proc) = &route.effective_policy.response_processing {
                let req_header = session.req_header();
                let origin = req_header
                    .headers
                    .get("origin")
                    .and_then(|v| v.to_str().ok());
                let var_ctx = VariableContext::new(
                    &ctx.request_id,
                    ctx.client_ip,
                    &req_header.headers,
                    req_header.uri.query(),
                    &ctx.path_params,
                    ctx.auth_identity.as_ref(),
                );
                apply_response_processing_with_ctx(&mut header, resp_proc, origin, Some(&var_ctx))?;

                if resp_proc.mask_response_body.unwrap_or(false) && !body_bytes.is_empty() {
                    let resp_ct = header
                        .headers
                        .get("content-type")
                        .and_then(|v| v.to_str().ok());
                    if is_json_content_type(resp_ct) {
                        let mask_fields = collect_response_mask_fields(&route);
                        if !mask_fields.is_empty() {
                            if let Some(masked) =
                                mask_json_response_bytes(&body_bytes, &mask_fields)
                            {
                                body_bytes = masked;
                            }
                        }
                    }
                }
            }
            if let Some(delay) = ctx.throttle_delay_ms.filter(|&d| d > 0) {
                header.insert_header("X-Throttle-Delay-Ms", delay.to_string())?;
            }
            ctx.final_status = header.status.as_u16();
            send_mock_response(session, header, body_bytes).await?;
            return Ok(true);
        }

        // Stage 6 (Pre-Upstream): Service Result Cache lookup for GET (skipped for WebSocket upgrades)
        ctx.is_websocket_upgrade =
            route.is_websocket() && is_websocket_upgrade(session.req_header());
        if ctx.is_websocket_upgrade {
            ctx.json_depth_scanner = None;
        } else if route.method == HttpMethod::Get {
            if let Some(cache_cfg) = route
                .effective_policy
                .traffic_monitoring
                .as_ref()
                .and_then(|tm| tm.cache.as_ref())
            {
                if cache_cfg.enabled && cache_cfg.ttl_secs > 0 {
                    let respect_cc = cache_cfg.respect_cache_control.unwrap_or(false);
                    let (bypass_lookup, forbid_store) =
                        parse_request_cache_control(&session.req_header().headers, respect_cc);
                    let cache_key = build_cache_key_with_vary(
                        &self.redis_key_prefix,
                        &route.route_id,
                        &path_and_query,
                        &session.req_header().headers,
                        cache_cfg.vary_headers.as_deref(),
                    );
                    if !bypass_lookup {
                        if let Some(cached) = self.redis.get_cached_response(&cache_key).await {
                            ctx.final_status = cached.status;
                            self.metrics.record_cache_hit();
                            send_cached_response(
                                session,
                                &cached,
                                &ctx.request_id,
                                ctx.rate_limit_remaining,
                                ctx.throttle_delay_ms,
                            )
                            .await?;
                            return Ok(true);
                        }
                    }
                    if !forbid_store {
                        ctx.cache_write_key = Some((cache_key, cache_cfg.ttl_secs));
                        ctx.cache_respect_control = respect_cc;
                    }
                }
            }
        }

        Ok(false)
    }

    async fn request_body_filter(
        &self,
        _session: &mut Session,
        body: &mut Option<Bytes>,
        end_of_stream: bool,
        ctx: &mut Self::CTX,
    ) -> Result<()> {
        if let Some(chunk) = body.as_ref() {
            ctx.body_bytes_received = ctx.body_bytes_received.saturating_add(chunk.len());
            if ctx.body_bytes_received > ctx.max_body_bytes {
                return Err(Error::explain(
                    ErrorType::HTTPStatus(413),
                    "request body exceeds max_body_bytes",
                ));
            }

            if let Some(scanner) = &mut ctx.json_depth_scanner {
                if scanner.feed(chunk).is_err() {
                    return Err(Error::explain(
                        ErrorType::HTTPStatus(400),
                        "JSON nesting depth exceeds max_json_depth",
                    ));
                }
            }

            if ctx.capture_body_sample && ctx.req_body_sample.len() < MAX_LOG_BODY_SAMPLE_BYTES {
                let remaining = MAX_LOG_BODY_SAMPLE_BYTES - ctx.req_body_sample.len();
                let take = remaining.min(chunk.len());
                ctx.req_body_sample.extend_from_slice(&chunk[..take]);
            }
        }

        if !ctx.body_validation_fields.is_empty() {
            if let Some(chunk) = body.take() {
                ctx.validation_body_buf.extend_from_slice(&chunk);
            }
            if end_of_stream {
                if let Err(err) =
                    validate_json_body_fields(&ctx.validation_body_buf, &ctx.body_validation_fields)
                {
                    ctx.custom_problem_override = Some(err.problem_spec());
                    return Err(Error::explain(ErrorType::HTTPStatus(400), err.message));
                }
                let validated = std::mem::take(&mut ctx.validation_body_buf);
                if !validated.is_empty() {
                    *body = Some(Bytes::from(validated));
                }
            }
        }

        Ok(())
    }

    async fn upstream_peer(
        &self,
        session: &mut Session,
        ctx: &mut Self::CTX,
    ) -> Result<Box<HttpPeer>> {
        let route = ctx.matched_route.as_ref().ok_or_else(|| {
            Error::explain(
                ErrorType::InternalError,
                "upstream_peer invoked without matched_route",
            )
        })?;

        ctx.attempt_recorded_cb = false;
        // Release any previous attempt's in-flight slot before choosing the next peer.
        ctx.in_flight_guard = None;
        let sequence = ctx.runtime.next_lb_sequence(&route.route_id);
        let (peer, target, endpoint, split_variant) = {
            let req_header = session.req_header();
            let var_ctx = VariableContext::new(
                &ctx.request_id,
                ctx.client_ip,
                &req_header.headers,
                req_header.uri.query(),
                &ctx.path_params,
                ctx.auth_identity.as_ref(),
            );
            build_http_peer_resilient_full(
                route,
                sequence,
                Some(&var_ctx),
                &self.circuit_breaker,
                Some(&self.conn_tracker),
                Some(&self.discovery),
                &ctx.failed_upstreams,
                ctx.retry_attempt,
            )
            .await?
        };
        ctx.in_flight_guard = Some(self.conn_tracker.acquire(&target.url));
        ctx.selected_upstream = Some(target);
        ctx.selected_endpoint = Some(endpoint);
        ctx.traffic_split_variant = split_variant;
        Ok(peer)
    }

    async fn upstream_request_filter(
        &self,
        session: &mut Session,
        upstream_request: &mut RequestHeader,
        ctx: &mut Self::CTX,
    ) -> Result<()> {
        if let Some(route) = &ctx.matched_route {
            // Stage 4: Request Processing (header & query manipulation)
            let mut transformed_query: Option<String> = None;
            let mut has_query_rules = false;
            if let Some(req_proc) = &route.effective_policy.request_processing {
                let orig_req = session.req_header();
                let var_ctx = VariableContext::new(
                    &ctx.request_id,
                    ctx.client_ip,
                    &orig_req.headers,
                    orig_req.uri.query(),
                    &ctx.path_params,
                    ctx.auth_identity.as_ref(),
                );
                apply_request_processing(upstream_request, req_proc, &var_ctx)?;
                has_query_rules = req_proc.has_query_rules();
                if has_query_rules {
                    transformed_query =
                        apply_query_processing(orig_req.uri.query(), req_proc, &var_ctx);
                }
            }

            if ctx.is_websocket_upgrade {
                prepare_websocket_upstream_headers(upstream_request, session.req_header())?;
            }

            let strip_prefix = route.effective_policy.routing.strip_prefix.as_deref();
            let path_rewrite = route.effective_policy.routing.path_rewrite.as_ref();
            let base_path = ctx
                .selected_endpoint
                .as_ref()
                .map(|ep| ep.base_path.as_str())
                .unwrap_or("");

            if strip_prefix.is_some()
                || path_rewrite.is_some()
                || !base_path.is_empty()
                || has_query_rules
            {
                let orig_path = upstream_request.uri.path();
                let effective_query = if has_query_rules {
                    transformed_query.as_deref()
                } else {
                    upstream_request.uri.query()
                };
                let rewritten = rewrite_upstream_path_full(
                    orig_path,
                    effective_query,
                    strip_prefix,
                    path_rewrite,
                    base_path,
                )
                .map_err(|err| Error::explain(ErrorType::InternalError, err.to_string()))?;
                let parsed: Uri = rewritten.parse().map_err(|err| {
                    Error::explain(
                        ErrorType::InternalError,
                        format!("failed to build rewritten upstream URI: {err}"),
                    )
                })?;
                upstream_request.set_uri(parsed);
            }

            // Stage 5: Outbound Upstream Auth credential injection
            if let Some(outbound_auth) = &route.effective_policy.routing.outbound_auth {
                apply_outbound_auth(upstream_request, outbound_auth)?;
            }
        }

        if let Some(endpoint) = &ctx.selected_endpoint {
            upstream_request.insert_header("Host", &endpoint.host_header)?;
        }
        upstream_request.insert_header("X-Request-ID", &ctx.request_id)?;
        Ok(())
    }

    async fn upstream_response_filter(
        &self,
        session: &mut Session,
        upstream_response: &mut ResponseHeader,
        ctx: &mut Self::CTX,
    ) -> Result<()> {
        let status = upstream_response.status.as_u16();
        let Some(route) = &ctx.matched_route else {
            return Ok(());
        };
        let routing = &route.effective_policy.routing;
        let is_cb_failure = matches!(status, 502..=504);
        let is_retry_status = routing
            .retry
            .as_ref()
            .is_some_and(|r| r.matches_status(status));

        if is_cb_failure || is_retry_status {
            if let (Some(cb_policy), Some(target)) =
                (&routing.circuit_breaker, &ctx.selected_upstream)
            {
                self.circuit_breaker.record_failure(&target.url, cb_policy);
                ctx.attempt_recorded_cb = true;
            }
            if is_retry_status
                && can_retry_request(
                    session.req_header(),
                    routing.retry.as_ref(),
                    ctx.retry_attempt,
                )
            {
                return Err(Error::explain(
                    ErrorType::HTTPStatus(status),
                    "retryable upstream 5xx response",
                ));
            }
        } else if (100..500).contains(&status) {
            if let (Some(cb_policy), Some(target)) =
                (&routing.circuit_breaker, &ctx.selected_upstream)
            {
                self.circuit_breaker.record_success(&target.url, cb_policy);
                ctx.attempt_recorded_cb = true;
            }
        }

        Ok(())
    }

    async fn response_filter(
        &self,
        session: &mut Session,
        upstream_response: &mut ResponseHeader,
        ctx: &mut Self::CTX,
    ) -> Result<()> {
        let status = upstream_response.status.as_u16();
        if status == 101 {
            sanitize_response_headers(upstream_response, &ctx.request_id, true)?;
            ctx.final_status = 101;
            ctx.cache_write_key = None;
            return Ok(());
        }

        let hide_upstream_details = ctx
            .matched_route
            .as_ref()
            .is_none_or(|r| r.effective_policy.error_handling.hide_upstream_details);

        if hide_upstream_details && status >= 500 {
            let mapped = if status == 504 { 504 } else { 502 };
            return Err(Error::explain(
                ErrorType::HTTPStatus(mapped),
                "upstream 5xx response masked by Stage 8 error handling",
            ));
        }

        // Always strip internal leakage headers (Server, X-Powered-By) and inject X-Request-ID.
        sanitize_response_headers(upstream_response, &ctx.request_id, true)?;

        // Stage 7: Response Processing (CORS, strip_headers, set_headers, & JSON PII masking)
        if let Some(route) = ctx.matched_route.clone() {
            if let Some(resp_proc) = &route.effective_policy.response_processing {
                let req_header = session.req_header();
                let origin = req_header
                    .headers
                    .get("origin")
                    .and_then(|v| v.to_str().ok());
                let var_ctx = VariableContext::new(
                    &ctx.request_id,
                    ctx.client_ip,
                    &req_header.headers,
                    req_header.uri.query(),
                    &ctx.path_params,
                    ctx.auth_identity.as_ref(),
                );
                apply_response_processing_with_ctx(
                    upstream_response,
                    resp_proc,
                    origin,
                    Some(&var_ctx),
                )?;

                if resp_proc.mask_response_body.unwrap_or(false)
                    && !matches!(status, 204 | 304)
                    && req_header.method != http::Method::HEAD
                {
                    let resp_ct = upstream_response
                        .headers
                        .get("content-type")
                        .and_then(|v| v.to_str().ok());
                    if is_json_content_type(resp_ct) {
                        let mask_fields = collect_response_mask_fields(&route);
                        if !mask_fields.is_empty() {
                            ctx.mask_response_body = true;
                            ctx.response_mask_fields = mask_fields;
                            ctx.pending_masked_response_body.clear();
                            upstream_response.remove_header("Content-Length");
                            if upstream_response.version == http::Version::HTTP_11
                                && !upstream_response.headers.contains_key("transfer-encoding")
                            {
                                upstream_response.insert_header("Transfer-Encoding", "chunked")?;
                            }
                        }
                    }
                }
            }
        }

        if let Some(remaining) = ctx.rate_limit_remaining {
            upstream_response.insert_header("X-RateLimit-Remaining", remaining.to_string())?;
        }
        if let Some(delay) = ctx.throttle_delay_ms.filter(|&d| d > 0) {
            upstream_response.insert_header("X-Throttle-Delay-Ms", delay.to_string())?;
        }
        if let Some(variant) = ctx.traffic_split_variant.as_deref() {
            upstream_response.insert_header("X-Traffic-Split", variant)?;
        }

        ctx.final_status = status;

        if ctx.cache_write_key.is_some() {
            upstream_response.insert_header("X-Cache", "MISS")?;
            let resp_forbids =
                response_forbids_cache(&upstream_response.headers, ctx.cache_respect_control);
            if (200..=299).contains(&status) && !resp_forbids {
                let captured_headers = upstream_response
                    .headers
                    .iter()
                    .filter_map(|(k, v)| {
                        v.to_str()
                            .ok()
                            .map(|s| (k.as_str().to_string(), s.to_string()))
                    })
                    .collect();
                ctx.pending_cache_status = Some(status);
                ctx.pending_cache_headers = captured_headers;
            } else {
                ctx.cache_write_key = None;
            }
        }

        Ok(())
    }

    fn response_body_filter(
        &self,
        _session: &mut Session,
        body: &mut Option<Bytes>,
        end_of_stream: bool,
        ctx: &mut Self::CTX,
    ) -> Result<Option<Duration>> {
        if ctx.mask_response_body {
            if let Some(chunk) = body.take() {
                if ctx
                    .pending_masked_response_body
                    .len()
                    .saturating_add(chunk.len())
                    <= MAX_RESPONSE_MASK_BYTES
                {
                    ctx.pending_masked_response_body.extend_from_slice(&chunk);
                } else {
                    // Exceeded safe buffering ceiling: flush untransformed bytes cleanly.
                    let mut combined = std::mem::take(&mut ctx.pending_masked_response_body);
                    combined.extend_from_slice(&chunk);
                    ctx.mask_response_body = false;
                    *body = Some(Bytes::from(combined));
                }
            }

            if ctx.mask_response_body && end_of_stream {
                let raw = std::mem::take(&mut ctx.pending_masked_response_body);
                ctx.mask_response_body = false;
                if !raw.is_empty() {
                    let output =
                        mask_json_response_bytes(&raw, &ctx.response_mask_fields).unwrap_or(raw);
                    *body = Some(Bytes::from(output));
                }
            }
        }

        if ctx.cache_write_key.is_some()
            && ctx.pending_cache_status.is_some()
            && !ctx.cache_body_overflow
        {
            if let Some(chunk) = body.as_ref() {
                if ctx.pending_cache_body.len().saturating_add(chunk.len()) <= 1_048_576 {
                    ctx.pending_cache_body.extend_from_slice(chunk);
                } else {
                    ctx.cache_body_overflow = true;
                    ctx.pending_cache_body.clear();
                }
            }
        }
        Ok(None)
    }

    async fn logging(&self, session: &mut Session, e: Option<&Error>, ctx: &mut Self::CTX) {
        ctx.in_flight_guard = None;
        self.metrics
            .record_request(ctx.final_status, ctx.started_at.elapsed());

        if e.is_none() && !ctx.cache_body_overflow {
            if let (Some((cache_key, ttl_secs)), Some(status)) =
                (ctx.cache_write_key.take(), ctx.pending_cache_status.take())
            {
                let entry = CachedHttpResponse {
                    status,
                    headers: std::mem::take(&mut ctx.pending_cache_headers),
                    body: std::mem::take(&mut ctx.pending_cache_body),
                };
                self.redis
                    .set_cached_response(&cache_key, ttl_secs, &entry)
                    .await;
            }
        }

        let log_cfg = ctx
            .matched_route
            .as_ref()
            .and_then(|r| r.effective_policy.traffic_monitoring.as_ref())
            .and_then(|tm| tm.log_invocation.as_ref());

        let should_log = log_cfg.is_none_or(|cfg| cfg.enabled);
        if should_log {
            let mut mask_fields: Vec<String> = log_cfg
                .and_then(|cfg| cfg.mask_fields.as_ref())
                .cloned()
                .unwrap_or_default();
            if let Some(outbound_header) = ctx
                .matched_route
                .as_ref()
                .and_then(|r| r.effective_policy.routing.outbound_auth.as_ref())
                .map(|oa| oa.effective_header_name().to_string())
            {
                mask_fields.push(outbound_header);
            }
            let latency_ms =
                u64::try_from(ctx.started_at.elapsed().as_millis()).unwrap_or(u64::MAX);
            let req = session.req_header();
            let record = build_access_log(
                &ctx.request_id,
                ctx.matched_route.as_ref().map(|r| r.route_id.as_str()),
                ctx.matched_route.as_ref().map(|r| r.api_id.as_str()),
                ctx.auth_identity
                    .as_ref()
                    .map(|id| id.application_id.as_str()),
                req.method.as_str(),
                req.uri.path(),
                ctx.final_status,
                latency_ms,
                &req.headers,
                &ctx.req_body_sample,
                &mask_fields,
            );
            let _ = emit_access_log(&record);
            if ctx.final_status > 0 {
                let timestamp_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
                    .unwrap_or(0);
                let event = AnalyticsEvent {
                    api_id: record.api_id.clone(),
                    route_id: record.route_id.clone(),
                    consumer_id: record.consumer_id.clone(),
                    method: record.method.clone(),
                    path: record.path.clone(),
                    status: record.status,
                    latency_ms: record.latency_ms,
                    timestamp_ms,
                };
                self.redis
                    .record_analytics_event(&self.redis_key_prefix, &event)
                    .await;
            }
        }
    }

    fn fail_to_connect(
        &self,
        session: &mut Session,
        _peer: &HttpPeer,
        ctx: &mut Self::CTX,
        mut e: Box<Error>,
    ) -> Box<Error> {
        self.handle_attempt_failure(session, ctx, &mut e);
        e
    }

    fn error_while_proxy(
        &self,
        peer: &HttpPeer,
        session: &mut Session,
        e: Box<Error>,
        ctx: &mut Self::CTX,
        _client_reused: bool,
    ) -> Box<Error> {
        let mut e = e.more_context(format!("Peer: {}", peer));
        self.handle_attempt_failure(session, ctx, &mut e);
        e
    }

    async fn fail_to_proxy(
        &self,
        session: &mut Session,
        e: &Error,
        ctx: &mut Self::CTX,
    ) -> FailToProxy {
        let error_handling = ctx
            .matched_route
            .as_ref()
            .map(|r| &r.effective_policy.error_handling);
        if let Some(custom_spec) = ctx.custom_problem_override.take() {
            let path = session.req_header().uri.path().to_string();
            let spec = {
                let req_header = session.req_header();
                let var_ctx = VariableContext::new(
                    &ctx.request_id,
                    ctx.client_ip,
                    &req_header.headers,
                    req_header.uri.query(),
                    &ctx.path_params,
                    ctx.auth_identity.as_ref(),
                );
                custom_spec.with_error_policy(error_handling, Some(&var_ctx))
            };
            let status = spec.status;
            ctx.final_status = status;
            let _ = write_problem_response(session, spec, &path, &ctx.request_id).await;
            return FailToProxy {
                error_code: status,
                can_reuse_downstream: false,
            };
        }
        let res = handle_fail_to_proxy_with_policy(
            session,
            e,
            &ctx.request_id,
            error_handling,
            ctx.client_ip,
            &ctx.path_params,
            ctx.auth_identity.as_ref(),
        )
        .await;
        self.metrics.record_upstream_error();
        ctx.final_status = res.error_code;
        res
    }
}
