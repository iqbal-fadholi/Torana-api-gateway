use crate::config::state::SharedGatewayState;
use crate::pipeline::resilience::CircuitBreakerRegistry;
use crate::pipeline::traffic::RedisTrafficClient;
use async_trait::async_trait;
use pingora::server::ShutdownWatch;
use pingora::services::background::BackgroundService;
use serde::Serialize;
use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tracing::{error, info};

const DEFAULT_ADMIN_ADDR: &str = "127.0.0.1:9090";

/// Standard Prometheus histogram upper bounds in seconds (plus `+Inf`).
const DURATION_BUCKET_BOUNDS: [f64; 11] = [
    0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0,
];

/// Lock-free atomic metrics registry exposed on the Data Plane admin `/metrics` endpoint.
#[derive(Debug)]
pub struct GatewayMetrics {
    started_at: Instant,
    requests_2xx: AtomicU64,
    requests_3xx: AtomicU64,
    requests_4xx: AtomicU64,
    requests_5xx: AtomicU64,
    requests_other: AtomicU64,
    upstream_errors_total: AtomicU64,
    cache_hits_total: AtomicU64,
    duration_buckets: [AtomicU64; 11],
    duration_inf_bucket: AtomicU64,
    duration_count: AtomicU64,
    duration_sum_micros: AtomicU64,
}

impl Default for GatewayMetrics {
    fn default() -> Self {
        Self {
            started_at: Instant::now(),
            requests_2xx: AtomicU64::new(0),
            requests_3xx: AtomicU64::new(0),
            requests_4xx: AtomicU64::new(0),
            requests_5xx: AtomicU64::new(0),
            requests_other: AtomicU64::new(0),
            upstream_errors_total: AtomicU64::new(0),
            cache_hits_total: AtomicU64::new(0),
            duration_buckets: std::array::from_fn(|_| AtomicU64::new(0)),
            duration_inf_bucket: AtomicU64::new(0),
            duration_count: AtomicU64::new(0),
            duration_sum_micros: AtomicU64::new(0),
        }
    }
}

impl GatewayMetrics {
    /// Records one completed gateway request into lock-free status counters and duration buckets.
    pub fn record_request(&self, status: u16, elapsed: Duration) {
        match status {
            200..=299 => {
                self.requests_2xx.fetch_add(1, Ordering::Relaxed);
            }
            300..=399 => {
                self.requests_3xx.fetch_add(1, Ordering::Relaxed);
            }
            400..=499 => {
                self.requests_4xx.fetch_add(1, Ordering::Relaxed);
            }
            500..=599 => {
                self.requests_5xx.fetch_add(1, Ordering::Relaxed);
            }
            _ => {
                self.requests_other.fetch_add(1, Ordering::Relaxed);
            }
        }

        let secs = elapsed.as_secs_f64();
        let micros = u64::try_from(elapsed.as_micros()).unwrap_or(u64::MAX);
        self.duration_sum_micros
            .fetch_add(micros, Ordering::Relaxed);
        self.duration_count.fetch_add(1, Ordering::Relaxed);
        self.duration_inf_bucket.fetch_add(1, Ordering::Relaxed);

        for (idx, bound) in DURATION_BUCKET_BOUNDS.iter().enumerate() {
            if secs <= *bound {
                self.duration_buckets[idx].fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    /// Increments the upstream proxy/connectivity error counter.
    pub fn record_upstream_error(&self) {
        self.upstream_errors_total.fetch_add(1, Ordering::Relaxed);
    }

    /// Increments the Stage 6 Redis response cache hit counter.
    pub fn record_cache_hit(&self) {
        self.cache_hits_total.fetch_add(1, Ordering::Relaxed);
    }

    /// Returns the elapsed uptime of this Data Plane instance in whole seconds.
    pub fn uptime_secs(&self) -> u64 {
        self.started_at.elapsed().as_secs()
    }

    /// Reads resident set size in megabytes from `/proc/self/statm` when running on Linux.
    pub fn process_rss_mb() -> Option<f64> {
        let statm = std::fs::read_to_string("/proc/self/statm").ok()?;
        let resident_pages: u64 = statm.split_whitespace().nth(1)?.parse().ok()?;
        let bytes = resident_pages.saturating_mul(4096);
        Some((bytes as f64 / (1024.0 * 1024.0) * 10.0).round() / 10.0)
    }

    /// Serializes current counters, histograms, and runtime config metadata in
    /// Prometheus text exposition format (`text/plain; version=0.0.4`).
    pub fn render_prometheus(&self, config_version: u64, route_count: usize) -> String {
        let mut out = String::with_capacity(1024);

        let r2 = self.requests_2xx.load(Ordering::Relaxed);
        let r3 = self.requests_3xx.load(Ordering::Relaxed);
        let r4 = self.requests_4xx.load(Ordering::Relaxed);
        let r5 = self.requests_5xx.load(Ordering::Relaxed);
        let ro = self.requests_other.load(Ordering::Relaxed);

        let _ = writeln!(
            out,
            "# HELP gateway_requests_total Total HTTP requests handled by the gateway data plane."
        );
        let _ = writeln!(out, "# TYPE gateway_requests_total counter");
        let _ = writeln!(out, "gateway_requests_total{{status_class=\"2xx\"}} {r2}");
        let _ = writeln!(out, "gateway_requests_total{{status_class=\"3xx\"}} {r3}");
        let _ = writeln!(out, "gateway_requests_total{{status_class=\"4xx\"}} {r4}");
        let _ = writeln!(out, "gateway_requests_total{{status_class=\"5xx\"}} {r5}");
        let _ = writeln!(out, "gateway_requests_total{{status_class=\"other\"}} {ro}");

        let _ = writeln!(
            out,
            "# HELP gateway_request_duration_seconds End-to-end gateway request duration in seconds."
        );
        let _ = writeln!(out, "# TYPE gateway_request_duration_seconds histogram");
        for (idx, bound) in DURATION_BUCKET_BOUNDS.iter().enumerate() {
            let count = self.duration_buckets[idx].load(Ordering::Relaxed);
            let _ = writeln!(
                out,
                "gateway_request_duration_seconds_bucket{{le=\"{bound}\"}} {count}"
            );
        }
        let inf = self.duration_inf_bucket.load(Ordering::Relaxed);
        let _ = writeln!(
            out,
            "gateway_request_duration_seconds_bucket{{le=\"+Inf\"}} {inf}"
        );
        let sum_secs = self.duration_sum_micros.load(Ordering::Relaxed) as f64 / 1_000_000.0;
        let total_count = self.duration_count.load(Ordering::Relaxed);
        let _ = writeln!(out, "gateway_request_duration_seconds_sum {sum_secs:.6}");
        let _ = writeln!(out, "gateway_request_duration_seconds_count {total_count}");

        let upstream_errs = self.upstream_errors_total.load(Ordering::Relaxed);
        let _ = writeln!(
            out,
            "# HELP gateway_upstream_errors_total Total upstream proxy or 5xx failure responses."
        );
        let _ = writeln!(out, "# TYPE gateway_upstream_errors_total counter");
        let _ = writeln!(out, "gateway_upstream_errors_total {upstream_errs}");

        let cache_hits = self.cache_hits_total.load(Ordering::Relaxed);
        let _ = writeln!(
            out,
            "# HELP gateway_cache_hits_total Total gateway Stage 6 response cache hits."
        );
        let _ = writeln!(out, "# TYPE gateway_cache_hits_total counter");
        let _ = writeln!(out, "gateway_cache_hits_total {cache_hits}");

        let _ = writeln!(
            out,
            "# HELP gateway_config_version Active ConfigSnapshot version loaded in memory."
        );
        let _ = writeln!(out, "# TYPE gateway_config_version gauge");
        let _ = writeln!(out, "gateway_config_version {config_version}");

        let _ = writeln!(
            out,
            "# HELP gateway_routes_loaded Number of compiled routes currently active in ArcSwap state."
        );
        let _ = writeln!(out, "# TYPE gateway_routes_loaded gauge");
        let _ = writeln!(out, "gateway_routes_loaded {route_count}");

        out
    }
}

/// Resolves the admin HTTP listen socket from `GATEWAY_ADMIN_ADDR` (defaults to `127.0.0.1:9090`).
pub fn admin_addr_from_env() -> String {
    std::env::var("GATEWAY_ADMIN_ADDR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_ADMIN_ADDR.to_string())
}

/// Collects configured unique upstream target URLs from the active runtime snapshot.
fn collect_configured_upstreams(state: &SharedGatewayState) -> Vec<String> {
    let current = state.load();
    let mut urls = BTreeSet::new();
    for route in &current.snapshot.routes {
        for target in &route.effective_policy.routing.upstreams {
            if !target.url.trim().is_empty() {
                urls.insert(target.url.trim().to_string());
            }
        }
        if let Some(conditions) = &route.effective_policy.routing.conditions {
            for cond in conditions {
                for target in &cond.upstreams {
                    if !target.url.trim().is_empty() {
                        urls.insert(target.url.trim().to_string());
                    }
                }
            }
        }
    }
    urls.into_iter().collect()
}

#[derive(Debug, Serialize)]
pub struct AdminUpstreamHealth {
    pub healthy: usize,
    pub total: usize,
    pub open_circuits: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct AdminStatusResponse {
    pub status: &'static str,
    pub uptime_secs: u64,
    pub active_snapshot_version: u64,
    pub routes_loaded: usize,
    pub cpu_usage_pct: f32,
    pub memory_used_mb: u64,
    pub memory_total_mb: u64,
    pub process_rss_mb: f64,
    pub redis_connected: bool,
    pub upstream_health: AdminUpstreamHealth,
}

/// Samples OS CPU/RAM and current process RSS using `sysinfo`.
pub fn sample_host_metrics(sys: &mut System) -> (f32, u64, u64, f64) {
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    let pid = Pid::from_u32(std::process::id());
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing().with_memory(),
    );

    let cpu_usage_pct = (sys.global_cpu_usage() * 10.0).round() / 10.0;
    let memory_used_mb = sys.used_memory() / (1024 * 1024);
    let memory_total_mb = sys.total_memory() / (1024 * 1024);
    let process_rss_mb = sys
        .process(pid)
        .map(|p| ((p.memory() as f64 / (1024.0 * 1024.0)) * 10.0).round() / 10.0)
        .or_else(GatewayMetrics::process_rss_mb)
        .unwrap_or(0.0);

    (
        cpu_usage_pct,
        memory_used_mb,
        memory_total_mb,
        process_rss_mb,
    )
}

/// Builds the full `/admin/status` JSON payload asynchronously (used off the proxy hot path).
pub async fn build_admin_status_payload(
    metrics: &GatewayMetrics,
    state: &SharedGatewayState,
    circuit_breaker: Option<&CircuitBreakerRegistry>,
    redis: Option<&RedisTrafficClient>,
    sys_mutex: Option<&Mutex<System>>,
) -> AdminStatusResponse {
    let current = state.load();
    let configured_upstreams = collect_configured_upstreams(state);
    let (healthy, total, open_circuits) = match circuit_breaker {
        Some(cb) => cb.upstream_health_summary(&configured_upstreams),
        None => (
            configured_upstreams.len(),
            configured_upstreams.len(),
            Vec::new(),
        ),
    };

    let redis_connected = match redis {
        Some(client) => client.ping().await,
        None => false,
    };

    let (cpu_usage_pct, memory_used_mb, memory_total_mb, process_rss_mb) = match sys_mutex {
        Some(mtx) => match mtx.lock() {
            Ok(mut guard) => sample_host_metrics(&mut guard),
            Err(_) => (0.0, 0, 0, GatewayMetrics::process_rss_mb().unwrap_or(0.0)),
        },
        None => {
            let mut tmp = System::new();
            sample_host_metrics(&mut tmp)
        }
    };

    AdminStatusResponse {
        status: "ONLINE",
        uptime_secs: metrics.uptime_secs(),
        active_snapshot_version: current.version(),
        routes_loaded: current.route_count(),
        cpu_usage_pct,
        memory_used_mb,
        memory_total_mb,
        process_rss_mb,
        redis_connected,
        upstream_health: AdminUpstreamHealth {
            healthy,
            total,
            open_circuits,
        },
    }
}

/// Builds an HTTP/1.1 response wire buffer for an admin request (`/metrics` or `/health`).
pub fn build_admin_http_response(
    request_line: &str,
    metrics: &GatewayMetrics,
    state: &SharedGatewayState,
) -> Vec<u8> {
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");
    let path = raw_target.split('?').next().unwrap_or("/");

    let current = state.load();
    if method.eq_ignore_ascii_case("GET") && path == "/metrics" {
        let body = metrics.render_prometheus(current.version(), current.route_count());
        return format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain; version=0.0.4; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        )
        .into_bytes();
    }

    if method.eq_ignore_ascii_case("GET") && (path == "/health" || path == "/healthz") {
        let rss_json = match GatewayMetrics::process_rss_mb() {
            Some(mb) => format!("{mb:.1}"),
            None => "null".to_string(),
        };
        let body = format!(
            "{{\"status\":\"ok\",\"config_version\":{},\"routes\":{},\"uptime_secs\":{},\"rss_mb\":{}}}",
            current.version(),
            current.route_count(),
            metrics.uptime_secs(),
            rss_json
        );
        return format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        )
        .into_bytes();
    }

    let body = "Not Found\n";
    format!(
        "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    )
    .into_bytes()
}

/// Handles a single incoming TCP connection on `GATEWAY_ADMIN_ADDR`.
pub async fn serve_admin_connection(
    mut stream: TcpStream,
    metrics: Arc<GatewayMetrics>,
    state: SharedGatewayState,
    circuit_breaker: Option<Arc<CircuitBreakerRegistry>>,
    redis: Option<Arc<RedisTrafficClient>>,
    sys_mutex: Option<Arc<Mutex<System>>>,
) {
    let mut buf = [0u8; 2048];
    let n = match tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf)).await {
        Ok(Ok(read_len)) if read_len > 0 => read_len,
        _ => return,
    };

    let req_text = String::from_utf8_lossy(&buf[..n]);
    let request_line = req_text.lines().next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");
    let path = raw_target.split('?').next().unwrap_or("/");

    let response = if method.eq_ignore_ascii_case("GET") && path == "/admin/status" {
        let status_payload = build_admin_status_payload(
            &metrics,
            &state,
            circuit_breaker.as_deref(),
            redis.as_deref(),
            sys_mutex.as_deref(),
        )
        .await;
        let body = serde_json::to_string(&status_payload).unwrap_or_else(|_| "{}".to_string());
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        )
        .into_bytes()
    } else {
        build_admin_http_response(request_line, &metrics, &state)
    };
    let _ = stream.write_all(&response).await;
    let _ = stream.shutdown().await;
}

/// Pingora background service exposing `/metrics`, `/health`, and `/admin/status` on `GATEWAY_ADMIN_ADDR`.
pub struct AdminMetricsService {
    listen_addr: String,
    metrics: Arc<GatewayMetrics>,
    state: SharedGatewayState,
    circuit_breaker: Option<Arc<CircuitBreakerRegistry>>,
    redis: Option<Arc<RedisTrafficClient>>,
    sys: Arc<Mutex<System>>,
}

impl AdminMetricsService {
    pub fn new(
        listen_addr: impl Into<String>,
        metrics: Arc<GatewayMetrics>,
        state: SharedGatewayState,
    ) -> Self {
        let mut sys = System::new();
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        Self {
            listen_addr: listen_addr.into(),
            metrics,
            state,
            circuit_breaker: None,
            redis: None,
            sys: Arc::new(Mutex::new(sys)),
        }
    }

    pub fn with_runtime_probes(
        mut self,
        circuit_breaker: Arc<CircuitBreakerRegistry>,
        redis: Arc<RedisTrafficClient>,
    ) -> Self {
        self.circuit_breaker = Some(circuit_breaker);
        self.redis = Some(redis);
        self
    }
}

#[async_trait]
impl BackgroundService for AdminMetricsService {
    async fn start(&self, mut shutdown: ShutdownWatch) {
        let listener = match TcpListener::bind(&self.listen_addr).await {
            Ok(l) => l,
            Err(err) => {
                error!(
                    admin_addr = %self.listen_addr,
                    error = %err,
                    "failed to bind Data Plane admin /metrics listener"
                );
                return;
            }
        };

        info!(
            admin_addr = %self.listen_addr,
            "Data Plane Prometheus admin endpoint listening on /metrics"
        );

        loop {
            tokio::select! {
                _ = shutdown.changed() => {
                    if *shutdown.borrow() {
                        break;
                    }
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((stream, _peer)) => {
                            let metrics = Arc::clone(&self.metrics);
                            let state = Arc::clone(&self.state);
                            let cb = self.circuit_breaker.clone();
                            let redis = self.redis.clone();
                            let sys = Arc::clone(&self.sys);
                            tokio::spawn(async move {
                                serve_admin_connection(stream, metrics, state, cb, redis, Some(sys)).await;
                            });
                        }
                        Err(err) => {
                            error!(error = %err, "admin /metrics listener accept error");
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn renders_all_required_prometheus_metrics() {
        let metrics = GatewayMetrics::default();
        metrics.record_request(200, Duration::from_millis(8));
        metrics.record_request(404, Duration::from_millis(3));
        metrics.record_request(502, Duration::from_millis(120));
        metrics.record_cache_hit();
        metrics.record_upstream_error();

        let text = metrics.render_prometheus(7, 4);
        assert!(text.contains("gateway_requests_total{status_class=\"2xx\"} 1"));
        assert!(text.contains("gateway_requests_total{status_class=\"4xx\"} 1"));
        assert!(text.contains("gateway_requests_total{status_class=\"5xx\"} 1"));
        assert!(text.contains("gateway_request_duration_seconds_bucket{le=\"0.005\"} 1"));
        assert!(text.contains("gateway_request_duration_seconds_bucket{le=\"0.01\"} 2"));
        assert!(text.contains("gateway_request_duration_seconds_bucket{le=\"+Inf\"} 3"));
        assert!(text.contains("gateway_request_duration_seconds_count 3"));
        assert!(text.contains("gateway_upstream_errors_total 1"));
        assert!(text.contains("gateway_cache_hits_total 1"));
        assert!(text.contains("gateway_config_version 7"));
        assert!(text.contains("gateway_routes_loaded 4"));
    }

    #[tokio::test]
    async fn serves_prometheus_metrics_over_tcp_listener() {
        let state = new_shared_state(GatewayRuntimeState::empty());
        let metrics = Arc::new(GatewayMetrics::default());
        metrics.record_request(200, Duration::from_millis(12));
        metrics.record_cache_hit();
        metrics.record_upstream_error();

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");

        let m_srv = Arc::clone(&metrics);
        let s_srv = Arc::clone(&state);
        let cb_srv = Arc::new(CircuitBreakerRegistry::default());
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                serve_admin_connection(
                    stream,
                    Arc::clone(&m_srv),
                    Arc::clone(&s_srv),
                    Some(Arc::clone(&cb_srv)),
                    None,
                    None,
                )
                .await;
            }
        });

        let mut client = TcpStream::connect(addr).await.expect("connect");
        client
            .write_all(b"GET /metrics HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .await
            .expect("write");
        let mut raw = Vec::new();
        client.read_to_end(&mut raw).await.expect("read");
        let text = String::from_utf8_lossy(&raw);

        assert!(text.starts_with("HTTP/1.1 200 OK"));
        assert!(text.contains("text/plain; version=0.0.4"));
        assert!(text.contains("gateway_requests_total{status_class=\"2xx\"} 1"));
        assert!(text.contains("gateway_request_duration_seconds_count 1"));
        assert!(text.contains("gateway_upstream_errors_total 1"));
        assert!(text.contains("gateway_cache_hits_total 1"));
        assert!(text.contains("gateway_config_version 0"));

        let mut health_client = TcpStream::connect(addr).await.expect("connect health");
        health_client
            .write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .await
            .expect("write health");
        let mut health_raw = Vec::new();
        health_client
            .read_to_end(&mut health_raw)
            .await
            .expect("read health");
        let health_text = String::from_utf8_lossy(&health_raw);
        assert!(health_text.starts_with("HTTP/1.1 200 OK"));
        assert!(health_text.contains("\"status\":\"ok\""));
        assert!(health_text.contains("\"uptime_secs\":"));

        let mut status_client = TcpStream::connect(addr)
            .await
            .expect("connect admin status");
        status_client
            .write_all(
                b"GET /admin/status HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
            )
            .await
            .expect("write admin status");
        let mut status_raw = Vec::new();
        status_client
            .read_to_end(&mut status_raw)
            .await
            .expect("read admin status");
        let status_text = String::from_utf8_lossy(&status_raw);
        assert!(status_text.starts_with("HTTP/1.1 200 OK"));
        assert!(status_text.contains("\"status\":\"ONLINE\""));
        assert!(status_text.contains("\"active_snapshot_version\":0"));
        assert!(status_text.contains("\"routes_loaded\":0"));
        assert!(status_text.contains("\"cpu_usage_pct\":"));
        assert!(status_text.contains("\"memory_total_mb\":"));
        assert!(status_text.contains("\"process_rss_mb\":"));
        assert!(status_text.contains("\"redis_connected\":"));
        assert!(status_text.contains("\"upstream_health\":"));
    }
}
