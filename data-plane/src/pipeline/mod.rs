pub mod auth;
pub mod routing;
pub mod threat_guard;

use crate::config::state::{GatewayRuntimeState, SharedGatewayState};
use crate::config::{RouteSpec, UpstreamTarget};
use crate::pipeline::auth::{authenticate_request, AuthIdentity, JwksCache};
use crate::pipeline::routing::{build_http_peer, rewrite_upstream_path, UpstreamEndpoint};
use crate::pipeline::threat_guard::{
    check_request_headers, is_json_content_type, JsonDepthScanner,
};
use async_trait::async_trait;
use bytes::Bytes;
use http::Uri;
use pingora::http::{RequestHeader, ResponseHeader};
use pingora::proxy::{FailToProxy, ProxyHttp, Session};
use pingora::upstreams::peer::HttpPeer;
use pingora::{Error, ErrorSource, ErrorType, Result};
use serde::Serialize;
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Arc;
use tracing::warn;
use uuid::Uuid;

/// Per-request context pinned to the active `GatewayRuntimeState` snapshot at
/// the beginning of the connection/request.
pub struct RequestCtx {
    pub request_id: String,
    pub runtime: Arc<GatewayRuntimeState>,
    pub client_ip: Option<IpAddr>,
    pub body_bytes_received: usize,
    pub max_body_bytes: usize,
    pub json_depth_scanner: Option<JsonDepthScanner>,
    pub matched_route: Option<RouteSpec>,
    pub path_params: HashMap<String, String>,
    pub auth_identity: Option<AuthIdentity>,
    pub selected_upstream: Option<UpstreamTarget>,
    pub selected_endpoint: Option<UpstreamEndpoint>,
}

/// Core Pingora HTTP reverse-proxy implementing the gateway pipeline.
pub struct GatewayProxy {
    state: SharedGatewayState,
    jwks_cache: Arc<JwksCache>,
}

impl GatewayProxy {
    /// Creates a new [`GatewayProxy`] backed by a lock-free [`SharedGatewayState`].
    pub fn new(state: SharedGatewayState) -> Self {
        Self {
            state,
            jwks_cache: Arc::new(JwksCache::default()),
        }
    }
}

#[derive(Serialize)]
struct ProblemDetails<'a> {
    #[serde(rename = "type")]
    problem_type: &'a str,
    title: &'a str,
    status: u16,
    detail: &'a str,
    instance: &'a str,
}

async fn write_problem_response(
    session: &mut Session,
    status: u16,
    problem_type: &str,
    title: &str,
    detail: &str,
    instance: &str,
    request_id: &str,
) -> Result<()> {
    let payload = ProblemDetails {
        problem_type,
        title,
        status,
        detail,
        instance,
    };
    let body = serde_json::to_vec(&payload).unwrap_or_else(|_| {
        br#"{"type":"about:blank","title":"Internal Server Error","status":500}"#.to_vec()
    });

    let mut header = ResponseHeader::build(status, Some(4))?;
    header.insert_header("Content-Type", "application/problem+json")?;
    header.insert_header("Content-Length", body.len().to_string())?;
    header.insert_header("X-Request-ID", request_id)?;

    session
        .write_response_header(Box::new(header), false)
        .await?;
    session
        .write_response_body(Some(Bytes::from(body)), true)
        .await?;
    Ok(())
}

#[async_trait]
impl ProxyHttp for GatewayProxy {
    type CTX = RequestCtx;

    fn new_ctx(&self) -> Self::CTX {
        let runtime = self.state.load_full();
        let max_body_bytes = runtime.snapshot.global_threat_protection.max_body_bytes;
        Self::CTX {
            request_id: Uuid::new_v4().to_string(),
            runtime,
            client_ip: None,
            body_bytes_received: 0,
            max_body_bytes,
            json_depth_scanner: None,
            matched_route: None,
            path_params: HashMap::new(),
            auth_identity: None,
            selected_upstream: None,
            selected_endpoint: None,
        }
    }

    async fn request_filter(&self, session: &mut Session, ctx: &mut Self::CTX) -> Result<bool> {
        let path = session.req_header().uri.path().to_string();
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
                let (status, problem_type, title, detail) = violation.problem_details();
                session.set_keepalive(None);
                write_problem_response(
                    session,
                    status,
                    problem_type,
                    title,
                    detail,
                    &path,
                    &ctx.request_id,
                )
                .await?;
                return Ok(true);
            }
        }

        if is_json_content_type(content_type_header) {
            ctx.json_depth_scanner = Some(JsonDepthScanner::new(threat_policy.max_json_depth));
        }

        let Some(matched) = ctx.runtime.match_route_http(&method, &path) else {
            write_problem_response(
                session,
                404,
                "https://custom-api-gateway.internal/errors/not-found",
                "Not Found",
                "No matching route found for request method and path",
                &path,
                &ctx.request_id,
            )
            .await?;
            return Ok(true);
        };

        let route = matched.route.clone();
        let path_params = matched.params;

        // Stage 3: Identify & Authorize
        if let Some(auth_policy) = &route.effective_policy.identify_and_authorize {
            match authenticate_request(
                auth_policy,
                &ctx.runtime.snapshot.applications,
                session.req_header(),
                &self.jwks_cache,
            )
            .await
            {
                Ok(identity) => {
                    ctx.auth_identity = Some(identity);
                }
                Err(auth_err) => {
                    let (status, problem_type, title, detail) = auth_err.problem_details();
                    session.set_keepalive(None);
                    write_problem_response(
                        session,
                        status,
                        problem_type,
                        title,
                        detail,
                        &path,
                        &ctx.request_id,
                    )
                    .await?;
                    return Ok(true);
                }
            }
        }

        ctx.matched_route = Some(route);
        ctx.path_params = path_params;
        Ok(false)
    }

    async fn request_body_filter(
        &self,
        _session: &mut Session,
        body: &mut Option<Bytes>,
        _end_of_stream: bool,
        ctx: &mut Self::CTX,
    ) -> Result<()> {
        let Some(chunk) = body.as_ref() else {
            return Ok(());
        };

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

        Ok(())
    }

    async fn upstream_peer(
        &self,
        _session: &mut Session,
        ctx: &mut Self::CTX,
    ) -> Result<Box<HttpPeer>> {
        let route = ctx.matched_route.as_ref().ok_or_else(|| {
            Error::explain(
                ErrorType::InternalError,
                "upstream_peer invoked without matched_route",
            )
        })?;

        let sequence = ctx.runtime.next_lb_sequence(&route.route_id);
        let (peer, target, endpoint) = build_http_peer(route, sequence)?;
        ctx.selected_upstream = Some(target);
        ctx.selected_endpoint = Some(endpoint);
        Ok(peer)
    }

    async fn upstream_request_filter(
        &self,
        _session: &mut Session,
        upstream_request: &mut RequestHeader,
        ctx: &mut Self::CTX,
    ) -> Result<()> {
        if let Some(route) = &ctx.matched_route {
            let strip_prefix = route.effective_policy.routing.strip_prefix.as_deref();
            let base_path = ctx
                .selected_endpoint
                .as_ref()
                .map(|ep| ep.base_path.as_str())
                .unwrap_or("");

            if strip_prefix.is_some() || !base_path.is_empty() {
                let orig_path = upstream_request.uri.path();
                let orig_query = upstream_request.uri.query();
                let rewritten =
                    rewrite_upstream_path(orig_path, orig_query, strip_prefix, base_path);
                let parsed: Uri = rewritten.parse().map_err(|err| {
                    Error::explain(
                        ErrorType::InternalError,
                        format!("failed to build rewritten upstream URI: {err}"),
                    )
                })?;
                upstream_request.set_uri(parsed);
            }
        }

        if let Some(endpoint) = &ctx.selected_endpoint {
            upstream_request.insert_header("Host", &endpoint.host_header)?;
        }
        upstream_request.insert_header("X-Request-ID", &ctx.request_id)?;
        Ok(())
    }

    async fn response_filter(
        &self,
        _session: &mut Session,
        upstream_response: &mut ResponseHeader,
        ctx: &mut Self::CTX,
    ) -> Result<()> {
        upstream_response.insert_header("X-Request-ID", &ctx.request_id)?;
        Ok(())
    }

    async fn fail_to_proxy(
        &self,
        session: &mut Session,
        e: &Error,
        ctx: &mut Self::CTX,
    ) -> FailToProxy {
        let (status, problem_type, title, detail) = match e.etype() {
            ErrorType::ConnectTimedout | ErrorType::ReadTimedout | ErrorType::WriteTimedout => (
                504,
                "https://custom-api-gateway.internal/errors/gateway-timeout",
                "Gateway Timeout",
                "Upstream did not respond within the configured timeout",
            ),
            ErrorType::HTTPStatus(413) => (
                413,
                "https://custom-api-gateway.internal/errors/payload-too-large",
                "Payload Too Large",
                "Request payload exceeds the maximum allowed body size",
            ),
            ErrorType::HTTPStatus(400) => (
                400,
                "https://custom-api-gateway.internal/errors/bad-request",
                "Bad Request",
                "Request rejected by gateway threat protection policy",
            ),
            ErrorType::HTTPStatus(code) => (
                *code,
                "https://custom-api-gateway.internal/errors/upstream-status",
                "Upstream Error",
                "Upstream returned an error status",
            ),
            _ => match e.esource() {
                ErrorSource::Downstream => match e.etype() {
                    ErrorType::WriteError | ErrorType::ReadError | ErrorType::ConnectionClosed => {
                        return FailToProxy {
                            error_code: 0,
                            can_reuse_downstream: false,
                        };
                    }
                    _ => (
                        400,
                        "https://custom-api-gateway.internal/errors/bad-request",
                        "Bad Request",
                        "Malformed downstream request",
                    ),
                },
                ErrorSource::Upstream | ErrorSource::Internal | ErrorSource::Unset => (
                    502,
                    "https://custom-api-gateway.internal/errors/bad-gateway",
                    "Bad Gateway",
                    "Upstream connection or response failure",
                ),
            },
        };

        let instance = session.req_header().uri.path().to_string();
        if let Err(write_err) = write_problem_response(
            session,
            status,
            problem_type,
            title,
            detail,
            &instance,
            &ctx.request_id,
        )
        .await
        {
            warn!(
                request_id = %ctx.request_id,
                error = %write_err,
                "failed to write RFC 7807 error response to downstream"
            );
        }

        FailToProxy {
            error_code: status,
            can_reuse_downstream: false,
        }
    }
}
