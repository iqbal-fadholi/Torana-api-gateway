use crate::config::{
    MockConfig, ParamType, ParameterRule, RequestProcessingPolicy, RequestValidationConfig,
};
use crate::pipeline::error_handler::ProblemSpec;
use crate::pipeline::routing::evaluate_predicate;
use crate::variables::{resolve_template, VariableContext};
use bytes::Bytes;
use pingora::http::{RequestHeader, ResponseHeader};
use pingora::proxy::Session;
use pingora::Result;
use regex::Regex;
use serde_json::Value;
use std::borrow::Cow;
use std::collections::HashMap;

/// Validation failure raised by Stage 4 Parameter & Payload Validation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParameterValidationError {
    pub message: String,
}

impl ParameterValidationError {
    pub fn problem_spec(&self) -> ProblemSpec {
        ProblemSpec {
            status: 400,
            problem_type: Cow::Borrowed(
                "https://custom-api-gateway.internal/errors/parameter-validation-failed",
            ),
            title: Cow::Borrowed("Bad Request"),
            detail: Cow::Owned(self.message.clone()),
        }
    }
}

/// Validates request headers, query parameters, path parameters, and Content-Type
/// against Stage 4 `request_processing.validation`.
pub fn validate_request_parameters(
    req: &RequestHeader,
    path_params: &HashMap<String, String>,
    validation: &RequestValidationConfig,
) -> std::result::Result<(), ParameterValidationError> {
    let query_map = parse_decoded_query_map(req.uri.query());

    if let Some(required_headers) = &validation.required_headers {
        for name in required_headers {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                continue;
            }
            let val = get_header_case_insensitive(req, trimmed);
            if val.is_none_or(|v| v.trim().is_empty()) {
                return Err(ParameterValidationError {
                    message: format!("Missing required header '{trimmed}'"),
                });
            }
        }
    }

    if let Some(required_query) = &validation.required_query {
        for name in required_query {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                continue;
            }
            let val = query_map.get(trimmed);
            if val.is_none_or(|v| v.trim().is_empty()) {
                return Err(ParameterValidationError {
                    message: format!("Missing required query parameter '{trimmed}'"),
                });
            }
        }
    }

    if let Some(header_rules) = &validation.header_params {
        let mut keys: Vec<&String> = header_rules.keys().collect();
        keys.sort();
        for name in keys {
            if let Some(rule) = header_rules.get(name) {
                if let Some(val) = get_header_case_insensitive(req, name) {
                    validate_single_param("header", name, val, rule)?;
                }
            }
        }
    }

    if let Some(query_rules) = &validation.query_params {
        let mut keys: Vec<&String> = query_rules.keys().collect();
        keys.sort();
        for name in keys {
            if let Some(rule) = query_rules.get(name) {
                if let Some(val) = query_map.get(name) {
                    validate_single_param("query parameter", name, val, rule)?;
                }
            }
        }
    }

    if let Some(path_rules) = &validation.path_params {
        let mut keys: Vec<&String> = path_rules.keys().collect();
        keys.sort();
        for name in keys {
            if let Some(rule) = path_rules.get(name) {
                if let Some(val) = path_params.get(name) {
                    validate_single_param("path parameter", name, val, rule)?;
                }
            }
        }
    }

    if let Some(allowed_cts) = &validation.body_allowed_content_types {
        if !allowed_cts.is_empty() {
            let has_body_method = matches!(
                req.method,
                http::Method::POST | http::Method::PUT | http::Method::PATCH
            );
            let raw_ct = get_header_case_insensitive(req, "content-type");
            if has_body_method || raw_ct.is_some() {
                let media_type = raw_ct
                    .and_then(|v| v.split(';').next())
                    .map(str::trim)
                    .unwrap_or("");
                let matched = allowed_cts.iter().any(|allowed| {
                    let candidate = allowed.split(';').next().unwrap_or("").trim();
                    !candidate.is_empty() && media_type.eq_ignore_ascii_case(candidate)
                });
                if !matched {
                    return Err(ParameterValidationError {
                        message: format!(
                            "Unsupported Content-Type '{}'; allowed: {}",
                            if media_type.is_empty() {
                                "<missing>"
                            } else {
                                media_type
                            },
                            allowed_cts.join(", ")
                        ),
                    });
                }
            }
        }
    }

    Ok(())
}

/// Validates that a JSON request payload is a valid JSON object containing all
/// configured `body_required_fields` (supporting dot-separated paths like `customer.email`).
pub fn validate_json_body_fields(
    body: &[u8],
    required_fields: &[String],
) -> std::result::Result<(), ParameterValidationError> {
    if required_fields.is_empty() {
        return Ok(());
    }
    if body.is_empty() {
        return Err(ParameterValidationError {
            message: format!(
                "Request JSON body is required (missing fields: {})",
                required_fields.join(", ")
            ),
        });
    }
    let parsed: Value = serde_json::from_slice(body).map_err(|_| ParameterValidationError {
        message: "Request body must be valid JSON".to_string(),
    })?;
    if !parsed.is_object() {
        return Err(ParameterValidationError {
            message: "Request JSON body must be a JSON object".to_string(),
        });
    }

    for field in required_fields {
        let trimmed = field.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut cursor = &parsed;
        let mut found = true;
        for segment in trimmed.split('.') {
            match cursor.as_object().and_then(|obj| obj.get(segment)) {
                Some(next) if !next.is_null() => {
                    cursor = next;
                }
                _ => {
                    found = false;
                    break;
                }
            }
        }
        if !found {
            return Err(ParameterValidationError {
                message: format!("Missing required JSON body field '{trimmed}'"),
            });
        }
    }

    Ok(())
}

fn get_header_case_insensitive<'a>(req: &'a RequestHeader, target: &str) -> Option<&'a str> {
    req.headers.iter().find_map(|(name, value)| {
        if name.as_str().eq_ignore_ascii_case(target) {
            value.to_str().ok()
        } else {
            None
        }
    })
}

fn parse_decoded_query_map(raw_query: Option<&str>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(raw) = raw_query else {
        return map;
    };
    for segment in raw.split('&') {
        if segment.is_empty() {
            continue;
        }
        let (k, v) = match segment.split_once('=') {
            Some((k, v)) => (percent_decode_query(k), percent_decode_query(v)),
            None => (percent_decode_query(segment), String::new()),
        };
        map.entry(k).or_insert(v);
    }
    map
}

fn validate_single_param(
    scope: &str,
    name: &str,
    value: &str,
    rule: &ParameterRule,
) -> std::result::Result<(), ParameterValidationError> {
    let mut parsed_num: Option<f64> = None;

    if let Some(param_type) = rule.param_type {
        match param_type {
            ParamType::String => {}
            ParamType::Integer => {
                let parsed = value
                    .trim()
                    .parse::<i64>()
                    .map_err(|_| ParameterValidationError {
                        message: format!("Invalid {scope} '{name}': expected integer"),
                    })?;
                parsed_num = Some(parsed as f64);
            }
            ParamType::Number => {
                let parsed = value
                    .trim()
                    .parse::<f64>()
                    .map_err(|_| ParameterValidationError {
                        message: format!("Invalid {scope} '{name}': expected number"),
                    })?;
                if !parsed.is_finite() {
                    return Err(ParameterValidationError {
                        message: format!("Invalid {scope} '{name}': expected finite number"),
                    });
                }
                parsed_num = Some(parsed);
            }
            ParamType::Boolean => {
                if !matches!(value.trim().to_ascii_lowercase().as_str(), "true" | "false") {
                    return Err(ParameterValidationError {
                        message: format!("Invalid {scope} '{name}': expected boolean"),
                    });
                }
            }
        }
    }

    if let Some(enum_values) = &rule.enum_values {
        if !enum_values.is_empty() && !enum_values.iter().any(|allowed| allowed == value) {
            return Err(ParameterValidationError {
                message: format!(
                    "Invalid {scope} '{name}': must be one of [{}]",
                    enum_values.join(", ")
                ),
            });
        }
    }

    if let Some(pattern) = rule.pattern.as_deref() {
        if !pattern.is_empty() {
            if let Ok(re) = Regex::new(pattern) {
                if !re.is_match(value) {
                    return Err(ParameterValidationError {
                        message: format!(
                            "Invalid {scope} '{name}': does not match required pattern"
                        ),
                    });
                }
            }
        }
    }

    if rule.min.is_some() || rule.max.is_some() {
        let metric = match rule.param_type {
            Some(ParamType::Integer | ParamType::Number) => parsed_num,
            _ => Some(value.chars().count() as f64),
        };
        if let Some(val) = metric {
            if let Some(min) = rule.min {
                if val < min {
                    return Err(ParameterValidationError {
                        message: format!("Invalid {scope} '{name}': below minimum {min}"),
                    });
                }
            }
            if let Some(max) = rule.max {
                if val > max {
                    return Err(ParameterValidationError {
                        message: format!("Invalid {scope} '{name}': exceeds maximum {max}"),
                    });
                }
            }
        }
    }

    Ok(())
}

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
                ip_allowlist: Vec::new(),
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
                        traffic_split: None,
                        service_discovery: None,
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
                        traffic_split: None,
                        service_discovery: None,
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
            validation: None,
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

    #[tokio::test]
    async fn parameter_validation_and_whitelist_validates_headers_query_path_and_json_body() {
        let (upstream_addr, hits) = spawn_header_echo_upstream().await;

        let mut query_params = HashMap::new();
        query_params.insert(
            "limit".to_string(),
            ParameterRule {
                param_type: Some(ParamType::Integer),
                min: Some(1.0),
                max: Some(100.0),
                ..Default::default()
            },
        );
        query_params.insert(
            "env".to_string(),
            ParameterRule {
                param_type: Some(ParamType::String),
                enum_values: Some(vec!["dev".to_string(), "prod".to_string()]),
                ..Default::default()
            },
        );

        let mut path_params = HashMap::new();
        path_params.insert(
            "order_id".to_string(),
            ParameterRule {
                param_type: Some(ParamType::String),
                pattern: Some("^ord-[0-9]+$".to_string()),
                ..Default::default()
            },
        );

        let validation = RequestValidationConfig {
            required_headers: Some(vec!["X-Tenant-Id".to_string()]),
            required_query: Some(vec!["limit".to_string()]),
            header_params: None,
            query_params: Some(query_params),
            path_params: Some(path_params),
            body_allowed_content_types: Some(vec!["application/json".to_string()]),
            body_required_fields: Some(vec!["amount".to_string(), "customer.email".to_string()]),
        };

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "d".repeat(64)),
            generated_at: "2026-12-16T23:30:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![RouteSpec {
                route_id: "rt_validated_order".to_string(),
                api_id: "api_orders_v1".to_string(),
                protocol: None,
                method: HttpMethod::Post,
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
                    identify_and_authorize: None,
                    request_processing: Some(RequestProcessingPolicy {
                        validation: Some(validation),
                        ..Default::default()
                    }),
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

        // 1) Missing required header X-Tenant-Id -> 400 RFC 7807
        let (s1, h1, b1) = send_raw(
            proxy_addr,
            "POST /v1/orders/ord-12?limit=10 HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
        )
        .await;
        assert_eq!(s1, 400);
        assert!(h1
            .to_ascii_lowercase()
            .contains("content-type: application/problem+json"));
        assert!(b1.contains("parameter-validation-failed"));
        assert!(b1.contains("X-Tenant-Id"));

        // 2) Invalid path regex (order_id must match ^ord-[0-9]+$) -> 400
        let (s2, _, b2) = send_raw(
            proxy_addr,
            "POST /v1/orders/bad-id?limit=10 HTTP/1.1\r\nHost: localhost\r\nX-Tenant-Id: acme\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
        )
        .await;
        assert_eq!(s2, 400);
        assert!(b2.contains("order_id"));

        // 3) Query param exceeds max (limit=500 > 100) -> 400
        let (s3, _, b3) = send_raw(
            proxy_addr,
            "POST /v1/orders/ord-12?limit=500 HTTP/1.1\r\nHost: localhost\r\nX-Tenant-Id: acme\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
        )
        .await;
        assert_eq!(s3, 400);
        assert!(b3.contains("limit"));

        // 4) Wrong Content-Type -> 400 (all 4 header/query/path/CT failures short-circuit before upstream)
        let (s4, _, b4) = send_raw(
            proxy_addr,
            "POST /v1/orders/ord-12?limit=10 HTTP/1.1\r\nHost: localhost\r\nX-Tenant-Id: acme\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi",
        )
        .await;
        assert_eq!(s4, 400);
        assert!(b4.contains("Content-Type"));
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // 5) Missing required JSON body nested field customer.email -> 400 RFC 7807
        let bad_json = r#"{"amount":42}"#;
        let req5 = format!(
            "POST /v1/orders/ord-12?limit=10&env=prod HTTP/1.1\r\nHost: localhost\r\nX-Tenant-Id: acme\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            bad_json.len(),
            bad_json
        );
        let (s5, h5, b5) = send_raw(proxy_addr, &req5).await;
        assert_eq!(s5, 400);
        assert!(h5
            .to_ascii_lowercase()
            .contains("content-type: application/problem+json"));
        assert!(b5.contains("parameter-validation-failed"));
        assert!(b5.contains("customer.email"));

        // 6) Valid request passes all checks and reaches upstream -> 200 OK
        let good_json = r#"{"amount":42,"customer":{"email":"a@b.com"}}"#;
        let req6 = format!(
            "POST /v1/orders/ord-12?limit=10&env=prod HTTP/1.1\r\nHost: localhost\r\nX-Tenant-Id: acme\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            good_json.len(),
            good_json
        );
        let (s6, _, _b6) = send_raw(proxy_addr, &req6).await;
        assert_eq!(s6, 200);
        assert!(hits.load(Ordering::SeqCst) >= 1);

        let _ = shutdown_tx.send(true);
    }
}
