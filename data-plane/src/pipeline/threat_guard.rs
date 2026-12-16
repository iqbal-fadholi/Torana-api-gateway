use crate::config::GlobalThreatProtection;
use crate::pipeline::error_handler::ProblemSpec;
use std::borrow::Cow;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

/// Reason a request was rejected by Stage 1 Threat Protection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ThreatViolation {
    DeniedIp { client_ip: IpAddr },
    IpNotWhitelisted { client_ip: Option<IpAddr> },
    InvalidContentLength,
    PayloadTooLarge { size_bytes: usize, max_bytes: usize },
    JsonDepthExceeded { max_depth: usize },
}

impl ThreatViolation {
    /// Maps this Stage 1 violation to a sanitized Stage 8 [`ProblemSpec`].
    pub fn problem_spec(&self) -> ProblemSpec {
        match self {
            Self::DeniedIp { .. } => ProblemSpec {
                status: 403,
                problem_type: Cow::Borrowed("https://custom-api-gateway.internal/errors/ip-denied"),
                title: Cow::Borrowed("Forbidden"),
                detail: Cow::Borrowed(
                    "Client IP address is denied by gateway threat protection policy",
                ),
            },
            Self::IpNotWhitelisted { .. } => ProblemSpec {
                status: 403,
                problem_type: Cow::Borrowed(
                    "https://custom-api-gateway.internal/errors/ip-not-allowed",
                ),
                title: Cow::Borrowed("Forbidden"),
                detail: Cow::Borrowed("Client IP address is not in the gateway IP allowlist"),
            },
            Self::InvalidContentLength => ProblemSpec {
                status: 400,
                problem_type: Cow::Borrowed(
                    "https://custom-api-gateway.internal/errors/invalid-content-length",
                ),
                title: Cow::Borrowed("Bad Request"),
                detail: Cow::Borrowed("Invalid Content-Length header"),
            },
            Self::PayloadTooLarge { .. } => ProblemSpec::for_status(413),
            Self::JsonDepthExceeded { .. } => ProblemSpec {
                status: 400,
                problem_type: Cow::Borrowed(
                    "https://custom-api-gateway.internal/errors/json-depth-exceeded",
                ),
                title: Cow::Borrowed("Bad Request"),
                detail: Cow::Borrowed("JSON payload exceeds the maximum allowed nesting depth"),
            },
        }
    }
}

/// Resolves the effective client IP address.
///
/// When `trust_x_forwarded_for` is `true`, the left-most valid IP in
/// `X-Forwarded-For` is used; otherwise `X-Forwarded-For` is ignored and the
/// peer socket IP is returned.
pub fn resolve_client_ip(
    trust_x_forwarded_for: bool,
    xff_header: Option<&str>,
    peer_addr: Option<&SocketAddr>,
) -> Option<IpAddr> {
    if trust_x_forwarded_for {
        if let Some(raw_xff) = xff_header {
            for candidate in raw_xff.split(',') {
                if let Some(ip) = parse_ip_token(candidate) {
                    return Some(normalize_ip(ip));
                }
            }
        }
    }

    peer_addr.map(|addr| normalize_ip(addr.ip()))
}

fn parse_ip_token(raw: &str) -> Option<IpAddr> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return Some(ip);
    }
    if let Ok(sock) = trimmed.parse::<SocketAddr>() {
        return Some(sock.ip());
    }
    None
}

fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => IpAddr::V6(v6),
        },
        IpAddr::V4(v4) => IpAddr::V4(v4),
    }
}

/// Checks whether `client_ip` matches any exact IP or CIDR range in `cidrs`.
pub fn is_ip_in_cidrs(client_ip: IpAddr, cidrs: &[String]) -> bool {
    let normalized = normalize_ip(client_ip);
    cidrs.iter().any(|entry| ip_matches_rule(normalized, entry))
}

/// Checks whether `client_ip` matches any exact IP or CIDR range in `denylist`.
pub fn is_ip_denied(client_ip: IpAddr, denylist: &[String]) -> bool {
    is_ip_in_cidrs(client_ip, denylist)
}

fn ip_matches_rule(client_ip: IpAddr, rule: &str) -> bool {
    let trimmed = rule.trim();
    if trimmed.is_empty() {
        return false;
    }

    if let Some((net_str, prefix_str)) = trimmed.split_once('/') {
        let Ok(net_ip) = net_str.trim().parse::<IpAddr>() else {
            return false;
        };
        let Ok(prefix) = prefix_str.trim().parse::<u8>() else {
            return false;
        };
        return cidr_contains(normalize_ip(net_ip), prefix, client_ip);
    }

    match trimmed.parse::<IpAddr>() {
        Ok(rule_ip) => normalize_ip(rule_ip) == client_ip,
        Err(_) => false,
    }
}

fn cidr_contains(network: IpAddr, prefix_len: u8, target: IpAddr) -> bool {
    match (network, target) {
        (IpAddr::V4(net_v4), IpAddr::V4(target_v4)) => {
            ipv4_cidr_contains(net_v4, prefix_len, target_v4)
        }
        (IpAddr::V6(net_v6), IpAddr::V6(target_v6)) => {
            ipv6_cidr_contains(net_v6, prefix_len, target_v6)
        }
        _ => false,
    }
}

fn ipv4_cidr_contains(net: Ipv4Addr, prefix_len: u8, target: Ipv4Addr) -> bool {
    if prefix_len > 32 {
        return false;
    }
    if prefix_len == 0 {
        return true;
    }
    let mask = u32::MAX
        .checked_shl(u32::from(32 - prefix_len))
        .unwrap_or(0);
    (u32::from(net) & mask) == (u32::from(target) & mask)
}

fn ipv6_cidr_contains(net: Ipv6Addr, prefix_len: u8, target: Ipv6Addr) -> bool {
    if prefix_len > 128 {
        return false;
    }
    if prefix_len == 0 {
        return true;
    }
    let mask = u128::MAX
        .checked_shl(u32::from(128 - prefix_len))
        .unwrap_or(0);
    (u128::from(net) & mask) == (u128::from(target) & mask)
}

/// Parses an optional `Content-Length` header value.
pub fn parse_content_length(header_val: Option<&str>) -> Result<Option<usize>, ThreatViolation> {
    let Some(raw) = header_val else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ThreatViolation::InvalidContentLength);
    }
    trimmed
        .parse::<usize>()
        .map(Some)
        .map_err(|_| ThreatViolation::InvalidContentLength)
}

/// Returns `true` if `Content-Type` indicates a JSON payload.
pub fn is_json_content_type(header_val: Option<&str>) -> bool {
    let Some(raw) = header_val else {
        return false;
    };
    let media_type = raw.split(';').next().unwrap_or("").trim();
    media_type.eq_ignore_ascii_case("application/json")
        || media_type.to_ascii_lowercase().ends_with("+json")
}

/// Evaluates Stage 1 Threat Protection rules that can be decided from request
/// headers and peer address before reading the request body or routing.
pub fn check_request_headers(
    policy: &GlobalThreatProtection,
    xff_header: Option<&str>,
    peer_addr: Option<&SocketAddr>,
    content_length_header: Option<&str>,
) -> Result<Option<IpAddr>, ThreatViolation> {
    let client_ip = resolve_client_ip(policy.trust_x_forwarded_for, xff_header, peer_addr);
    if let Some(ip) = client_ip {
        if is_ip_denied(ip, &policy.ip_denylist) {
            return Err(ThreatViolation::DeniedIp { client_ip: ip });
        }
    }
    if !policy.ip_allowlist.is_empty() {
        let allowed = client_ip.is_some_and(|ip| is_ip_in_cidrs(ip, &policy.ip_allowlist));
        if !allowed {
            return Err(ThreatViolation::IpNotWhitelisted { client_ip });
        }
    }

    if let Some(len) = parse_content_length(content_length_header)? {
        if len > policy.max_body_bytes {
            return Err(ThreatViolation::PayloadTooLarge {
                size_bytes: len,
                max_bytes: policy.max_body_bytes,
            });
        }
    }

    Ok(client_ip)
}

/// Streaming JSON nesting depth tracker that safely handles string literals and
/// escape sequences across chunk boundaries.
#[derive(Debug, Clone)]
pub struct JsonDepthScanner {
    max_depth: usize,
    current_depth: usize,
    in_string: bool,
    escaped: bool,
}

impl JsonDepthScanner {
    /// Creates a new scanner enforcing `max_depth`.
    pub fn new(max_depth: usize) -> Self {
        Self {
            max_depth,
            current_depth: 0,
            in_string: false,
            escaped: false,
        }
    }

    /// Scans a body chunk and returns `Err(ThreatViolation::JsonDepthExceeded)`
    /// as soon as nesting depth exceeds `max_depth`.
    pub fn feed(&mut self, bytes: &[u8]) -> Result<(), ThreatViolation> {
        for &byte in bytes {
            if self.in_string {
                if self.escaped {
                    self.escaped = false;
                } else if byte == b'\\' {
                    self.escaped = true;
                } else if byte == b'"' {
                    self.in_string = false;
                }
                continue;
            }

            match byte {
                b'"' => self.in_string = true,
                b'{' | b'[' => {
                    self.current_depth = self.current_depth.saturating_add(1);
                    if self.current_depth > self.max_depth {
                        return Err(ThreatViolation::JsonDepthExceeded {
                            max_depth: self.max_depth,
                        });
                    }
                }
                b'}' | b']' => {
                    self.current_depth = self.current_depth.saturating_sub(1);
                }
                _ => {}
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        ConfigSnapshot, EffectivePolicy, ErrorFormat, ErrorHandlingPolicy, HttpMethod, MockConfig,
        RouteSpec, RoutingPolicy, RoutingStrategy, TransportPolicy, UpstreamTarget,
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

    fn make_snapshot_with_threat_policy(
        policy: GlobalThreatProtection,
        upstream_url: &str,
    ) -> ConfigSnapshot {
        ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "c".repeat(64)),
            generated_at: "2026-12-04T22:00:00Z".to_string(),
            global_threat_protection: policy,
            routes: vec![RouteSpec {
                route_id: "rt_ingest".to_string(),
                api_id: "api_ingest_v1".to_string(),
                protocol: None,
                method: HttpMethod::Post,
                path_pattern: "/v1/ingest".to_string(),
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
        }
    }

    async fn spawn_echo_upstream() -> (SocketAddr, Arc<AtomicUsize>) {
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
                    let mut buf = [0_u8; 8192];
                    let _ = socket.read(&mut buf).await;
                    hits_req.fetch_add(1, Ordering::SeqCst);
                    let body = r#"{"accepted":true}"#;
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
        stream
            .write_all(raw_req.as_bytes())
            .await
            .expect("write raw req");
        let mut raw_resp = Vec::new();
        stream
            .read_to_end(&mut raw_resp)
            .await
            .expect("read raw resp");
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

    #[test]
    fn resolves_client_ip_from_xff_only_when_trusted_and_matches_denylist() {
        let peer: SocketAddr = "10.0.0.5:54321".parse().expect("peer addr");

        // When trust_x_forwarded_for=true, picks left-most valid XFF IP
        let trusted_ip = resolve_client_ip(true, Some("203.0.113.45, 10.0.0.2"), Some(&peer));
        assert_eq!(trusted_ip, Some("203.0.113.45".parse().expect("ip")));

        // When trust_x_forwarded_for=false, ignores XFF and uses peer socket IP
        let untrusted_ip = resolve_client_ip(false, Some("203.0.113.45"), Some(&peer));
        assert_eq!(untrusted_ip, Some("10.0.0.5".parse().expect("ip")));

        // Exact IP and CIDR matching
        let denylist = vec!["203.0.113.45".to_string(), "198.51.100.0/24".to_string()];
        assert!(is_ip_denied("203.0.113.45".parse().expect("ip"), &denylist));
        assert!(is_ip_denied(
            "198.51.100.77".parse().expect("ip"),
            &denylist
        ));
        assert!(!is_ip_denied("192.0.2.10".parse().expect("ip"), &denylist));
    }

    #[test]
    fn json_depth_scanner_tracks_nesting_and_ignores_braces_in_strings() {
        let mut scanner = JsonDepthScanner::new(2);
        // Braces inside quoted string must not count toward nesting depth
        assert!(scanner
            .feed(br#"{"msg":"{{{not nested}}}","nested":{"ok":1}}"#)
            .is_ok());

        // Split across chunks, depth 3 exceeds max_depth=2
        let mut chunked = JsonDepthScanner::new(2);
        assert!(chunked.feed(br#"{"a":{"b":"#).is_ok());
        assert!(matches!(
            chunked.feed(br#"{"c":3}}}"#),
            Err(ThreatViolation::JsonDepthExceeded { max_depth: 2 })
        ));
    }

    #[tokio::test]
    async fn blocks_denied_xff_ip_with_403_and_allows_trusted_ip() {
        let (upstream_addr, hits) = spawn_echo_upstream().await;
        let policy = GlobalThreatProtection {
            trust_x_forwarded_for: true,
            max_body_bytes: 2048,
            max_json_depth: 4,
            global_rps_limit: 5000,
            ip_denylist: vec!["203.0.113.45".to_string()],
            ip_allowlist: Vec::new(),
        };
        let snapshot = make_snapshot_with_threat_policy(policy, &format!("http://{upstream_addr}"));
        let (proxy_addr, shutdown_tx) = spawn_proxy(snapshot).await;

        // Denied XFF IP -> 403 RFC 7807 without hitting upstream
        let denied_req = "POST /v1/ingest HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 203.0.113.45, 10.0.0.1\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
        let (status, head, body) = send_raw(proxy_addr, denied_req).await;
        assert_eq!(status, 403);
        assert!(head
            .to_ascii_lowercase()
            .contains("content-type: application/problem+json"));
        assert!(head.to_ascii_lowercase().contains("x-request-id:"));
        assert!(body.contains(r#""status":403"#));
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // Non-denied XFF IP -> 200 OK reaches upstream
        let ok_req = "POST /v1/ingest HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 192.0.2.50\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
        let (status_ok, _, body_ok) = send_raw(proxy_addr, ok_req).await;
        assert_eq!(status_ok, 200);
        assert!(body_ok.contains(r#""accepted":true"#));
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        let _ = shutdown_tx.send(true);
    }

    #[tokio::test]
    async fn rejects_oversized_body_with_413_and_excessive_json_depth_with_400() {
        let (upstream_addr, hits) = spawn_echo_upstream().await;
        let policy = GlobalThreatProtection {
            trust_x_forwarded_for: false,
            max_body_bytes: 1024,
            max_json_depth: 2,
            global_rps_limit: 5000,
            ip_denylist: vec!["203.0.113.45".to_string()],
            ip_allowlist: Vec::new(),
        };
        let snapshot = make_snapshot_with_threat_policy(policy, &format!("http://{upstream_addr}"));
        let (proxy_addr, shutdown_tx) = spawn_proxy(snapshot).await;

        // 1) trust_x_forwarded_for=false -> spoofed XFF denied IP does NOT trigger 403 (uses 127.0.0.1),
        //    and Content-Length > 1024 triggers 413 before reaching upstream
        let big_body = "x".repeat(1500);
        let req_413 = format!(
            "POST /v1/ingest HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 203.0.113.45\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            big_body.len(),
            big_body
        );
        let (status_413, head_413, body_413) = send_raw(proxy_addr, &req_413).await;
        assert_eq!(status_413, 413);
        assert!(head_413
            .to_ascii_lowercase()
            .contains("content-type: application/problem+json"));
        assert!(body_413.contains(r#""status":413"#));
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // 2) Chunked payload exceeding 1024 bytes without Content-Length -> 413
        let chunk_payload = "y".repeat(1200);
        let chunk_hex = format!("{:x}", chunk_payload.len());
        let chunked_req = format!(
            "POST /v1/ingest HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{chunk_hex}\r\n{chunk_payload}\r\n0\r\n\r\n"
        );
        let (status_chunked_413, _, body_chunked_413) = send_raw(proxy_addr, &chunked_req).await;
        assert_eq!(status_chunked_413, 413);
        assert!(body_chunked_413.contains(r#""status":413"#));

        // 3) JSON payload exceeding max_json_depth=2 -> 400
        let deep_json = r#"{"a":{"b":{"c":1}}}"#;
        let deep_req = format!(
            "POST /v1/ingest HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            deep_json.len(),
            deep_json
        );
        let (status_depth, head_depth, body_depth) = send_raw(proxy_addr, &deep_req).await;
        assert_eq!(status_depth, 400);
        assert!(head_depth
            .to_ascii_lowercase()
            .contains("content-type: application/problem+json"));
        assert!(body_depth.contains(r#""status":400"#));

        let _ = shutdown_tx.send(true);
    }

    #[tokio::test]
    async fn parameter_validation_and_whitelist_enforces_stage1_ip_allowlist() {
        let (upstream_addr, hits) = spawn_echo_upstream().await;
        let policy = GlobalThreatProtection {
            trust_x_forwarded_for: true,
            max_body_bytes: 2048,
            max_json_depth: 4,
            global_rps_limit: 5000,
            ip_denylist: vec!["10.0.0.99".to_string()],
            ip_allowlist: vec!["10.0.0.0/24".to_string(), "192.168.1.5".to_string()],
        };
        let snapshot = make_snapshot_with_threat_policy(policy, &format!("http://{upstream_addr}"));
        let (proxy_addr, shutdown_tx) = spawn_proxy(snapshot).await;

        // 1) IP outside allowlist -> 403 RFC 7807 ip-not-allowed
        let outside_req = "POST /v1/ingest HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 203.0.113.10\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
        let (s1, h1, b1) = send_raw(proxy_addr, outside_req).await;
        assert_eq!(s1, 403);
        assert!(h1
            .to_ascii_lowercase()
            .contains("content-type: application/problem+json"));
        assert!(b1.contains("ip-not-allowed"));
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // 2) IP inside allowlist AND in denylist -> denylist wins (403 ip-denied)
        let denied_req = "POST /v1/ingest HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 10.0.0.99\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
        let (s2, _, b2) = send_raw(proxy_addr, denied_req).await;
        assert_eq!(s2, 403);
        assert!(b2.contains("ip-denied"));
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // 3) IP inside allowlist CIDR -> 200 OK
        let allowed_req = "POST /v1/ingest HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 10.0.0.42\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
        let (s3, _, b3) = send_raw(proxy_addr, allowed_req).await;
        assert_eq!(s3, 200);
        assert!(b3.contains(r#""accepted":true"#));
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        let _ = shutdown_tx.send(true);
    }
}
