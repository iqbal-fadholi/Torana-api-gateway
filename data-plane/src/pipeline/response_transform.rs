use crate::config::{ResponseProcessingPolicy, RouteSpec};
use crate::variables::{resolve_template, VariableContext};
use pingora::http::ResponseHeader;
use pingora::proxy::Session;
use pingora::Result;
use serde_json::Value;

const MASK_REPLACEMENT: &str = "***MASKED***";
const DEFAULT_CORS_ALLOW_HEADERS: &str = "Content-Type, Authorization, X-API-Key, X-Request-ID";
const DEFAULT_CORS_MAX_AGE_SECS: u64 = 86_400;

/// Applies Stage 7 Response Processing rules (`strip_headers`, `cors`, and
/// `set_headers`) onto the outgoing response header without variable substitution.
pub fn apply_response_processing(
    response: &mut ResponseHeader,
    policy: &ResponseProcessingPolicy,
    request_origin: Option<&str>,
) -> Result<()> {
    apply_response_processing_with_ctx(response, policy, request_origin, None)
}

/// Applies Stage 7 Response Processing rules (`strip_headers`, `cors`, and
/// `set_headers` with `${...}` Variable Framework resolution) onto `response`.
pub fn apply_response_processing_with_ctx(
    response: &mut ResponseHeader,
    policy: &ResponseProcessingPolicy,
    request_origin: Option<&str>,
    var_ctx: Option<&VariableContext<'_>>,
) -> Result<()> {
    if let Some(strip_headers) = &policy.strip_headers {
        for name in strip_headers {
            response.remove_header(name);
        }
    }

    if let Some(cors) = &policy.cors {
        if let Some(origin) = resolve_allowed_origin(&cors.allow_origins, request_origin) {
            response.insert_header("Access-Control-Allow-Origin", origin.as_str())?;
            if origin != "*" {
                response.insert_header("Vary", "Origin")?;
            }
        }
        if !cors.allow_methods.is_empty() {
            response.insert_header(
                "Access-Control-Allow-Methods",
                cors.allow_methods.join(", "),
            )?;
        }
        let allow_headers = cors
            .allow_headers
            .as_ref()
            .filter(|h| !h.is_empty())
            .map(|h| h.join(", "))
            .unwrap_or_else(|| DEFAULT_CORS_ALLOW_HEADERS.to_string());
        response.insert_header("Access-Control-Allow-Headers", allow_headers)?;
    }

    if let Some(set_headers) = &policy.set_headers {
        let mut keys: Vec<&String> = set_headers.keys().collect();
        keys.sort();
        for name in keys {
            if let Some(val_template) = set_headers.get(name) {
                let resolved = match var_ctx {
                    Some(ctx) => resolve_template(val_template, ctx),
                    None => val_template.clone(),
                };
                response.insert_header(name.clone(), resolved)?;
            }
        }
    }

    Ok(())
}

/// Builds a `204 No Content` CORS preflight `OPTIONS` response handled directly
/// inside the Data Plane without forwarding to upstream.
pub fn build_cors_preflight_response(
    policy: &ResponseProcessingPolicy,
    request_origin: Option<&str>,
    request_headers: Option<&str>,
    request_id: &str,
    var_ctx: Option<&VariableContext<'_>>,
) -> Result<ResponseHeader> {
    let mut header = ResponseHeader::build(204, Some(8))?;
    apply_response_processing_with_ctx(&mut header, policy, request_origin, var_ctx)?;

    if let Some(cors) = &policy.cors {
        if header.headers.contains_key("access-control-allow-origin") {
            let explicit_headers = cors.allow_headers.as_ref().is_some_and(|h| !h.is_empty());
            if !explicit_headers {
                if let Some(req_hdrs) = request_headers.map(str::trim).filter(|s| !s.is_empty()) {
                    header.insert_header("Access-Control-Allow-Headers", req_hdrs)?;
                }
            }
            let max_age = cors.max_age_secs.unwrap_or(DEFAULT_CORS_MAX_AGE_SECS);
            header.insert_header("Access-Control-Max-Age", max_age.to_string())?;
        }
    }

    header.insert_header("Content-Length", "0")?;
    header.insert_header("X-Request-ID", request_id)?;
    Ok(header)
}

/// Writes an automatic Stage 7 CORS `OPTIONS` preflight response onto `session`.
pub async fn send_cors_preflight_response(
    session: &mut Session,
    header: ResponseHeader,
) -> Result<()> {
    session
        .write_response_header(Box::new(header), true)
        .await?;
    Ok(())
}

/// Collects effective PII field names to mask in Stage 7 JSON response bodies
/// from `response_processing.mask_fields` and `log_invocation.mask_fields`.
pub fn collect_response_mask_fields(route: &RouteSpec) -> Vec<String> {
    let mut fields: Vec<String> = Vec::new();
    if let Some(resp_fields) = route
        .effective_policy
        .response_processing
        .as_ref()
        .and_then(|rp| rp.mask_fields.as_ref())
    {
        for field in resp_fields {
            if !field.trim().is_empty() && !fields.contains(field) {
                fields.push(field.clone());
            }
        }
    }
    if let Some(log_fields) = route
        .effective_policy
        .traffic_monitoring
        .as_ref()
        .and_then(|tm| tm.log_invocation.as_ref())
        .and_then(|log| log.mask_fields.as_ref())
    {
        for field in log_fields {
            if !field.trim().is_empty() && !fields.contains(field) {
                fields.push(field.clone());
            }
        }
    }
    fields
}

/// Masks configured JSON fields in `raw` and re-serializes to JSON bytes.
pub fn mask_json_response_bytes(raw: &[u8], mask_fields: &[String]) -> Option<Vec<u8>> {
    let masked = mask_json_bytes(raw, mask_fields)?;
    serde_json::to_vec(&masked).ok()
}

fn resolve_allowed_origin(
    allow_origins: &[String],
    request_origin: Option<&str>,
) -> Option<String> {
    if allow_origins.iter().any(|o| o == "*") {
        return Some("*".to_string());
    }
    let origin = request_origin?.trim();
    if origin.is_empty() {
        return None;
    }
    if allow_origins
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(origin))
    {
        Some(origin.to_string())
    } else {
        None
    }
}

/// Recursively masks any JSON object key matching `mask_fields`
/// (case-insensitive) with `"***MASKED***"`.
pub fn mask_json_value(value: &mut Value, mask_fields: &[String]) {
    if mask_fields.is_empty() {
        return;
    }
    match value {
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if mask_fields
                    .iter()
                    .any(|field| field.eq_ignore_ascii_case(k))
                {
                    *v = Value::String(MASK_REPLACEMENT.to_string());
                } else {
                    mask_json_value(v, mask_fields);
                }
            }
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                mask_json_value(item, mask_fields);
            }
        }
        _ => {}
    }
}

/// Parses raw JSON bytes and masks all matching `mask_fields`.
pub fn mask_json_bytes(raw: &[u8], mask_fields: &[String]) -> Option<Value> {
    let mut parsed: Value = serde_json::from_slice(raw).ok()?;
    mask_json_value(&mut parsed, mask_fields);
    Some(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        ApplicationConfig, AuthMethod, ConfigSnapshot, CorsPolicy, EffectivePolicy, ErrorFormat,
        ErrorHandlingPolicy, GlobalThreatProtection, HttpMethod, IdentifyAndAuthorizePolicy,
        LogInvocationPolicy, LookupMode, MockConfig, RequestProcessingPolicy, RouteSpec,
        RoutingPolicy, RoutingStrategy, TrafficMonitoringPolicy, TransportPolicy, UpstreamTarget,
    };
    use crate::pipeline::auth::hash_api_key;
    use crate::pipeline::GatewayProxy;
    use pingora::http::RequestHeader;
    use pingora::protocols::http::ServerSession;
    use pingora::protocols::l4::stream::Stream as L4Stream;
    use pingora::proxy::http_proxy;
    use pingora::server::configuration::ServerConf;
    use std::collections::HashMap;
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::watch;

    async fn spawn_test_upstream(
        response_json: &'static str,
    ) -> (SocketAddr, Arc<AtomicUsize>, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind upstream");
        let addr = listener.local_addr().expect("upstream addr");
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);
        let seen_requests = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen_requests);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let hits_inner = Arc::clone(&hits_clone);
                let seen_inner = Arc::clone(&seen_clone);
                tokio::spawn(async move {
                    hits_inner.fetch_add(1, Ordering::SeqCst);
                    let mut buf = [0_u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                    if let Ok(mut guard) = seen_inner.lock() {
                        guard.push(raw);
                    }
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nServer: upstream-nginx/1.25\r\nX-Powered-By: Express\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        response_json.len(),
                        response_json
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        (addr, hits, seen_requests)
    }

    async fn spawn_proxy(snapshot: ConfigSnapshot) -> (SocketAddr, watch::Sender<bool>) {
        use pingora::apps::HttpServerApp;
        let runtime = GatewayRuntimeState::from_snapshot(snapshot).expect("valid snapshot");
        let state = new_shared_state(runtime);
        let app = Arc::new(http_proxy(
            &Arc::new(ServerConf::default()),
            GatewayProxy::with_redis(state, "redis://127.0.0.1:1", "m8-02-test"),
        ));

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind proxy");
        let addr = listener.local_addr().expect("proxy addr");
        let (tx, mut rx) = watch::channel(false);

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = rx.changed() => break,
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { break; };
                        let app_clone = Arc::clone(&app);
                        let shutdown = rx.clone();
                        tokio::spawn(async move {
                            let server_session = ServerSession::new_http1(Box::new(L4Stream::from(stream)));
                            let _ = Arc::clone(&app_clone).process_new_http(server_session, &shutdown).await;
                        });
                    }
                }
            }
        });

        (addr, tx)
    }

    fn decode_chunked_body(raw: &[u8]) -> Vec<u8> {
        let mut cursor = 0;
        let mut out = Vec::new();
        while cursor < raw.len() {
            let Some(rel_end) = raw[cursor..].windows(2).position(|w| w == b"\r\n") else {
                break;
            };
            let size_line = String::from_utf8_lossy(&raw[cursor..cursor + rel_end]);
            let hex_len = size_line.split(';').next().unwrap_or("").trim();
            let Ok(chunk_len) = usize::from_str_radix(hex_len, 16) else {
                break;
            };
            cursor += rel_end + 2;
            if chunk_len == 0 {
                break;
            }
            if cursor + chunk_len <= raw.len() {
                out.extend_from_slice(&raw[cursor..cursor + chunk_len]);
                cursor += chunk_len + 2;
            } else {
                break;
            }
        }
        out
    }

    async fn send_raw(addr: SocketAddr, raw_req: &str) -> (u16, String, String) {
        let mut stream = tokio::net::TcpStream::connect(addr)
            .await
            .expect("connect proxy");
        stream
            .write_all(raw_req.as_bytes())
            .await
            .expect("write req");
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.expect("read resp");
        let split_idx = buf
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .unwrap_or(buf.len());
        let head = String::from_utf8_lossy(&buf[..split_idx]).to_string();
        let status = head
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(0);
        let raw_body = if split_idx + 4 <= buf.len() {
            &buf[split_idx + 4..]
        } else {
            &[]
        };
        let is_chunked = head
            .to_ascii_lowercase()
            .contains("transfer-encoding: chunked");
        let body_bytes = if is_chunked {
            decode_chunked_body(raw_body)
        } else {
            raw_body.to_vec()
        };
        let body = String::from_utf8_lossy(&body_bytes).to_string();
        (status, head, body)
    }

    #[test]
    fn applies_cors_and_strips_custom_headers() {
        let mut resp = ResponseHeader::build(200, None).expect("resp header");
        resp.insert_header("Server", "nginx/1.25").expect("hdr");
        resp.insert_header("X-Powered-By", "Express").expect("hdr");
        resp.insert_header("X-Internal-Node", "pod-7").expect("hdr");

        let policy = ResponseProcessingPolicy {
            cors: Some(CorsPolicy {
                allow_origins: vec!["https://app.example.com".to_string()],
                allow_methods: vec!["GET".to_string(), "POST".to_string()],
                ..Default::default()
            }),
            strip_headers: Some(vec![
                "Server".to_string(),
                "X-Powered-By".to_string(),
                "X-Internal-Node".to_string(),
            ]),
            ..Default::default()
        };

        apply_response_processing(&mut resp, &policy, Some("https://app.example.com"))
            .expect("apply response processing");

        assert!(resp.headers.get("server").is_none());
        assert!(resp.headers.get("x-powered-by").is_none());
        assert!(resp.headers.get("x-internal-node").is_none());
        assert_eq!(
            resp.headers
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("https://app.example.com")
        );
        assert_eq!(
            resp.headers
                .get("access-control-allow-methods")
                .and_then(|v| v.to_str().ok()),
            Some("GET, POST")
        );
    }

    #[test]
    fn applies_response_set_headers_with_variable_interpolation() {
        let req = RequestHeader::build("GET", b"/v1/profile", None).expect("req header");
        let path_params = HashMap::new();
        let identity = crate::pipeline::auth::AuthIdentity {
            application_id: "app_portal".to_string(),
            consumer_name: "Portal".to_string(),
            method: AuthMethod::ApiKey,
            jwt_claims: HashMap::new(),
        };
        let var_ctx = VariableContext::new(
            "req-resp-hdr-1",
            None,
            &req.headers,
            None,
            &path_params,
            Some(&identity),
        );

        let mut set_headers = HashMap::new();
        set_headers.insert(
            "Strict-Transport-Security".to_string(),
            "max-age=31536000; includeSubDomains".to_string(),
        );
        set_headers.insert("X-Content-Type-Options".to_string(), "nosniff".to_string());
        set_headers.insert(
            "X-Gateway-App".to_string(),
            "${auth.application_id}".to_string(),
        );

        let policy = ResponseProcessingPolicy {
            set_headers: Some(set_headers),
            ..Default::default()
        };

        let mut resp = ResponseHeader::build(200, None).expect("resp header");
        apply_response_processing_with_ctx(&mut resp, &policy, None, Some(&var_ctx))
            .expect("apply response set_headers");

        assert_eq!(
            resp.headers
                .get("strict-transport-security")
                .and_then(|v| v.to_str().ok()),
            Some("max-age=31536000; includeSubDomains")
        );
        assert_eq!(
            resp.headers
                .get("x-content-type-options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            resp.headers
                .get("x-gateway-app")
                .and_then(|v| v.to_str().ok()),
            Some("app_portal")
        );
    }

    #[test]
    fn masks_pii_fields_recursively() {
        let raw = br#"{"user":{"email":"a@b.com","card_number":"4111-1111-1111-1111"},"password":"secret","items":[{"card_number":"5500"}]}"#;
        let masked = mask_json_bytes(raw, &["card_number".to_string(), "password".to_string()])
            .expect("json");
        assert_eq!(masked["user"]["card_number"], MASK_REPLACEMENT);
        assert_eq!(masked["password"], MASK_REPLACEMENT);
        assert_eq!(masked["items"][0]["card_number"], MASK_REPLACEMENT);
        assert_eq!(masked["user"]["email"], "a@b.com");
    }

    #[tokio::test]
    async fn handles_cors_options_preflight_automatically_and_skips_auth_and_upstream() {
        let (upstream_addr, hits, _seen) = spawn_test_upstream(r#"{"ok":true}"#).await;

        let mut applications = HashMap::new();
        applications.insert(
            "app_secure".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("secret-key-m8")],
                ..Default::default()
            },
        );

        let mut resp_set_headers = HashMap::new();
        resp_set_headers.insert("X-Content-Type-Options".to_string(), "nosniff".to_string());

        let snapshot = ConfigSnapshot {
            version: 1,
            generated_at: "2026-12-05T00:00:00Z".to_string(),
            checksum: format!("sha256:{}", "a".repeat(64)),
            global_threat_protection: GlobalThreatProtection {
                trust_x_forwarded_for: true,
                max_body_bytes: 1_048_576,
                max_json_depth: 64,
                global_rps_limit: 1000,
                ip_denylist: Vec::new(),
                ip_allowlist: Vec::new(),
            },
            routes: vec![RouteSpec {
                route_id: "rt_cors_secure".to_string(),
                api_id: "api_1".to_string(),
                protocol: Some(crate::config::ApiProtocol::Rest),
                method: HttpMethod::Post,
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
                    transport: TransportPolicy {
                        require_https: false,
                        on_plain_http: None,
                    },
                    identify_and_authorize: Some(IdentifyAndAuthorizePolicy {
                        methods: vec![AuthMethod::ApiKey],
                        lookup_mode: LookupMode::RegisteredApps,
                        api_key_header: Some("X-API-Key".to_string()),
                        allowed_app_ids: vec!["app_secure".to_string()],
                        ..Default::default()
                    }),
                    request_processing: None,
                    routing: RoutingPolicy {
                        strategy: RoutingStrategy::StraightThrough,
                        upstreams: vec![UpstreamTarget {
                            url: format!("http://{upstream_addr}"),
                            weight: 1,
                        }],
                        ..Default::default()
                    },
                    traffic_monitoring: None,
                    response_processing: Some(ResponseProcessingPolicy {
                        cors: Some(CorsPolicy {
                            allow_origins: vec!["https://spa.example.com".to_string()],
                            allow_methods: vec!["GET".to_string(), "POST".to_string()],
                            allow_headers: None,
                            max_age_secs: Some(3600),
                        }),
                        strip_headers: Some(vec!["Server".to_string(), "X-Powered-By".to_string()]),
                        set_headers: Some(resp_set_headers),
                        mask_response_body: None,
                        mask_fields: None,
                    }),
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

        let (status, head, _body) = send_raw(
            proxy_addr,
            "OPTIONS /v1/orders HTTP/1.1\r\nHost: localhost\r\nOrigin: https://spa.example.com\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: X-API-Key, Content-Type\r\nConnection: close\r\n\r\n",
        )
        .await;

        assert_eq!(status, 204);
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        let lower = head.to_ascii_lowercase();
        assert!(lower.contains("access-control-allow-origin: https://spa.example.com"));
        assert!(lower.contains("vary: origin"));
        assert!(lower.contains("access-control-allow-methods: get, post"));
        assert!(lower.contains("access-control-allow-headers: x-api-key, content-type"));
        assert!(lower.contains("access-control-max-age: 3600"));
        assert!(lower.contains("x-content-type-options: nosniff"));
        assert!(lower.contains("x-request-id:"));

        let _ = shutdown_tx.send(true);
    }

    #[tokio::test]
    async fn transforms_query_injects_response_headers_and_masks_json_body_end_to_end() {
        let (upstream_addr, hits, seen_requests) = spawn_test_upstream(
            r#"{"customer":{"email":"alice@example.com","card_number":"4111-1111-1111-9999"},"secret_token":"top-secret"}"#,
        )
        .await;

        let mut applications = HashMap::new();
        applications.insert(
            "app_deep".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("deep-secret-key")],
                ..Default::default()
            },
        );

        let mut set_query = HashMap::new();
        set_query.insert("app".to_string(), "${auth.application_id}".to_string());
        set_query.insert("req".to_string(), "${system.request_id}".to_string());
        set_query.insert("mode".to_string(), "${request.query.mode}".to_string());

        let mut resp_set_headers = HashMap::new();
        resp_set_headers.insert(
            "Strict-Transport-Security".to_string(),
            "max-age=63072000".to_string(),
        );
        resp_set_headers.insert(
            "X-Served-By".to_string(),
            "gw-${auth.application_id}".to_string(),
        );

        let snapshot = ConfigSnapshot {
            version: 1,
            generated_at: "2026-12-05T00:00:00Z".to_string(),
            checksum: format!("sha256:{}", "a".repeat(64)),
            global_threat_protection: GlobalThreatProtection {
                trust_x_forwarded_for: true,
                max_body_bytes: 1_048_576,
                max_json_depth: 64,
                global_rps_limit: 1000,
                ip_denylist: Vec::new(),
                ip_allowlist: Vec::new(),
            },
            routes: vec![RouteSpec {
                route_id: "rt_deep_transform".to_string(),
                api_id: "api_deep".to_string(),
                protocol: Some(crate::config::ApiProtocol::Rest),
                method: HttpMethod::Get,
                path_pattern: "/v1/customers/{id}".to_string(),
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
                        allowed_app_ids: vec!["app_deep".to_string()],
                        ..Default::default()
                    }),
                    request_processing: Some(RequestProcessingPolicy {
                        set_headers: None,
                        strip_headers: None,
                        set_query: Some(set_query),
                        strip_query: Some(vec!["debug".to_string()]),
                        validation: None,
                    }),
                    routing: RoutingPolicy {
                        strategy: RoutingStrategy::StraightThrough,
                        upstreams: vec![UpstreamTarget {
                            url: format!("http://{upstream_addr}"),
                            weight: 1,
                        }],
                        ..Default::default()
                    },
                    traffic_monitoring: Some(TrafficMonitoringPolicy {
                        rate_limits: None,
                        throttling: None,
                        cache: None,
                        log_invocation: Some(LogInvocationPolicy {
                            enabled: true,
                            mask_fields: Some(vec!["secret_token".to_string()]),
                        }),
                    }),
                    response_processing: Some(ResponseProcessingPolicy {
                        cors: None,
                        strip_headers: Some(vec!["Server".to_string(), "X-Powered-By".to_string()]),
                        set_headers: Some(resp_set_headers),
                        mask_response_body: Some(true),
                        mask_fields: Some(vec!["card_number".to_string()]),
                    }),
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

        let (status, head, body) = send_raw(
            proxy_addr,
            "GET /v1/customers/42?debug=1&keep=yes&mode=fast HTTP/1.1\r\nHost: localhost\r\nX-API-Key: deep-secret-key\r\nConnection: close\r\n\r\n",
        )
        .await;

        assert_eq!(status, 200);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        let recorded = seen_requests
            .lock()
            .expect("lock seen")
            .first()
            .cloned()
            .expect("upstream saw request");
        let first_line = recorded.lines().next().unwrap_or("");
        assert!(!first_line.contains("debug=1"));
        assert!(first_line.contains("keep=yes"));
        assert!(first_line.contains("app=app_deep"));
        assert!(first_line.contains("mode=fast"));
        assert!(first_line.contains("req="));

        let lower_head = head.to_ascii_lowercase();
        assert!(!lower_head.contains("upstream-nginx"));
        assert!(!lower_head.contains("express"));
        assert!(lower_head.contains("strict-transport-security: max-age=63072000"));
        assert!(lower_head.contains("x-served-by: gw-app_deep"));

        let parsed: Value = serde_json::from_str(&body).expect("masked response json");
        assert_eq!(parsed["customer"]["card_number"], MASK_REPLACEMENT);
        assert_eq!(parsed["secret_token"], MASK_REPLACEMENT);
        assert_eq!(parsed["customer"]["email"], "alice@example.com");

        let _ = shutdown_tx.send(true);
    }
}
