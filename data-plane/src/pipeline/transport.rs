use crate::config::{PlainHttpAction, TransportPolicy};
use crate::pipeline::error_handler::{write_problem_response, ProblemSpec};
use http::Uri;
use pingora::http::ResponseHeader;
use pingora::proxy::Session;
use pingora::Result;
use std::borrow::Cow;

/// Returns the sanitized RFC 7807 [`ProblemSpec`] used when plain HTTP traffic
/// is rejected on a route that requires HTTPS.
pub fn https_required_problem() -> ProblemSpec {
    ProblemSpec {
        status: 403,
        problem_type: Cow::Borrowed("https://custom-api-gateway.internal/errors/https-required"),
        title: Cow::Borrowed("Forbidden"),
        detail: Cow::Borrowed("HTTPS is required to access this route"),
    }
}

/// Pure helper determining whether the incoming request satisfies HTTPS
/// transport requirements.
///
/// Accepts a native TLS connection (`is_tls == true`), or an
/// `X-Forwarded-Proto: https` header (left-most proxy token, case-insensitive)
/// when `trust_x_forwarded_for == true`.
pub fn is_https_transport(
    is_tls: bool,
    trust_x_forwarded_for: bool,
    x_forwarded_proto: Option<&str>,
) -> bool {
    if is_tls {
        return true;
    }

    if trust_x_forwarded_for {
        if let Some(raw_xfp) = x_forwarded_proto {
            return raw_xfp
                .split(',')
                .next()
                .is_some_and(|proto| proto.trim().eq_ignore_ascii_case("https"));
        }
    }

    false
}

/// Checks whether the Pingora [`Session`] arrived over TLS or a trusted
/// `X-Forwarded-Proto: https` header.
pub fn is_request_https(session: &Session, trust_x_forwarded_for: bool) -> bool {
    let is_tls = session
        .digest()
        .and_then(|d| d.ssl_digest.as_ref())
        .is_some();
    let x_forwarded_proto = session
        .req_header()
        .headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok());
    is_https_transport(is_tls, trust_x_forwarded_for, x_forwarded_proto)
}

/// Extracts a safe `https://` redirect target from the request `Host` header
/// (or URI authority) and `path_and_query`.
pub fn extract_redirect_location(
    host_header: Option<&str>,
    uri: &Uri,
    path_and_query: &str,
) -> Option<String> {
    let host = host_header
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| uri.authority().map(|a| a.as_str()))?;

    let is_safe_host = !host.is_empty()
        && host.bytes().all(|b| {
            !b.is_ascii_control()
                && !b.is_ascii_whitespace()
                && b != b'/'
                && b != b'\\'
                && b != b'@'
        });
    if !is_safe_host {
        return None;
    }

    let suffix = if path_and_query.starts_with('/') {
        path_and_query
    } else {
        "/"
    };

    Some(format!("https://{host}{suffix}"))
}

/// Enforces Stage 2 Transport (`require_https`) on a matched route.
///
/// Returns `Ok(Some(status))` when the request was terminated (403 RFC 7807 or
/// 308 redirect), or `Ok(None)` when the request may proceed.
/// Evaluates Stage 2 Transport enforcement and applies `problem_override`
/// (resolved against Stage 8 `custom_responses`) when terminating with `403`.
pub async fn enforce_transport_with_problem(
    session: &mut Session,
    policy: &TransportPolicy,
    trust_x_forwarded_for: bool,
    path: &str,
    path_and_query: &str,
    request_id: &str,
    problem_override: Option<ProblemSpec>,
) -> Result<Option<u16>> {
    if !policy.require_https || is_request_https(session, trust_x_forwarded_for) {
        return Ok(None);
    }

    if policy.plain_http_action() == PlainHttpAction::Redirect308 {
        let location = {
            let req = session.req_header();
            let host = req.headers.get("host").and_then(|v| v.to_str().ok());
            extract_redirect_location(host, &req.uri, path_and_query)
        };

        if let Some(target_url) = location {
            let mut header = ResponseHeader::build(308, Some(4))?;
            header.insert_header("Location", target_url)?;
            header.insert_header("Content-Length", "0")?;
            header.insert_header("X-Request-ID", request_id)?;
            header.insert_header("Cache-Control", "no-store")?;

            session.set_keepalive(None);
            session
                .write_response_header(Box::new(header), false)
                .await?;
            session.write_response_body(None, true).await?;
            return Ok(Some(308));
        }
    }

    session.set_keepalive(None);
    let spec = problem_override.unwrap_or_else(https_required_problem);
    write_problem_response(session, spec, path, request_id).await?;
    Ok(Some(403))
}

pub async fn enforce_transport(
    session: &mut Session,
    policy: &TransportPolicy,
    trust_x_forwarded_for: bool,
    path: &str,
    path_and_query: &str,
    request_id: &str,
) -> Result<Option<u16>> {
    enforce_transport_with_problem(
        session,
        policy,
        trust_x_forwarded_for,
        path,
        path_and_query,
        request_id,
        None,
    )
    .await
}

#[cfg(test)]
mod transport_and_global_rps {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        ConfigSnapshot, EffectivePolicy, ErrorFormat, ErrorHandlingPolicy, GlobalThreatProtection,
        HttpMethod, MockConfig, RouteSpec, RoutingPolicy, RoutingStrategy, UpstreamTarget,
    };
    use crate::pipeline::GatewayProxy;
    use pingora::protocols::http::ServerSession;
    use pingora::protocols::l4::stream::Stream as L4Stream;
    use pingora::proxy::http_proxy;
    use pingora::server::configuration::ServerConf;
    use serde_json::Value;
    use std::collections::HashMap;
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::watch;
    use uuid::Uuid;

    async fn spawn_ok_upstream() -> (SocketAddr, Arc<AtomicUsize>) {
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
                    hits_req.fetch_add(1, Ordering::SeqCst);
                    let body = r#"{"ok":true}"#;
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

        (addr, hits)
    }

    fn make_snapshot(
        upstream_url: &str,
        trust_x_forwarded_for: bool,
        global_rps_limit: u64,
        transport: TransportPolicy,
    ) -> ConfigSnapshot {
        ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "e".repeat(64)),
            generated_at: "2026-12-05T11:00:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection {
                trust_x_forwarded_for,
                max_body_bytes: 1_048_576,
                max_json_depth: 16,
                global_rps_limit,
                ip_denylist: vec![],
                ip_allowlist: Vec::new(),
            },
            routes: vec![RouteSpec {
                route_id: "rt_secure".to_string(),
                api_id: "api_secure_v1".to_string(),
                protocol: None,
                method: HttpMethod::Get,
                path_pattern: "/v1/orders".to_string(),
                mock: MockConfig {
                    enabled: false,
                    status_code: None,
                    headers: None,
                    body: None,
                    rules: None,
                },
                effective_policy: EffectivePolicy {
                    threat_protection: None,
                    transport,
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
        }
    }

    async fn spawn_proxy_with_prefix(
        snapshot: ConfigSnapshot,
        redis_prefix: String,
    ) -> (SocketAddr, watch::Sender<bool>) {
        let state = GatewayRuntimeState::from_snapshot(snapshot).expect("valid snapshot");
        let shared = new_shared_state(state);
        let conf = Arc::new(ServerConf::default());
        let redis_url =
            std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6379".to_string());
        let proxy = Arc::new(http_proxy(
            &conf,
            GatewayProxy::with_redis(shared, redis_url, redis_prefix),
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

    async fn send_raw(addr: SocketAddr, req: &str) -> (String, String) {
        let mut stream = tokio::net::TcpStream::connect(addr)
            .await
            .expect("connect proxy");
        stream.write_all(req.as_bytes()).await.expect("write");
        let mut resp = Vec::new();
        stream.read_to_end(&mut resp).await.expect("read");
        let raw = String::from_utf8_lossy(&resp).into_owned();
        let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
        (head.to_string(), body.to_string())
    }

    #[test]
    fn unit_is_https_transport_and_redirect_location() {
        assert!(is_https_transport(true, false, None));
        assert!(is_https_transport(true, false, Some("http")));
        assert!(is_https_transport(false, true, Some("https")));
        assert!(is_https_transport(false, true, Some("HTTPS, http")));
        assert!(!is_https_transport(false, false, Some("https")));
        assert!(!is_https_transport(false, true, Some("http")));
        assert!(!is_https_transport(false, true, None));

        let uri: Uri = "/v1/orders?page=2".parse().expect("valid uri");
        assert_eq!(
            extract_redirect_location(Some("api.example.com:8443"), &uri, "/v1/orders?page=2")
                .as_deref(),
            Some("https://api.example.com:8443/v1/orders?page=2")
        );
        assert_eq!(
            extract_redirect_location(Some("evil.com\r\nX-Injected: 1"), &uri, "/v1/orders"),
            None
        );
        assert_eq!(extract_redirect_location(None, &uri, "/v1/orders"), None);
    }

    #[tokio::test]
    async fn transport_require_https_rejects_403_and_redirects_308() {
        let (upstream_addr, hits) = spawn_ok_upstream().await;
        let upstream_url = format!("http://{upstream_addr}");

        // Mode 1: default / REJECT_403 rejects plain HTTP with 403 RFC 7807
        let snap_reject = make_snapshot(
            &upstream_url,
            true,
            5000,
            TransportPolicy {
                require_https: true,
                on_plain_http: None,
            },
        );
        let (proxy_reject, _stop1) =
            spawn_proxy_with_prefix(snap_reject, format!("gw-t-{}", Uuid::new_v4())).await;

        let (head, body) = send_raw(
            proxy_reject,
            "GET /v1/orders HTTP/1.1\r\nHost: api.example.com\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(head.starts_with("HTTP/1.1 403 Forbidden"), "head: {head}");
        assert!(head
            .to_ascii_lowercase()
            .contains("application/problem+json"));
        assert!(head.to_ascii_lowercase().contains("x-request-id:"));
        let json: Value = serde_json::from_str(&body).expect("rfc7807 body");
        assert_eq!(json["status"], 403);
        assert_eq!(
            json["type"],
            "https://custom-api-gateway.internal/errors/https-required"
        );
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // Mode 1 + X-Forwarded-Proto: https succeeds when trust_x_forwarded_for=true
        let (head_xfp, body_xfp) = send_raw(
            proxy_reject,
            "GET /v1/orders HTTP/1.1\r\nHost: api.example.com\r\nX-Forwarded-Proto: https\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(head_xfp.starts_with("HTTP/1.1 200 OK"), "head: {head_xfp}");
        assert_eq!(body_xfp, r#"{"ok":true}"#);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // Mode 2: untrusted X-Forwarded-Proto: https when trust_x_forwarded_for=false -> 403
        let snap_untrusted = make_snapshot(
            &upstream_url,
            false,
            5000,
            TransportPolicy {
                require_https: true,
                on_plain_http: Some(PlainHttpAction::Reject403),
            },
        );
        let (proxy_untrusted, _stop2) =
            spawn_proxy_with_prefix(snap_untrusted, format!("gw-t-{}", Uuid::new_v4())).await;
        let (head_untrusted, _) = send_raw(
            proxy_untrusted,
            "GET /v1/orders HTTP/1.1\r\nHost: api.example.com\r\nX-Forwarded-Proto: https\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(
            head_untrusted.starts_with("HTTP/1.1 403 Forbidden"),
            "untrusted XFF must reject X-Forwarded-Proto: {head_untrusted}"
        );
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // Mode 3: REDIRECT_308 returns 308 Permanent Redirect + Location https://...
        let snap_redirect = make_snapshot(
            &upstream_url,
            true,
            5000,
            TransportPolicy {
                require_https: true,
                on_plain_http: Some(PlainHttpAction::Redirect308),
            },
        );
        let (proxy_redirect, _stop3) =
            spawn_proxy_with_prefix(snap_redirect, format!("gw-t-{}", Uuid::new_v4())).await;
        let (head_redir, _) = send_raw(
            proxy_redirect,
            "GET /v1/orders?env=prod HTTP/1.1\r\nHost: api.example.com\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(
            head_redir.starts_with("HTTP/1.1 308 Permanent Redirect"),
            "expected 308: {head_redir}"
        );
        assert!(
            head_redir
                .to_ascii_lowercase()
                .contains("location: https://api.example.com/v1/orders?env=prod"),
            "missing https Location header: {head_redir}"
        );
        assert!(head_redir.to_ascii_lowercase().contains("x-request-id:"));
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn global_rps_limit_enforced_atomically_in_redis_before_route_lookup() {
        let (upstream_addr, hits) = spawn_ok_upstream().await;
        let upstream_url = format!("http://{upstream_addr}");

        let snapshot = make_snapshot(
            &upstream_url,
            false,
            2,
            TransportPolicy {
                require_https: false,
                on_plain_http: None,
            },
        );
        let prefix = format!("gw-global-rps-{}", Uuid::new_v4());
        let (proxy_addr, _stop) = spawn_proxy_with_prefix(snapshot, prefix).await;

        // Request 1: matched route -> 200 OK
        let (head1, _) = send_raw(
            proxy_addr,
            "GET /v1/orders HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(head1.starts_with("HTTP/1.1 200 OK"), "req 1: {head1}");

        // Request 2: unmatched route -> 404 Not Found (consumes 2nd global token!)
        let (head2, _) = send_raw(
            proxy_addr,
            "GET /does-not-exist HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(
            head2.starts_with("HTTP/1.1 404 Not Found"),
            "req 2 should reach route lookup and return 404: {head2}"
        );

        // Request 3: even to an unmatched path, global RPS limit runs BEFORE route lookup -> 429
        let (head3, body3) = send_raw(
            proxy_addr,
            "GET /still-unmatched HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(
            head3.starts_with("HTTP/1.1 429 Too Many Requests"),
            "req 3 should be blocked before route lookup with 429: {head3}"
        );
        assert!(head3.to_ascii_lowercase().contains("retry-after:"));
        assert!(head3
            .to_ascii_lowercase()
            .contains("x-ratelimit-remaining: 0"));
        assert!(head3
            .to_ascii_lowercase()
            .contains("application/problem+json"));
        let json3: Value = serde_json::from_str(&body3).expect("429 problem json");
        assert_eq!(json3["status"], 429);
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }
}
