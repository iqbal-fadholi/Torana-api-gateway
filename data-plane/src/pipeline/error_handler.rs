use bytes::Bytes;
use pingora::http::ResponseHeader;
use pingora::proxy::{FailToProxy, Session};
use pingora::{Error, ErrorSource, ErrorType, Result};
use serde::Serialize;
use tracing::warn;

const ERROR_TYPE_BASE: &str = "https://custom-api-gateway.internal/errors";

/// RFC 7807 Problem Details JSON payload.
#[derive(Debug, Clone, Serialize)]
pub struct ProblemDetails<'a> {
    #[serde(rename = "type")]
    pub problem_type: &'a str,
    pub title: &'a str,
    pub status: u16,
    pub detail: &'a str,
    pub instance: &'a str,
}

/// Sanitized RFC 7807 error descriptor produced by pipeline stages.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProblemSpec {
    pub status: u16,
    pub problem_type: &'static str,
    pub title: &'static str,
    pub detail: &'static str,
}

impl ProblemSpec {
    /// Constructs a [`ProblemSpec`] for standard gateway HTTP error codes
    /// (`400`, `401`, `403`, `404`, `413`, `429`, `502`, `504`, etc.) using
    /// static, non-leaking descriptions.
    pub fn for_status(status: u16) -> Self {
        match status {
            400 => Self {
                status: 400,
                problem_type: "https://custom-api-gateway.internal/errors/bad-request",
                title: "Bad Request",
                detail: "The request was rejected due to invalid syntax or threat protection rules",
            },
            401 => Self {
                status: 401,
                problem_type: "https://custom-api-gateway.internal/errors/unauthorized",
                title: "Unauthorized",
                detail: "Authentication credentials are missing, invalid, or expired",
            },
            403 => Self {
                status: 403,
                problem_type: "https://custom-api-gateway.internal/errors/forbidden",
                title: "Forbidden",
                detail: "Access to this resource is denied by gateway policy",
            },
            404 => Self {
                status: 404,
                problem_type: "https://custom-api-gateway.internal/errors/not-found",
                title: "Not Found",
                detail: "No matching route found for request method and path",
            },
            413 => Self {
                status: 413,
                problem_type: "https://custom-api-gateway.internal/errors/payload-too-large",
                title: "Payload Too Large",
                detail: "Request payload exceeds the maximum allowed body size",
            },
            429 => Self {
                status: 429,
                problem_type: "https://custom-api-gateway.internal/errors/rate-limit-exceeded",
                title: "Too Many Requests",
                detail: "Request rate limit or plan quota has been exceeded",
            },
            504 => Self {
                status: 504,
                problem_type: "https://custom-api-gateway.internal/errors/gateway-timeout",
                title: "Gateway Timeout",
                detail: "Upstream did not respond within the configured timeout",
            },
            500..=599 => Self {
                status: 502,
                problem_type: "https://custom-api-gateway.internal/errors/bad-gateway",
                title: "Bad Gateway",
                detail: "Upstream connection or response failure",
            },
            other => Self {
                status: other,
                problem_type: ERROR_TYPE_BASE,
                title: "Gateway Error",
                detail: "The request could not be completed",
            },
        }
    }

    /// Maps an internal Pingora [`Error`] into a sanitized [`ProblemSpec`], or
    /// returns `None` when the downstream socket is already closed.
    pub fn from_pingora_error(err: &Error) -> Option<Self> {
        match err.etype() {
            ErrorType::ConnectTimedout | ErrorType::ReadTimedout | ErrorType::WriteTimedout => {
                Some(Self::for_status(504))
            }
            ErrorType::HTTPStatus(code) => Some(Self::for_status(*code)),
            _ => match err.esource() {
                ErrorSource::Downstream => match err.etype() {
                    ErrorType::WriteError | ErrorType::ReadError | ErrorType::ConnectionClosed => {
                        None
                    }
                    _ => Some(Self::for_status(400)),
                },
                ErrorSource::Upstream | ErrorSource::Internal | ErrorSource::Unset => {
                    Some(Self::for_status(502))
                }
            },
        }
    }
}

/// Strips internal upstream headers (`Server`, `X-Powered-By`, etc.) and
/// injects `X-Request-ID` onto downstream responses.
pub fn sanitize_response_headers(
    response: &mut ResponseHeader,
    request_id: &str,
    strip_internal_headers: bool,
) -> Result<()> {
    if strip_internal_headers {
        response.remove_header("server");
        response.remove_header("x-powered-by");
        response.remove_header("x-aspnet-version");
        response.remove_header("x-aspnetmvc-version");
    }
    response.insert_header("X-Request-ID", request_id)?;
    Ok(())
}

/// Writes an RFC 7807 `application/problem+json` response with `X-Request-ID`
/// and zero internal leakage to the downstream client.
pub async fn write_problem_response(
    session: &mut Session,
    spec: ProblemSpec,
    instance: &str,
    request_id: &str,
) -> Result<()> {
    write_problem_response_with_headers(session, spec, instance, request_id, &[]).await
}

/// Writes an RFC 7807 `application/problem+json` response with optional extra
/// headers (e.g. `Retry-After` and `X-RateLimit-Remaining` on 429).
pub async fn write_problem_response_with_headers(
    session: &mut Session,
    spec: ProblemSpec,
    instance: &str,
    request_id: &str,
    extra_headers: &[(&str, &str)],
) -> Result<()> {
    let payload = ProblemDetails {
        problem_type: spec.problem_type,
        title: spec.title,
        status: spec.status,
        detail: spec.detail,
        instance,
    };
    let body = serde_json::to_vec(&payload).unwrap_or_else(|_| {
        br#"{"type":"about:blank","title":"Internal Server Error","status":500,"detail":"Internal error","instance":"/"}"#.to_vec()
    });

    let mut header = ResponseHeader::build(spec.status, Some(4 + extra_headers.len()))?;
    header.insert_header("Content-Type", "application/problem+json")?;
    header.insert_header("Content-Length", body.len().to_string())?;
    header.insert_header("X-Request-ID", request_id)?;
    header.insert_header("Cache-Control", "no-store")?;
    for &(name, value) in extra_headers {
        header.insert_header(name.to_string(), value)?;
    }

    session
        .write_response_header(Box::new(header), false)
        .await?;
    session
        .write_response_body(Some(Bytes::from(body)), true)
        .await?;
    Ok(())
}

/// Stage 8 `fail_to_proxy` handler: normalizes all gateway/upstream failures
/// into RFC 7807 JSON without exposing stack traces or internal upstream IPs.
pub async fn handle_fail_to_proxy(
    session: &mut Session,
    err: &Error,
    request_id: &str,
) -> FailToProxy {
    let Some(spec) = ProblemSpec::from_pingora_error(err) else {
        return FailToProxy {
            error_code: 0,
            can_reuse_downstream: false,
        };
    };

    let instance = session.req_header().uri.path().to_string();
    if let Err(write_err) = write_problem_response(session, spec, &instance, request_id).await {
        warn!(
            request_id = %request_id,
            error = %write_err,
            "failed to write RFC 7807 error response to downstream"
        );
    }

    FailToProxy {
        error_code: spec.status,
        can_reuse_downstream: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        ApplicationConfig, AuthMethod, ConfigSnapshot, EffectivePolicy, ErrorFormat,
        ErrorHandlingPolicy, GlobalThreatProtection, HttpMethod, IdentifyAndAuthorizePolicy,
        LookupMode, MockConfig, RouteSpec, RoutingPolicy, RoutingStrategy, TransportPolicy,
        UpstreamTarget,
    };
    use crate::pipeline::auth::hash_api_key;
    use crate::pipeline::GatewayProxy;
    use pingora::protocols::http::ServerSession;
    use pingora::protocols::l4::stream::Stream as L4Stream;
    use pingora::proxy::http_proxy;
    use pingora::server::configuration::ServerConf;
    use serde_json::Value;
    use std::collections::HashMap;
    use std::net::SocketAddr;
    use std::sync::Arc;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::watch;

    fn make_route(
        route_id: &str,
        method: HttpMethod,
        path_pattern: &str,
        upstream_url: &str,
        read_timeout_ms: u64,
        auth: Option<IdentifyAndAuthorizePolicy>,
    ) -> RouteSpec {
        RouteSpec {
            route_id: route_id.to_string(),
            api_id: "api_m3_v1".to_string(),
            protocol: None,
            method,
            path_pattern: path_pattern.to_string(),
            mock: MockConfig {
                enabled: false,
                status_code: None,
                headers: None,
                body: None,
            },
            effective_policy: EffectivePolicy {
                transport: TransportPolicy {
                    require_https: false,
                    on_plain_http: None,
                },
                identify_and_authorize: auth,
                request_processing: None,
                routing: RoutingPolicy {
                    strategy: RoutingStrategy::StraightThrough,
                    algorithm: None,
                    connect_timeout_ms: 500,
                    read_timeout_ms,
                    strip_prefix: None,
                    path_rewrite: None,
                    conditions: None,
                    outbound_auth: None,
                    retry: None,
                    circuit_breaker: None,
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
                },
            },
        }
    }

    async fn spawn_custom_upstream(
        status_line: &'static str,
        body: &'static str,
        delay: Duration,
    ) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind upstream");
        let addr = listener.local_addr().expect("upstream addr");

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    if !delay.is_zero() {
                        tokio::time::sleep(delay).await;
                    }
                    let resp = format!(
                        "HTTP/1.1 {status_line}\r\nServer: internal-express-node\r\nX-Powered-By: secret-framework\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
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

    async fn get_unused_local_port() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind ephemeral");
        listener.local_addr().expect("local_addr").port()
    }

    async fn spawn_proxy(snapshot: ConfigSnapshot) -> (SocketAddr, watch::Sender<bool>) {
        let state = GatewayRuntimeState::from_snapshot(snapshot).expect("valid snapshot");
        let shared = new_shared_state(state);
        let conf = Arc::new(ServerConf::default());
        let proxy = Arc::new(http_proxy(&conf, GatewayProxy::new(shared)));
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

    fn assert_rfc7807_response(
        head: &str,
        body: &str,
        expected_status: u16,
        expected_instance: &str,
    ) {
        let lower_head = head.to_ascii_lowercase();
        assert!(
            lower_head.contains("content-type: application/problem+json"),
            "missing application/problem+json in headers: {head}"
        );
        assert!(
            lower_head.contains("x-request-id:"),
            "missing X-Request-ID in headers: {head}"
        );
        assert!(
            !lower_head.contains("\nserver:") && !lower_head.starts_with("server:"),
            "internal Server header leaked: {head}"
        );
        assert!(
            !lower_head.contains("x-powered-by:"),
            "internal X-Powered-By header leaked: {head}"
        );

        let parsed: Value = serde_json::from_str(body).expect("RFC 7807 valid JSON");
        assert!(parsed.get("type").and_then(Value::as_str).is_some());
        assert!(parsed.get("title").and_then(Value::as_str).is_some());
        assert_eq!(
            parsed.get("status").and_then(Value::as_u64),
            Some(u64::from(expected_status))
        );
        assert!(parsed.get("detail").and_then(Value::as_str).is_some());
        assert_eq!(
            parsed.get("instance").and_then(Value::as_str),
            Some(expected_instance)
        );
    }

    #[test]
    fn maps_all_required_status_codes_without_leakage() {
        for status in [401_u16, 403, 404, 413, 429, 502, 504] {
            let spec = ProblemSpec::for_status(status);
            assert_eq!(spec.status, status);
            assert!(spec.problem_type.starts_with(ERROR_TYPE_BASE));
            assert!(!spec.title.is_empty());
            assert!(!spec.detail.is_empty());
        }

        // Upstream 500 internal error maps to sanitized 502
        let masked_500 = ProblemSpec::from_pingora_error(&Error::explain(
            ErrorType::HTTPStatus(500),
            "at src/db.rs:42 internal ip 10.20.30.40:5432",
        ))
        .expect("mapped");
        assert_eq!(masked_500.status, 502);
        assert!(!masked_500.detail.contains("10.20.30.40"));
        assert!(!masked_500.detail.contains("src/db.rs"));
    }

    #[tokio::test]
    async fn strips_internal_headers_and_masks_dead_and_leaking_upstreams_as_rfc7807() {
        let ok_addr = spawn_custom_upstream("200 OK", r#"{"hello":"world"}"#, Duration::ZERO).await;
        let leaking_500_addr = spawn_custom_upstream(
            "500 Internal Server Error",
            r#"{"error":"NullPointerException at 10.24.0.8:8080\n    at Service.handle(Service.java:99)"}"#,
            Duration::ZERO,
        )
        .await;
        let slow_addr =
            spawn_custom_upstream("200 OK", r#"{"slow":true}"#, Duration::from_millis(300)).await;
        let dead_port = get_unused_local_port().await;

        let mut applications = HashMap::new();
        applications.insert(
            "app_1".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("good-key")],
                plan_rate_limit_rpm: None,
                plan_monthly_quota: None,
            },
        );

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "e".repeat(64)),
            generated_at: "2026-12-04T22:35:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection {
                trust_x_forwarded_for: true,
                max_body_bytes: 1024,
                max_json_depth: 8,
                global_rps_limit: 5000,
                ip_denylist: vec!["203.0.113.99".to_string()],
            },
            routes: vec![
                make_route(
                    "rt_ok",
                    HttpMethod::Get,
                    "/v1/ok",
                    &format!("http://{ok_addr}"),
                    2000,
                    Some(IdentifyAndAuthorizePolicy {
                        methods: vec![AuthMethod::ApiKey],
                        lookup_mode: LookupMode::RegisteredApps,
                        api_key_header: Some("X-API-Key".to_string()),
                        jwks_uri: None,
                        jwt_issuer: None,
                        jwt_audience: None,
                        allowed_app_ids: vec!["app_1".to_string()],
                        ..Default::default()
                    }),
                ),
                make_route(
                    "rt_dead",
                    HttpMethod::Get,
                    "/v1/dead",
                    &format!("http://127.0.0.1:{dead_port}"),
                    2000,
                    None,
                ),
                make_route(
                    "rt_leak500",
                    HttpMethod::Get,
                    "/v1/leak500",
                    &format!("http://{leaking_500_addr}"),
                    2000,
                    None,
                ),
                make_route(
                    "rt_timeout",
                    HttpMethod::Get,
                    "/v1/timeout",
                    &format!("http://{slow_addr}"),
                    100,
                    None,
                ),
            ],
            applications,
        };

        let (proxy_addr, shutdown_tx) = spawn_proxy(snapshot).await;

        // 1) Normal 200: Server and X-Powered-By stripped, X-Request-ID added
        let (s_ok, h_ok, b_ok) = send_raw(
            proxy_addr,
            "GET /v1/ok HTTP/1.1\r\nHost: localhost\r\nX-API-Key: good-key\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_ok, 200);
        assert!(b_ok.contains(r#""hello":"world""#));
        let lower_h_ok = h_ok.to_ascii_lowercase();
        assert!(!lower_h_ok.contains("server:"));
        assert!(!lower_h_ok.contains("x-powered-by:"));
        assert!(lower_h_ok.contains("x-request-id:"));

        // 2) 401 Unauthorized (missing key)
        let (s_401, h_401, b_401) = send_raw(
            proxy_addr,
            "GET /v1/ok HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_401, 401);
        assert_rfc7807_response(&h_401, &b_401, 401, "/v1/ok");

        // 3) 403 Forbidden (denied IP)
        let (s_403, h_403, b_403) = send_raw(
            proxy_addr,
            "GET /v1/ok HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 203.0.113.99\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_403, 403);
        assert_rfc7807_response(&h_403, &b_403, 403, "/v1/ok");

        // 4) 404 Not Found
        let (s_404, h_404, b_404) = send_raw(
            proxy_addr,
            "GET /v1/nope HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_404, 404);
        assert_rfc7807_response(&h_404, &b_404, 404, "/v1/nope");

        // 5) 413 Payload Too Large
        let (s_413, h_413, b_413) = send_raw(
            proxy_addr,
            "POST /v1/ok HTTP/1.1\r\nHost: localhost\r\nContent-Length: 4096\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_413, 413);
        assert_rfc7807_response(&h_413, &b_413, 413, "/v1/ok");

        // 6) 502 Bad Gateway (dead upstream -> zero IP/port leakage)
        let (s_dead, h_dead, b_dead) = send_raw(
            proxy_addr,
            "GET /v1/dead HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_dead, 502);
        assert_rfc7807_response(&h_dead, &b_dead, 502, "/v1/dead");
        assert!(!b_dead.contains(&dead_port.to_string()));
        assert!(!b_dead.contains("127.0.0.1"));

        // 7) Upstream 500 with stack trace & internal IP -> masked as 502 RFC 7807 without stack trace
        let (s_leak, h_leak, b_leak) = send_raw(
            proxy_addr,
            "GET /v1/leak500 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_leak, 502);
        assert_rfc7807_response(&h_leak, &b_leak, 502, "/v1/leak500");
        assert!(!b_leak.contains("NullPointerException"));
        assert!(!b_leak.contains("10.24.0.8"));
        assert!(!b_leak.contains("Service.java"));

        // 8) 504 Gateway Timeout
        let (s_504, h_504, b_504) = send_raw(
            proxy_addr,
            "GET /v1/timeout HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_504, 504);
        assert_rfc7807_response(&h_504, &b_504, 504, "/v1/timeout");

        let _ = shutdown_tx.send(true);
    }
}
