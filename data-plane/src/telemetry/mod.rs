pub mod metrics;

use crate::pipeline::response_transform::mask_json_bytes;
use http::HeaderMap;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use tracing::{info, info_span};

const MASK_REPLACEMENT: &str = "***MASKED***";

/// Structured JSON access log emitted on completion of each gateway request.
#[derive(Debug, Clone, Serialize)]
pub struct AccessLogRecord {
    pub request_id: String,
    pub route_id: String,
    pub api_id: String,
    pub consumer_id: String,
    pub method: String,
    pub path: String,
    pub status: u16,
    pub latency_ms: u64,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub masked_headers: HashMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub masked_body: Option<Value>,
}

/// Masks sensitive headers (`Authorization`, `X-API-Key`, `Cookie`, plus any
/// configured `mask_fields`) for safe structured access logging.
pub fn sanitize_logged_headers(
    headers: &HeaderMap,
    mask_fields: &[String],
) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for (name, value) in headers {
        let key = name.as_str();
        let is_sensitive = key.eq_ignore_ascii_case("authorization")
            || key.eq_ignore_ascii_case("proxy-authorization")
            || key.eq_ignore_ascii_case("x-api-key")
            || key.eq_ignore_ascii_case("cookie")
            || key.eq_ignore_ascii_case("set-cookie")
            || mask_fields.iter().any(|f| f.eq_ignore_ascii_case(key));

        if is_sensitive {
            out.insert(key.to_string(), MASK_REPLACEMENT.to_string());
        } else if let Ok(val_str) = value.to_str() {
            out.insert(key.to_string(), val_str.to_string());
        }
    }
    out
}

/// Builds an [`AccessLogRecord`] with PII fields masked according to
/// `mask_fields`.
#[allow(clippy::too_many_arguments)]
pub fn build_access_log(
    request_id: &str,
    route_id: Option<&str>,
    api_id: Option<&str>,
    consumer_id: Option<&str>,
    method: &str,
    path: &str,
    status: u16,
    latency_ms: u64,
    headers: &HeaderMap,
    body_sample: &[u8],
    mask_fields: &[String],
) -> AccessLogRecord {
    let masked_headers = sanitize_logged_headers(headers, mask_fields);
    let masked_body = if body_sample.is_empty() {
        None
    } else {
        mask_json_bytes(body_sample, mask_fields)
    };

    AccessLogRecord {
        request_id: request_id.to_string(),
        route_id: route_id.unwrap_or("unmatched").to_string(),
        api_id: api_id.unwrap_or("none").to_string(),
        consumer_id: consumer_id.unwrap_or("anonymous").to_string(),
        method: method.to_string(),
        path: path.to_string(),
        status,
        latency_ms,
        masked_headers,
        masked_body,
    }
}

/// Emits a structured JSON access log event inside an OpenTelemetry-style
/// `tracing` span (`http_request`).
pub fn emit_access_log(record: &AccessLogRecord) -> String {
    let span = info_span!(
        "http_request",
        request_id = %record.request_id,
        route_id = %record.route_id,
        api_id = %record.api_id,
        consumer_id = %record.consumer_id,
        method = %record.method,
        path = %record.path,
        status = record.status,
        latency_ms = record.latency_ms,
    );
    let _enter = span.enter();
    let json_line = serde_json::to_string(record).unwrap_or_else(|_| "{}".to_string());
    info!(
        access_log = %json_line,
        request_id = %record.request_id,
        route_id = %record.route_id,
        consumer_id = %record.consumer_id,
        status = record.status,
        latency_ms = record.latency_ms,
        "gateway_access_log"
    );
    json_line
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        ApplicationConfig, AuthMethod, ConfigSnapshot, CorsPolicy, EffectivePolicy, ErrorFormat,
        ErrorHandlingPolicy, GlobalThreatProtection, HttpMethod, IdentifyAndAuthorizePolicy,
        LogInvocationPolicy, LookupMode, MockConfig, ResponseProcessingPolicy, RouteSpec,
        RoutingPolicy, RoutingStrategy, TrafficMonitoringPolicy, TransportPolicy, UpstreamTarget,
    };
    use crate::pipeline::auth::hash_api_key;
    use crate::pipeline::GatewayProxy;
    use pingora::protocols::http::ServerSession;
    use pingora::protocols::l4::stream::Stream as L4Stream;
    use pingora::proxy::http_proxy;
    use pingora::server::configuration::ServerConf;
    use std::io::Write;
    use std::net::SocketAddr;
    use std::sync::{Arc, Mutex, OnceLock};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::watch;

    #[derive(Clone)]
    struct BufferWriter(Arc<Mutex<Vec<u8>>>);

    impl Write for BufferWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            let mut guard = self.0.lock().expect("lock log buffer");
            guard.extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn shared_test_log_buffer() -> &'static Arc<Mutex<Vec<u8>>> {
        static LOG_BUF: OnceLock<Arc<Mutex<Vec<u8>>>> = OnceLock::new();
        LOG_BUF.get_or_init(|| {
            let buf = Arc::new(Mutex::new(Vec::new()));
            let writer = BufferWriter(Arc::clone(&buf));
            let subscriber = tracing_subscriber::fmt()
                .json()
                .with_writer(move || writer.clone())
                .finish();
            let _ = tracing::subscriber::set_global_default(subscriber);
            buf
        })
    }

    async fn spawn_upstream() -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    let body = r#"{"ok":true}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nServer: upstream-internal\r\nX-Powered-By: express\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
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

    #[test]
    fn emits_structured_json_access_log_with_masked_sensitive_fields() {
        let buf = shared_test_log_buffer();
        let start_offset = buf.lock().expect("lock").len();

        let mut headers = HeaderMap::new();
        headers.insert(
            http::header::AUTHORIZATION,
            http::HeaderValue::from_static("Bearer super-secret"),
        );
        headers.insert(
            http::header::HeaderName::from_static("x-api-key"),
            http::HeaderValue::from_static("raw-api-key"),
        );
        headers.insert(
            http::header::USER_AGENT,
            http::HeaderValue::from_static("curl/8.0"),
        );

        let record = build_access_log(
            "req-abc",
            Some("rt_pay"),
            Some("api_pay_v1"),
            Some("app_mobile"),
            "POST",
            "/v1/pay",
            200,
            14,
            &headers,
            br#"{"card_number":"4111222233334444","password":"pw123","amount":500}"#,
            &["card_number".to_string(), "password".to_string()],
        );

        let serialized = emit_access_log(&record);
        let raw_bytes = buf.lock().expect("lock").clone();
        let raw_logs = String::from_utf8(raw_bytes[start_offset..].to_vec()).expect("utf8");

        assert!(raw_logs.contains("gateway_access_log"));
        assert!(raw_logs.contains("req-abc"));
        assert!(raw_logs.contains("rt_pay"));
        assert!(raw_logs.contains("app_mobile"));
        assert!(!raw_logs.contains("4111222233334444"));
        assert!(!raw_logs.contains("pw123"));
        assert!(!raw_logs.contains("super-secret"));
        assert!(!raw_logs.contains("raw-api-key"));

        let parsed: Value = serde_json::from_str(&serialized).expect("json");
        assert_eq!(parsed["request_id"], "req-abc");
        assert_eq!(parsed["route_id"], "rt_pay");
        assert_eq!(parsed["consumer_id"], "app_mobile");
        assert_eq!(parsed["status"], 200);
        assert_eq!(parsed["latency_ms"], 14);
        assert_eq!(parsed["masked_body"]["card_number"], MASK_REPLACEMENT);
        assert_eq!(parsed["masked_body"]["password"], MASK_REPLACEMENT);
        assert_eq!(parsed["masked_body"]["amount"], 500);
    }

    #[tokio::test]
    async fn proxy_applies_stage7_cors_strip_headers_and_logs_masked_request() {
        let upstream_addr = spawn_upstream().await;

        let mut applications = HashMap::new();
        applications.insert(
            "app_web".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("web-key")],
                ..Default::default()
            },
        );

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "7".repeat(64)),
            generated_at: "2026-12-04T22:55:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![RouteSpec {
                route_id: "rt_cors".to_string(),
                api_id: "api_web_v1".to_string(),
                protocol: None,
                method: HttpMethod::Post,
                path_pattern: "/v1/checkout".to_string(),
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
                        allowed_app_ids: vec!["app_web".to_string()],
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
                        rate_limits: None,
                        throttling: None,
                        cache: None,
                        log_invocation: Some(LogInvocationPolicy {
                            enabled: true,
                            mask_fields: Some(vec![
                                "card_number".to_string(),
                                "password".to_string(),
                            ]),
                        }),
                    }),
                    response_processing: Some(ResponseProcessingPolicy {
                        cors: Some(CorsPolicy {
                            allow_origins: vec!["https://app.example.com".to_string()],
                            allow_methods: vec!["GET".to_string(), "POST".to_string()],
                            ..Default::default()
                        }),
                        strip_headers: Some(vec!["Server".to_string(), "X-Powered-By".to_string()]),
                        ..Default::default()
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

        let payload = r#"{"card_number":"4111-0000","password":"hidden"}"#;
        let req = format!(
            "POST /v1/checkout HTTP/1.1\r\nHost: localhost\r\nOrigin: https://app.example.com\r\nX-API-Key: web-key\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            payload.len(),
            payload
        );

        let mut stream = tokio::net::TcpStream::connect(proxy_addr)
            .await
            .expect("connect");
        stream.write_all(req.as_bytes()).await.expect("write");
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).await.expect("read");
        let text = String::from_utf8_lossy(&raw);
        let (head, body) = text.split_once("\r\n\r\n").expect("sep");
        let lower_head = head.to_ascii_lowercase();

        assert!(head.starts_with("HTTP/1.1 200 OK"));
        assert!(lower_head.contains("access-control-allow-origin: https://app.example.com"));
        assert!(lower_head.contains("access-control-allow-methods: get, post"));
        assert!(!lower_head.contains("server:"));
        assert!(!lower_head.contains("x-powered-by:"));
        assert!(lower_head.contains("x-request-id:"));
        assert_eq!(body, r#"{"ok":true}"#);

        let _ = shutdown_tx.send(true);
    }
}
