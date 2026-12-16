use crate::config::{MockConfig, RequestProcessingPolicy};
use crate::pipeline::routing::evaluate_predicate;
use crate::variables::{resolve_template, VariableContext};
use bytes::Bytes;
use pingora::http::{RequestHeader, ResponseHeader};
use pingora::proxy::Session;
use pingora::Result;
use serde_json::Value;
use std::collections::HashMap;

/// Builds the mocked response header and body bytes synchronously using `ctx`
/// so no immutable borrow of `session` crosses an `.await` point.
///
/// Evaluates `mock.rules[]` in order before falling back to top-level `mock`.
pub fn build_mock_response(
    mock: &MockConfig,
    ctx: &VariableContext<'_>,
) -> Result<(ResponseHeader, Vec<u8>)> {
    let matched_rule = mock.rules.as_ref().and_then(|rules| {
        rules.iter().find(|rule| {
            rule.r#match
                .as_ref()
                .is_none_or(|pred| evaluate_predicate(pred, ctx))
        })
    });

    let status = matched_rule
        .and_then(|rule| rule.status_code)
        .or(mock.status_code)
        .unwrap_or(200);
    let body_source = matched_rule
        .and_then(|rule| rule.body.as_ref())
        .or(mock.body.as_ref());

    let body_bytes = match body_source {
        Some(Value::String(text)) => resolve_template(text, ctx).into_bytes(),
        Some(other) => serde_json::to_vec(other).unwrap_or_default(),
        None => Vec::new(),
    };

    let mut merged_headers: HashMap<String, String> = HashMap::new();
    if let Some(headers) = &mock.headers {
        for (k, v) in headers {
            merged_headers.insert(k.clone(), v.clone());
        }
    }
    if let Some(rule_headers) = matched_rule.and_then(|rule| rule.headers.as_ref()) {
        for (k, v) in rule_headers {
            merged_headers.insert(k.clone(), v.clone());
        }
    }

    let mut header = ResponseHeader::build(status, Some(merged_headers.len() + 3))?;
    let mut keys: Vec<String> = merged_headers.keys().cloned().collect();
    keys.sort();

    let mut has_content_type = false;
    for name in keys {
        if let Some(val_template) = merged_headers.get(&name) {
            if name.eq_ignore_ascii_case("content-type") {
                has_content_type = true;
            }
            let resolved = resolve_template(val_template, ctx);
            header.insert_header(name, resolved)?;
        }
    }

    if !has_content_type && !body_bytes.is_empty() {
        header.insert_header("Content-Type", "application/json")?;
    }
    header.insert_header("Content-Length", body_bytes.len().to_string())?;
    header.insert_header("X-Request-ID", ctx.request_id)?;
    Ok((header, body_bytes))
}

/// Writes a mocked HTTP response directly to `session`, short-circuiting
/// upstream execution.
pub async fn send_mock_response(
    session: &mut Session,
    header: ResponseHeader,
    body_bytes: Vec<u8>,
) -> Result<()> {
    session
        .write_response_header(Box::new(header), false)
        .await?;
    let payload = if body_bytes.is_empty() {
        None
    } else {
        Some(Bytes::from(body_bytes))
    };
    session.write_response_body(payload, true).await?;
    Ok(())
}

/// Applies Stage 4 Request Processing rules (`strip_headers` and `set_headers`
/// with Variable Framework resolution) onto the outgoing upstream request.
pub fn apply_request_processing(
    upstream_request: &mut RequestHeader,
    policy: &RequestProcessingPolicy,
    ctx: &VariableContext<'_>,
) -> Result<()> {
    if let Some(strip_headers) = &policy.strip_headers {
        for name in strip_headers {
            upstream_request.remove_header(name);
        }
    }

    if let Some(set_headers) = &policy.set_headers {
        for (name, value_template) in set_headers {
            let resolved = resolve_template(value_template, ctx);
            upstream_request.insert_header(name.clone(), resolved)?;
        }
    }

    Ok(())
}

/// Applies Stage 4 Request Processing query rules (`strip_query` and `set_query`
/// with Variable Framework resolution), preserving order for untouched params.
pub fn apply_query_processing(
    orig_query: Option<&str>,
    policy: &RequestProcessingPolicy,
    ctx: &VariableContext<'_>,
) -> Option<String> {
    if !policy.has_query_rules() {
        return orig_query
            .filter(|q| !q.is_empty())
            .map(ToString::to_string);
    }

    let mut pairs: Vec<(String, Option<String>)> = Vec::new();
    if let Some(raw) = orig_query {
        for segment in raw.split('&') {
            if segment.is_empty() {
                continue;
            }
            match segment.split_once('=') {
                Some((k, v)) => pairs.push((k.to_string(), Some(v.to_string()))),
                None => pairs.push((segment.to_string(), None)),
            }
        }
    }

    if let Some(strip_query) = &policy.strip_query {
        pairs.retain(|(k, _)| {
            let decoded = percent_decode_query(k);
            !strip_query.iter().any(|s| s == k || s == decoded.as_str())
        });
    }

    if let Some(set_query) = &policy.set_query {
        let mut keys: Vec<&String> = set_query.keys().collect();
        keys.sort();
        for key in keys {
            if let Some(template) = set_query.get(key) {
                let resolved = resolve_template(template, ctx);
                let encoded_key = percent_encode_query(key);
                let encoded_val = percent_encode_query(&resolved);
                pairs.retain(|(k, _)| k != key && k != &encoded_key);
                pairs.push((encoded_key, Some(encoded_val)));
            }
        }
    }

    if pairs.is_empty() {
        None
    } else {
        let formatted: Vec<String> = pairs
            .into_iter()
            .map(|(k, v)| match v {
                Some(val) => format!("{k}={val}"),
                None => k,
            })
            .collect();
        Some(formatted.join("&"))
    }
}

fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(char::from(*byte));
            }
            b => {
                out.push('%');
                let hi = (b >> 4) & 0x0f;
                let lo = b & 0x0f;
                out.push(hex_upper(hi));
                out.push(hex_upper(lo));
            }
        }
    }
    out
}

fn hex_upper(nibble: u8) -> char {
    match nibble {
        0..=9 => char::from(b'0' + nibble),
        _ => char::from(b'A' + (nibble - 10)),
    }
}

fn percent_decode_query(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        ApplicationConfig, AuthMethod, ConfigSnapshot, EffectivePolicy, ErrorFormat,
        ErrorHandlingPolicy, GlobalThreatProtection, HttpMethod, IdentifyAndAuthorizePolicy,
        LookupMode, RouteSpec, RoutingPolicy, RoutingStrategy, TransportPolicy, UpstreamTarget,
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

    async fn spawn_header_echo_upstream() -> (SocketAddr, Arc<AtomicUsize>) {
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
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    hits_req.fetch_add(1, Ordering::SeqCst);
                    let raw = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let body = serde_json::to_string(&serde_json::json!({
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
    async fn transforms_headers_resolves_variables_and_strips_prefix() {
        let (upstream_addr, hits) = spawn_header_echo_upstream().await;

        let mut applications = HashMap::new();
        applications.insert(
            "app_mobile_id".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("mobile-key")],
                ..Default::default()
            },
        );

        let mut set_headers = HashMap::new();
        set_headers.insert(
            "X-Consumer-Id".to_string(),
            "${auth.application_id}".to_string(),
        );
        set_headers.insert(
            "X-Order-Param".to_string(),
            "${request.path.order_id}".to_string(),
        );
        set_headers.insert(
            "X-Query-Mode".to_string(),
            "${request.query.mode}".to_string(),
        );
        set_headers.insert(
            "X-Correlation-Id".to_string(),
            "${system.request_id}".to_string(),
        );
        set_headers.insert(
            "X-Forwarded-Client".to_string(),
            "${request.client_ip}".to_string(),
        );

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "a".repeat(64)),
            generated_at: "2026-12-04T22:45:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection {
                trust_x_forwarded_for: true,
                max_body_bytes: 1024 * 1024,
                max_json_depth: 16,
                global_rps_limit: 5000,
                ip_denylist: vec![],
            },
            routes: vec![RouteSpec {
                route_id: "rt_orders".to_string(),
                api_id: "api_orders_v1".to_string(),
                protocol: None,
                method: HttpMethod::Get,
                path_pattern: "/v1/orders/{order_id}".to_string(),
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
                        allowed_app_ids: vec!["app_mobile_id".to_string()],
                        ..Default::default()
                    }),
                    request_processing: Some(RequestProcessingPolicy {
                        set_headers: Some(set_headers),
                        strip_headers: Some(vec!["X-Internal-Debug".to_string()]),
                        ..Default::default()
                    }),
                    routing: RoutingPolicy {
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
                        upstreams: vec![UpstreamTarget {
                            url: format!("http://{upstream_addr}"),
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
            applications,
        };

        let (proxy_addr, shutdown_tx) = spawn_proxy(snapshot).await;

        let req = "GET /v1/orders/ord-99?mode=fast HTTP/1.1\r\nHost: localhost\r\nX-API-Key: mobile-key\r\nX-Forwarded-For: 198.51.100.77\r\nX-Internal-Debug: secret-flag\r\nConnection: close\r\n\r\n";
        let (status, head, body) = send_raw(proxy_addr, req).await;
        assert_eq!(status, 200);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        let parsed: Value = serde_json::from_str(&body).expect("json body");
        let raw_upstream_req = parsed["raw_request"].as_str().expect("raw_request");
        let lower_req = raw_upstream_req.to_ascii_lowercase();

        assert!(raw_upstream_req.starts_with("GET /orders/ord-99?mode=fast HTTP/1.1"));
        assert!(!lower_req.contains("x-internal-debug"));
        assert!(lower_req.contains("x-consumer-id: app_mobile_id"));
        assert!(lower_req.contains("x-order-param: ord-99"));
        assert!(lower_req.contains("x-query-mode: fast"));
        assert!(lower_req.contains("x-forwarded-client: 198.51.100.77"));
        assert!(lower_req.contains("x-correlation-id:"));
        assert!(head.to_ascii_lowercase().contains("x-request-id:"));

        let _ = shutdown_tx.send(true);
    }

    #[tokio::test]
    async fn mock_route_short_circuits_without_touching_upstream() {
        let (upstream_addr, hits) = spawn_header_echo_upstream().await;

        let mut mock_headers = HashMap::new();
        mock_headers.insert("X-Mock-Source".to_string(), "gateway-openapi".to_string());
        mock_headers.insert("X-Mock-Item".to_string(), "${request.path.id}".to_string());

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "b".repeat(64)),
            generated_at: "2026-12-04T22:45:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![RouteSpec {
                route_id: "rt_mock".to_string(),
                api_id: "api_mock_v1".to_string(),
                protocol: None,
                method: HttpMethod::Get,
                path_pattern: "/v1/mock/{id}".to_string(),
                mock: MockConfig {
                    enabled: true,
                    status_code: Some(201),
                    headers: Some(mock_headers),
                    body: Some(serde_json::json!({
                        "mocked": true,
                        "status": "preview"
                    })),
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
                        upstreams: vec![UpstreamTarget {
                            url: format!("http://{upstream_addr}"),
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

        let (proxy_addr, shutdown_tx) = spawn_proxy(snapshot).await;

        let (status, head, body) = send_raw(
            proxy_addr,
            "GET /v1/mock/42 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(status, 201);
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        let lower_head = head.to_ascii_lowercase();
        assert!(lower_head.contains("x-mock-source: gateway-openapi"));
        assert!(lower_head.contains("x-mock-item: 42"));
        assert!(lower_head.contains("x-request-id:"));
        assert!(lower_head.contains("content-type: application/json"));

        let parsed: Value = serde_json::from_str(&body).expect("mock json");
        assert_eq!(parsed["mocked"], serde_json::json!(true));
        assert_eq!(parsed["status"], serde_json::json!("preview"));

        let _ = shutdown_tx.send(true);
    }

    #[test]
    fn applies_strip_and_set_query_with_variable_interpolation() {
        let req_hdr =
            RequestHeader::build("GET", b"/v1/items?debug=true&keep=abc&override=old", None)
                .expect("req header");
        let mut path_params = HashMap::new();
        path_params.insert("tenant".to_string(), "acme".to_string());
        let identity = crate::pipeline::auth::AuthIdentity {
            application_id: "app_m8_02".to_string(),
            consumer_name: "TestConsumer".to_string(),
            method: AuthMethod::ApiKey,
            jwt_claims: HashMap::new(),
        };
        let var_ctx = VariableContext::new(
            "req-q-123",
            None,
            &req_hdr.headers,
            req_hdr.uri.query(),
            &path_params,
            Some(&identity),
        );

        let mut set_query = HashMap::new();
        set_query.insert("app_id".to_string(), "${auth.application_id}".to_string());
        set_query.insert("tenant".to_string(), "${request.path.tenant}".to_string());
        set_query.insert("override".to_string(), "new val&more".to_string());

        let policy = RequestProcessingPolicy {
            set_headers: None,
            strip_headers: None,
            set_query: Some(set_query),
            strip_query: Some(vec!["debug".to_string()]),
        };

        let rewritten = apply_query_processing(req_hdr.uri.query(), &policy, &var_ctx)
            .expect("rewritten query");
        assert_eq!(
            rewritten,
            "keep=abc&app_id=app_m8_02&override=new%20val%26more&tenant=acme"
        );

        let empty_after_strip = apply_query_processing(
            Some("debug=1"),
            &RequestProcessingPolicy {
                strip_query: Some(vec!["debug".to_string()]),
                ..Default::default()
            },
            &var_ctx,
        );
        assert!(empty_after_strip.is_none());
    }

    #[tokio::test]
    async fn conditional_mock_rules_select_response_by_query_and_header() {
        use crate::config::{ConditionOperator, ConditionSource, MockRule, RoutingConditionMatch};

        let (upstream_addr, hits) = spawn_header_echo_upstream().await;

        let mut base_headers = HashMap::new();
        base_headers.insert("X-Mock-Source".to_string(), "default-mock".to_string());

        let mut not_found_headers = HashMap::new();
        not_found_headers.insert("X-Mock-Scenario".to_string(), "not-found".to_string());

        let mut throttled_headers = HashMap::new();
        throttled_headers.insert("Retry-After".to_string(), "30".to_string());

        let rules = vec![
            MockRule {
                r#match: Some(RoutingConditionMatch {
                    source: ConditionSource::Query,
                    key: "scenario".to_string(),
                    operator: Some(ConditionOperator::Equals),
                    value: Some("not_found".to_string()),
                }),
                status_code: Some(404),
                headers: Some(not_found_headers),
                body: Some(serde_json::Value::String(
                    r#"{"error":"item_not_found","id":"${request.path.id}"}"#.to_string(),
                )),
            },
            MockRule {
                r#match: Some(RoutingConditionMatch {
                    source: ConditionSource::Header,
                    key: "X-Mock-Scenario".to_string(),
                    operator: Some(ConditionOperator::Equals),
                    value: Some("rate_limited".to_string()),
                }),
                status_code: Some(429),
                headers: Some(throttled_headers),
                body: Some(serde_json::json!({ "error": "throttled" })),
            },
        ];

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "c".repeat(64)),
            generated_at: "2026-12-05T04:50:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![RouteSpec {
                route_id: "rt_cond_mock".to_string(),
                api_id: "api_mock_v1".to_string(),
                protocol: None,
                method: HttpMethod::Get,
                path_pattern: "/v1/orders/{id}".to_string(),
                mock: MockConfig {
                    enabled: true,
                    status_code: Some(200),
                    headers: Some(base_headers),
                    body: Some(serde_json::json!({ "status": "ok" })),
                    rules: Some(rules),
                },
                effective_policy: EffectivePolicy {
                    threat_protection: None,
                    transport: TransportPolicy::default(),
                    identify_and_authorize: None,
                    request_processing: None,
                    routing: RoutingPolicy {
                        upstreams: vec![UpstreamTarget {
                            url: format!("http://{upstream_addr}"),
                            weight: 1,
                        }],
                        ..Default::default()
                    },
                    traffic_monitoring: None,
                    response_processing: None,
                    error_handling: ErrorHandlingPolicy::default(),
                },
            }],
            applications: HashMap::new(),
        };

        let (proxy_addr, shutdown_tx) = spawn_proxy(snapshot).await;

        // 1) Query param match (?scenario=not_found -> 404)
        let (s1, h1, b1) = send_raw(
            proxy_addr,
            "GET /v1/orders/ord-77?scenario=not_found HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s1, 404);
        assert!(h1
            .to_ascii_lowercase()
            .contains("x-mock-scenario: not-found"));
        assert!(h1
            .to_ascii_lowercase()
            .contains("x-mock-source: default-mock"));
        let j1: Value = serde_json::from_str(&b1).expect("json 404");
        assert_eq!(j1["error"], "item_not_found");
        assert_eq!(j1["id"], "ord-77");

        // 2) Header match (X-Mock-Scenario: rate_limited -> 429)
        let (s2, h2, b2) = send_raw(
            proxy_addr,
            "GET /v1/orders/ord-77 HTTP/1.1\r\nHost: localhost\r\nX-Mock-Scenario: rate_limited\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s2, 429);
        assert!(h2.to_ascii_lowercase().contains("retry-after: 30"));
        let j2: Value = serde_json::from_str(&b2).expect("json 429");
        assert_eq!(j2["error"], "throttled");

        // 3) No matching rule -> fallback to top-level mock 200
        let (s3, _h3, b3) = send_raw(
            proxy_addr,
            "GET /v1/orders/ord-77 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s3, 200);
        let j3: Value = serde_json::from_str(&b3).expect("json fallback");
        assert_eq!(j3["status"], "ok");

        assert_eq!(hits.load(Ordering::SeqCst), 0);
        let _ = shutdown_tx.send(true);
    }
}
