use crate::config::{
    LoadBalancerAlgorithm, RouteSpec, RoutingPolicy, RoutingStrategy, UpstreamTarget,
};
use http::Uri;
use pingora::upstreams::peer::HttpPeer;
use pingora::{Error, ErrorType};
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
/// algorithm (`STRAIGHT_THROUGH`, `ROUND_ROBIN`, or `WEIGHTED_ROUND_ROBIN`).
pub fn select_upstream<'a>(
    route_id: &str,
    policy: &'a RoutingPolicy,
    sequence: usize,
) -> Result<&'a UpstreamTarget, RoutingError> {
    if policy.upstreams.is_empty() {
        return Err(RoutingError::NoUpstreams {
            route_id: route_id.to_string(),
        });
    }

    match policy.strategy {
        RoutingStrategy::StraightThrough => Ok(&policy.upstreams[0]),
        RoutingStrategy::LoadBalancer | RoutingStrategy::Conditional | RoutingStrategy::Dynamic => {
            if policy.upstreams.len() == 1 {
                return Ok(&policy.upstreams[0]);
            }

            match policy.algorithm {
                Some(LoadBalancerAlgorithm::RoundRobin) => {
                    let idx = sequence % policy.upstreams.len();
                    Ok(&policy.upstreams[idx])
                }
                Some(LoadBalancerAlgorithm::WeightedRoundRobin)
                | Some(LoadBalancerAlgorithm::LeastConn)
                | None => select_weighted_round_robin(&policy.upstreams, sequence),
            }
        }
    }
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
    let policy = &route.effective_policy.routing;
    let target = select_upstream(&route.route_id, policy, sequence)
        .map_err(|err| Error::explain(ErrorType::InternalError, err.to_string()))?
        .clone();

    let endpoint = parse_upstream_url(&target.url)
        .map_err(|err| Error::explain(ErrorType::ConnectError, err.to_string()))?;

    let mut peer = HttpPeer::new(endpoint.sock_addr, endpoint.tls, endpoint.sni.clone());
    let connect_timeout = Duration::from_millis(policy.connect_timeout_ms);
    let read_timeout = Duration::from_millis(policy.read_timeout_ms);
    peer.options.connection_timeout = Some(connect_timeout);
    peer.options.total_connection_timeout = Some(connect_timeout);
    peer.options.read_timeout = Some(read_timeout);
    peer.options.write_timeout = Some(read_timeout);

    Ok((Box::new(peer), target, endpoint))
}

/// Computes the upstream path-and-query after applying optional `strip_prefix`
/// and prepending any upstream `base_path`.
pub fn rewrite_upstream_path(
    orig_path: &str,
    orig_query: Option<&str>,
    strip_prefix: Option<&str>,
    upstream_base_path: &str,
) -> String {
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

    let combined_path = if upstream_base_path.is_empty() {
        stripped.to_string()
    } else if stripped == "/" {
        upstream_base_path.to_string()
    } else {
        format!("{upstream_base_path}{stripped}")
    };

    match orig_query {
        Some(query) if !query.is_empty() => format!("{combined_path}?{query}"),
        _ => combined_path,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        ConfigSnapshot, EffectivePolicy, ErrorFormat, ErrorHandlingPolicy, GlobalThreatProtection,
        HttpMethod, MockConfig, TransportPolicy,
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
                identify_and_authorize: None,
                request_processing: None,
                routing,
                traffic_monitoring: None,
                response_processing: None,
                error_handling: ErrorHandlingPolicy {
                    format: ErrorFormat::Rfc7807,
                    hide_upstream_details: true,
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
}
