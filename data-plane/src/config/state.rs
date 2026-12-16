use crate::config::{ConfigError, ConfigSnapshot, GlobalThreatProtection, HttpMethod, RouteSpec};
use arc_swap::ArcSwap;
use matchit::Router;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// Result of matching an incoming HTTP method and path against the active
/// per-method radix tree.
#[derive(Debug, Clone, PartialEq)]
pub struct MatchedRoute<'a> {
    pub route: &'a RouteSpec,
    pub params: HashMap<String, String>,
}

/// Immutable runtime routing and policy snapshot held inside `ArcSwap`.
///
/// Readers on the hot path access this lock-free via `ArcSwap::load`.
pub struct GatewayRuntimeState {
    pub snapshot: ConfigSnapshot,
    pub routers_by_method: HashMap<HttpMethod, Router<RouteSpec>>,
    route_lb_counters: HashMap<String, AtomicUsize>,
}

impl GatewayRuntimeState {
    /// Builds an empty bootstrap state with no routes (used when no local
    /// snapshot file is configured yet).
    pub fn empty() -> Self {
        Self {
            snapshot: ConfigSnapshot {
                version: 0,
                checksum: format!("sha256:{}", "0".repeat(64)),
                generated_at: "1970-01-01T00:00:00Z".to_string(),
                global_threat_protection: GlobalThreatProtection::default(),
                routes: Vec::new(),
                applications: HashMap::new(),
            },
            routers_by_method: HashMap::new(),
            route_lb_counters: HashMap::new(),
        }
    }

    /// Validates `snapshot` and compiles per-HTTP-method `matchit::Router`
    /// radix trees from its route list.
    pub fn from_snapshot(snapshot: ConfigSnapshot) -> Result<Self, ConfigError> {
        snapshot.validate()?;

        let mut routers_by_method: HashMap<HttpMethod, Router<RouteSpec>> = HashMap::new();
        let mut route_lb_counters = HashMap::with_capacity(snapshot.routes.len());
        for route in &snapshot.routes {
            let router = routers_by_method.entry(route.method).or_default();
            router
                .insert(route.path_pattern.clone(), route.clone())
                .map_err(|source| ConfigError::RouteInsert {
                    route_id: route.route_id.clone(),
                    method: route.method,
                    path_pattern: route.path_pattern.clone(),
                    source,
                })?;
            route_lb_counters.insert(route.route_id.clone(), AtomicUsize::new(0));
        }

        Ok(Self {
            snapshot,
            routers_by_method,
            route_lb_counters,
        })
    }

    /// Loads and validates a [`ConfigSnapshot`] from disk and compiles its
    /// runtime state.
    pub fn from_file(path: impl AsRef<Path>) -> Result<Self, ConfigError> {
        let snapshot = ConfigSnapshot::from_file(path)?;
        Self::from_snapshot(snapshot)
    }

    /// Matches a request by typed [`HttpMethod`] and path, returning the
    /// matched [`RouteSpec`] and extracted path parameters (`{param}`).
    pub fn match_route(&self, method: HttpMethod, path: &str) -> Option<MatchedRoute<'_>> {
        let router = self.routers_by_method.get(&method)?;
        let matched = router.at(path).ok()?;
        let params = matched
            .params
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();

        Some(MatchedRoute {
            route: matched.value,
            params,
        })
    }

    /// Convenience wrapper that parses an HTTP method string before matching.
    pub fn match_route_str(&self, method: &str, path: &str) -> Option<MatchedRoute<'_>> {
        let parsed: HttpMethod = method.parse().ok()?;
        self.match_route(parsed, path)
    }

    /// Matches a request using an [`http::Method`] without allocating.
    pub fn match_route_http(&self, method: &http::Method, path: &str) -> Option<MatchedRoute<'_>> {
        let parsed = HttpMethod::from_http_method(method)?;
        self.match_route(parsed, path)
    }

    /// Resolves a target route for automatic CORS `OPTIONS` preflight handling.
    ///
    /// Checks `Access-Control-Request-Method` first (if valid) and falls back
    /// to scanning registered HTTP methods for a route at `path` with
    /// `response_processing.cors` configured.
    pub fn match_cors_preflight_route(
        &self,
        path: &str,
        requested_method: Option<&str>,
    ) -> Option<MatchedRoute<'_>> {
        if let Some(raw_method) = requested_method {
            if let Ok(parsed) = raw_method.trim().parse::<HttpMethod>() {
                if let Some(matched) = self.match_route(parsed, path) {
                    if matched
                        .route
                        .effective_policy
                        .response_processing
                        .as_ref()
                        .and_then(|rp| rp.cors.as_ref())
                        .is_some()
                    {
                        return Some(matched);
                    }
                }
            }
        }

        const CANDIDATE_METHODS: [HttpMethod; 6] = [
            HttpMethod::Get,
            HttpMethod::Post,
            HttpMethod::Put,
            HttpMethod::Patch,
            HttpMethod::Delete,
            HttpMethod::Head,
        ];
        for method in CANDIDATE_METHODS {
            if let Some(matched) = self.match_route(method, path) {
                if matched
                    .route
                    .effective_policy
                    .response_processing
                    .as_ref()
                    .and_then(|rp| rp.cors.as_ref())
                    .is_some()
                {
                    return Some(matched);
                }
            }
        }

        None
    }

    /// Atomically increments and returns the lock-free load-balancer sequence
    /// number for `route_id`.
    pub fn next_lb_sequence(&self, route_id: &str) -> usize {
        self.route_lb_counters
            .get(route_id)
            .map_or(0, |counter| counter.fetch_add(1, Ordering::Relaxed))
    }

    /// Returns the snapshot version number.
    pub fn version(&self) -> u64 {
        self.snapshot.version
    }

    /// Returns the number of compiled routes in this state.
    pub fn route_count(&self) -> usize {
        self.snapshot.routes.len()
    }
}

/// Lock-free shared pointer to the active [`GatewayRuntimeState`].
pub type SharedGatewayState = Arc<ArcSwap<GatewayRuntimeState>>;

/// Wraps an initial [`GatewayRuntimeState`] in a lock-free [`ArcSwap`].
pub fn new_shared_state(initial: GatewayRuntimeState) -> SharedGatewayState {
    Arc::new(ArcSwap::from_pointee(initial))
}

/// Loads initial state from `path` if provided, or returns an empty bootstrap
/// state when `path` is `None`.
pub fn load_initial_state(path: Option<&Path>) -> Result<SharedGatewayState, ConfigError> {
    let state = match path {
        Some(p) => GatewayRuntimeState::from_file(p)?,
        None => GatewayRuntimeState::empty(),
    };
    Ok(new_shared_state(state))
}

/// Compiles `snapshot` and atomically swaps it into `shared`.
///
/// If validation or router compilation fails, `shared` continues serving the
/// previous [`GatewayRuntimeState`].
pub fn swap_snapshot(
    shared: &SharedGatewayState,
    snapshot: ConfigSnapshot,
) -> Result<u64, ConfigError> {
    let next_state = GatewayRuntimeState::from_snapshot(snapshot)?;
    let next_version = next_state.version();
    shared.store(Arc::new(next_state));
    Ok(next_version)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{
        ErrorFormat, ErrorHandlingPolicy, MockConfig, RoutingPolicy, RoutingStrategy,
        TransportPolicy, UpstreamTarget,
    };

    const SAMPLE_SNAPSHOT: &str = include_str!("../../../shared/schemas/sample-snapshot.json");

    fn build_route(route_id: &str, method: HttpMethod, path_pattern: &str) -> RouteSpec {
        RouteSpec {
            route_id: route_id.to_string(),
            api_id: "api_test_v1".to_string(),
            protocol: None,
            method,
            path_pattern: path_pattern.to_string(),
            mock: MockConfig {
                enabled: false,
                status_code: None,
                headers: None,
                body: None,
                rules: None,
            },
            effective_policy: crate::config::EffectivePolicy {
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
                    read_timeout_ms: 5000,
                    strip_prefix: None,
                    path_rewrite: None,
                    conditions: None,
                    outbound_auth: None,
                    retry: None,
                    circuit_breaker: None,
                    traffic_split: None,
                    service_discovery: None,
                    upstreams: vec![UpstreamTarget {
                        url: "http://127.0.0.1:9000".to_string(),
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
        }
    }

    fn build_snapshot(version: u64, routes: Vec<RouteSpec>) -> ConfigSnapshot {
        ConfigSnapshot {
            version,
            checksum: format!("sha256:{}", "a".repeat(64)),
            generated_at: "2026-12-03T08:00:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes,
            applications: HashMap::new(),
        }
    }

    #[test]
    fn matches_static_dynamic_catch_all_and_returns_none_for_404() {
        let snapshot = build_snapshot(
            1,
            vec![
                build_route("rt_health", HttpMethod::Get, "/v1/health"),
                build_route("rt_item_get", HttpMethod::Get, "/v1/items/{id}"),
                build_route("rt_item_post", HttpMethod::Post, "/v1/items/{id}"),
                build_route(
                    "rt_nested",
                    HttpMethod::Get,
                    "/v1/orgs/{org_id}/members/{member_id}",
                ),
                build_route("rt_files", HttpMethod::Get, "/v1/files/{*rest}"),
            ],
        );

        let state = GatewayRuntimeState::from_snapshot(snapshot).expect("state should build");

        // Static route match
        let health = state
            .match_route(HttpMethod::Get, "/v1/health")
            .expect("static route should match");
        assert_eq!(health.route.route_id, "rt_health");
        assert!(health.params.is_empty());

        // Dynamic parameter extraction ({id})
        let item_get = state
            .match_route(HttpMethod::Get, "/v1/items/42")
            .expect("dynamic GET route should match");
        assert_eq!(item_get.route.route_id, "rt_item_get");
        assert_eq!(item_get.params.get("id").map(String::as_str), Some("42"));

        // Separate router per HTTP method
        let item_post = state
            .match_route_str("post", "/v1/items/99")
            .expect("dynamic POST route should match");
        assert_eq!(item_post.route.route_id, "rt_item_post");
        assert_eq!(item_post.params.get("id").map(String::as_str), Some("99"));

        assert!(state
            .match_route(HttpMethod::Delete, "/v1/items/42")
            .is_none());

        // Multiple parameters
        let nested = state
            .match_route(HttpMethod::Get, "/v1/orgs/acme/members/u-7")
            .expect("nested route should match");
        assert_eq!(
            nested.params.get("org_id").map(String::as_str),
            Some("acme")
        );
        assert_eq!(
            nested.params.get("member_id").map(String::as_str),
            Some("u-7")
        );

        // Catch-all parameter
        let files = state
            .match_route(HttpMethod::Get, "/v1/files/docs/2026/spec.pdf")
            .expect("catch-all route should match");
        assert_eq!(
            files.params.get("rest").map(String::as_str),
            Some("docs/2026/spec.pdf")
        );

        // 404 fallback
        assert!(state.match_route(HttpMethod::Get, "/v1/unknown").is_none());
        assert!(state.match_route_str("BREW", "/v1/health").is_none());
    }

    #[test]
    fn loads_sample_snapshot_and_hot_swaps_lock_free_via_arc_swap() {
        let initial =
            ConfigSnapshot::from_json_str(SAMPLE_SNAPSHOT).expect("sample snapshot should parse");
        let shared =
            new_shared_state(GatewayRuntimeState::from_snapshot(initial).expect("initial state"));

        let v1_guard = shared.load();
        assert_eq!(v1_guard.version(), 1);
        let matched_v1 = v1_guard
            .match_route(HttpMethod::Get, "/v1/echo/abc-123")
            .expect("v1 route should match");
        assert_eq!(matched_v1.route.route_id, "rt_echo_get");
        assert_eq!(
            matched_v1.params.get("item_id").map(String::as_str),
            Some("abc-123")
        );

        // Swap to version 2 while v1_guard is still held by an active reader
        let v2_snapshot = build_snapshot(
            2,
            vec![build_route(
                "rt_orders",
                HttpMethod::Post,
                "/v2/orders/{id}",
            )],
        );
        let swapped_version = swap_snapshot(&shared, v2_snapshot).expect("swap should succeed");
        assert_eq!(swapped_version, 2);

        // Existing reader guard keeps consistent v1 view
        assert_eq!(v1_guard.version(), 1);
        assert!(v1_guard
            .match_route(HttpMethod::Get, "/v1/echo/abc-123")
            .is_some());

        // New loads observe v2 immediately
        let v2_guard = shared.load();
        assert_eq!(v2_guard.version(), 2);
        assert!(v2_guard
            .match_route(HttpMethod::Get, "/v1/echo/abc-123")
            .is_none());
        let matched_v2 = v2_guard
            .match_route(HttpMethod::Post, "/v2/orders/ord-9")
            .expect("v2 route should match");
        assert_eq!(
            matched_v2.params.get("id").map(String::as_str),
            Some("ord-9")
        );

        // Failed swap (duplicate colliding route) preserves v2 state
        let invalid_snapshot = build_snapshot(
            3,
            vec![
                build_route("rt_dup_1", HttpMethod::Get, "/v3/dup"),
                build_route("rt_dup_2", HttpMethod::Get, "/v3/dup"),
            ],
        );
        assert!(matches!(
            swap_snapshot(&shared, invalid_snapshot),
            Err(ConfigError::RouteInsert { .. })
        ));
        assert_eq!(shared.load().version(), 2);
    }

    #[test]
    fn loads_initial_state_from_file_or_defaults_to_empty() {
        let empty = load_initial_state(None).expect("empty bootstrap should succeed");
        assert_eq!(empty.load().version(), 0);
        assert_eq!(empty.load().route_count(), 0);

        let sample_path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../shared/schemas/sample-snapshot.json");
        let from_disk = load_initial_state(Some(&sample_path)).expect("sample file should load");
        assert_eq!(from_disk.load().version(), 1);
        assert_eq!(from_disk.load().route_count(), 1);
    }
}
