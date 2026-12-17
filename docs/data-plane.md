# Data Plane Deep Dive (`data-plane/`)

The **Data Plane** (`gateway-data-plane`) is a stateless, high-performance HTTP reverse proxy built in Rust on top of **Cloudflare Pingora (`0.9`)**, **`matchit` (`0.8`)**, **`arc-swap` (`1.7`)**, **`jsonwebtoken` (`9`)**, **`redis` (`0.27`)**, and **`tracing`**. It enforces the 8-stage gateway policy pipeline on every incoming request with **zero database queries on the hot path**.

> [!IMPORTANT]
> **Hard Invariants enforced by `harness/verify.sh`:**
> - `data-plane/Cargo.toml` contains **no** PostgreSQL client dependencies (`sqlx`, `tokio-postgres`, `diesel`, `sea-orm`).
> - Hot-path routing and configuration lookups use lock-free `ArcSwap<GatewayRuntimeState>` loads (never `Mutex` or `RwLock` around route tables).
> - Pipeline modules under `data-plane/src/pipeline/` handle runtime failures via `Result` and Stage 8 RFC 7807 error mapping without `.unwrap()` or `.expect()`.

## Module Architecture

```text
data-plane/src/
├── main.rs                         # Process entrypoint, env bootstrap, Pingora Server & BackgroundService wiring
├── lib.rs                          # Crate root exposing config, pipeline, telemetry, variables
├── config/
│   ├── mod.rs                      # ConfigSnapshot, RouteSpec, EffectivePolicy, GlobalThreatProtection, validation
│   ├── state.rs                    # GatewayRuntimeState, per-method matchit::Router, ArcSwap swap_snapshot
│   └── sync.rs                     # ConfigSyncService (Redis Pub/Sub + 30s HTTP polling + SHA-256 verification)
├── pipeline/
│   ├── mod.rs                      # GatewayProxy (Pingora ProxyHttp trait implementation) & RequestCtx
│   ├── threat_guard.rs             # Stage 1: XFF client IP, IPv4/IPv6 CIDR denylist & ip_allowlist, global RPS, body/JSON depth
│   ├── transport.rs                # Stage 2: require_https (TLS / X-Forwarded-Proto) REJECT_403 / REDIRECT_308
│   ├── auth.rs                     # Stage 3: API Key/Basic SHA-256, IP CIDR, JWT/JWKS scopes/claims, OAuth2 RFC 7662 introspection
│   ├── request_transform.rs        # Stage 4: Parameter & JSON payload validation, header/query transforms & conditional API Mocking
│   ├── resilience.rs               # Retries (backoff), ArcSwap circuit breaker, atomic Least-Conn tracker & active Service Discovery
│   ├── routing.rs                  # Stage 5: Conditional/Canary/Weighted sticky traffic split, true Least-Conn, regex rewrite, outbound auth & WS
│   ├── traffic.rs                  # Stage 6: Redis Lua Token Bucket, adaptive throttling, monthly quota, Vary-aware GET cache, analytics push
│   ├── response_transform.rs       # Stage 7: Auto CORS preflight, set/strip headers, recursive JSON PII body masking
│   └── error_handler.rs            # Stage 8: RFC 7807 ProblemDetails, custom error templates, header sanitization, 5xx masking
├── variables/
│   └── mod.rs                      # VariableContext & ${request.*}, ${auth.*}, ${system.*} resolver
└── telemetry/
    ├── mod.rs                      # AccessLogRecord, header/body PII masking, tracing JSON span emission
    └── metrics.rs                  # Lock-free atomic Prometheus registry & GATEWAY_ADMIN_ADDR /metrics listener
```

## Startup & Runtime Lifecycle (`src/main.rs`)

1. Initializes structured JSON logging via `tracing_subscriber::fmt().json().init()`.
2. Reads `GATEWAY_CONFIG_PATH` (optional local JSON bootstrap snapshot) and `GATEWAY_LISTEN_ADDR` (defaults to `0.0.0.0:8080`).
3. Calls `load_initial_state(config_path)` to initialize `SharedGatewayState` (`Arc<ArcSwap<GatewayRuntimeState>>`). If no file is specified, boots with `GatewayRuntimeState::empty()` (version `0`, `0` routes).
4. Creates and bootstraps a `pingora::server::Server`.
5. If `CONTROL_PLANE_URL` is set (`ConfigSyncConfig::from_env()`), registers `ConfigSyncService` as a Pingora `background_service("config-sync", sync_service)`.
6. Creates a shared `GatewayMetrics` registry and `GatewayProxy::with_metrics(...)`, then registers `ServiceDiscoveryService` (`background_service("service-discovery", ...)` for periodic DNS A/AAAA & active HTTP health checks) and `AdminMetricsService` (`background_service("admin-metrics", ...)` exposing `/metrics`, `/health`, and `/admin/status` on `GATEWAY_ADMIN_ADDR`, default `127.0.0.1:9090`).
7. Registers `http_proxy_service(&server.configuration, proxy)`, binds TCP on `GATEWAY_LISTEN_ADDR`, and calls `server.run_forever()`.

## Configuration State & Radix Router (`src/config/`)

### Compiled Snapshot Contract (`config/mod.rs`)

`ConfigSnapshot` mirrors [`shared/schemas/config-snapshot.schema.json`](../shared/schemas/config-snapshot.schema.json) with `#[serde(deny_unknown_fields)]`:

| Struct | Key Fields & Validation Invariants |
| --- | --- |
| `ConfigSnapshot` | `version >= 1`, `checksum` matching `sha256:<64 lowercase hex>`, non-empty `generated_at`, `global_threat_protection`, `routes`, `applications` |
| `GlobalThreatProtection` | `trust_x_forwarded_for`, `max_body_bytes >= 1024` (default `1_048_576`), `max_json_depth >= 1` (default `16`), `global_rps_limit >= 1`, `ip_denylist`, optional `ip_allowlist` |
| `RouteSpec` | `route_id`, `api_id`, optional `protocol` (`REST\|WEBSOCKET\|GRAPHQL\|GRPC`), `method` (`GET\|POST\|PUT\|PATCH\|DELETE\|OPTIONS\|HEAD`), `path_pattern` (must start with `/`), `mock` (`MockConfig` with optional `rules[]`), `effective_policy` |
| `EffectivePolicy` | optional route `threat_protection`, `transport`, optional `identify_and_authorize`, optional `request_processing` (with `validation`), `routing`, optional `traffic_monitoring` (with `throttling`), optional `response_processing`, `error_handling` (with `custom_responses`) |
| `RoutingPolicy` | `strategy` (`STRAIGHT_THROUGH\|LOAD_BALANCER\|CONDITIONAL\|DYNAMIC`), optional `algorithm` (`ROUND_ROBIN\|WEIGHTED_ROUND_ROBIN\|LEAST_CONN`), `connect_timeout_ms >= 100`, `read_timeout_ms >= 100`, optional `strip_prefix`, `path_rewrite`, `conditions[]`, `traffic_split`, `service_discovery`, `outbound_auth`, `retry`, `circuit_breaker`, `upstreams` (non-empty, each `weight >= 1`) |
| `ApplicationConfig` | `api_key_hashes`, optional `api_key_entries` (for grace-period rotation with `expires_at`), optional `plan_rate_limit_rpm >= 1`, optional `plan_monthly_quota >= 1` |

### Lock-Free Runtime State (`config/state.rs`)

`GatewayRuntimeState` holds:
- `snapshot: ConfigSnapshot`
- `routers_by_method: HashMap<HttpMethod, matchit::Router<RouteSpec>>`: separate radix trees per HTTP method supporting static paths, dynamic parameters (`/{id}`), and catch-all wildcards (`/{*rest}`).
- `route_lb_counters: HashMap<String, AtomicUsize>`: lock-free per-route sequence counter for round-robin and weighted round-robin load balancing (`fetch_add(1, Ordering::Relaxed)`).

Each incoming request pins the active state once in `GatewayProxy::new_ctx()` via `self.state.load_full()`, guaranteeing that a hot reload occurring mid-request never mixes old and new route/policy definitions for the same request.

### Zero-Downtime Hot Reload (`config/sync.rs`)

```mermaid
flowchart LR
  Start["Startup Pull<br/>GET /internal/config/snapshot"] --> Loop["Wait on tokio::select!"]
  PubSub["Redis Pub/Sub<br/>gateway:config:updated"] -->|"Version N event"| Fetch["HTTP Fetch (?version=N)<br/>X-Internal-Token"]
  Poll["Fallback Timer<br/>CONFIG_POLL_INTERVAL_SECS (30s)"] --> Fetch
  Loop --> PubSub
  Loop --> Poll
  Fetch --> Parse["ConfigSnapshot::from_json_str"]
  Parse --> Checksum["verify_raw_snapshot_checksum<br/>Canonical Keys + SHA-256 + ConstantTimeEq"]
  Checksum -->|"Valid & Newer"| Swap["GatewayRuntimeState::from_snapshot<br/>ArcSwap::store()"]
  Checksum -->|"Invalid / Corrupt"| Keep["Log Error & Keep Previous State"]
```

- **Canonical Checksum Verification (`verify_raw_snapshot_checksum`)**: Parses the wire JSON as `serde_json::Value`, sets `"checksum": ""`, recursively sorts all object keys (`BTreeMap`), serializes compact JSON, computes `SHA-256`, and compares against `snapshot.checksum` using `subtle::ConstantTimeEq`. Verifying the raw JSON payload ensures optional omitted fields match the Control Plane's digest calculation byte-for-byte.
- **Idempotency**: If `snapshot.version == current.version()` and `snapshot.checksum == current.snapshot.checksum`, the swap is skipped cleanly.
- **Resilience**: If Redis disconnects or is unreachable at startup, `ConfigSyncService` retries Pub/Sub connection every `reconnect_delay` (`2s`) while continuing 30-second HTTP fallback polls.

## Pingora `ProxyHttp` Execution & 8-Stage Pipeline

`GatewayProxy` (`src/pipeline/mod.rs`) maps the 8-stage policy pipeline onto Pingora's asynchronous `ProxyHttp` callbacks:

```mermaid
flowchart TD
  NewCtx["new_ctx()<br/>Pin Arc&lt;GatewayRuntimeState&gt; + UUID v4 X-Request-ID"] --> ReqFilter["request_filter()"]
  ReqFilter --> S1H["Stage 1: Threat Protection &amp; Global RPS<br/>Client IP + Denylist/Allowlist (403) + Content-Length (413) + Global RPS (429)"]
  S1H --> Match["matchit Radix Lookup<br/>Auto CORS Preflight (204) / 404 ProblemDetails"]
  Match --> S2["Stage 2: Transport Enforcement<br/>require_https (TLS / X-Forwarded-Proto) &rarr; 403 / 308"]
  S2 --> S3["Stage 3: Identify &amp; Authorize<br/>API Key / Basic / IP CIDR / JWT (JWKS) / OAuth2 Introspection"]
  S3 --> S4Val["Stage 4: Parameter Validation<br/>Headers, Query, Path &amp; Content-Type (400)"]
  S4Val --> S6RL["Stage 6: Rate Limit, Quota &amp; Adaptive Throttling<br/>Redis Lua scripts (429 / non-blocking delay)"]
  S6RL --> S4Mock{"route.mock.enabled?"}
  S4Mock -->|"true"| MockResp["Stage 4 Conditional Mock + Stage 7 CORS/Strip<br/>Short-circuit response"]
  S4Mock -->|"false"| S6Cache{"GET Vary Cache HIT?"}
  S6Cache -->|"HIT"| CacheResp["Serve cached body + X-Cache: HIT"]
  S6Cache -->|"MISS"| BodyFilter["request_body_filter()<br/>Streaming max_body_bytes (413), JsonDepthScanner &amp; JSON Body Validation (400)"]
  BodyFilter --> S5["upstream_peer() — Stage 5 Routing<br/>Conditional / Sticky Split / Service Discovery / Least-Conn / Circuit Breaker"]
  S5 --> S4Up["upstream_request_filter() — Stage 4<br/>strip/set headers &amp; query + ${var} + regex rewrite + outbound auth + X-Request-ID"]
  S4Up --> S7S8["response_filter() — Stage 7 &amp; 8<br/>5xx masking (502/504), strip/set headers, CORS, X-Cache / X-Traffic-Split / X-Throttle-Delay-Ms"]
  S7S8 --> RespBody["response_body_filter()<br/>Buffer GET 2xx body (&le; 1 MiB) for cache"]
  RespBody --> Log["logging()<br/>Redis cache SETEX + Masked JSON Access Log + Redis Analytics LPUSH"]
  S4Up -.->|"Upstream / Timeout Error"| Fail["fail_to_proxy() — Stage 8<br/>RFC 7807 ProblemDetails (502 / 504)"]
```

### Stage 1: Threat Protection (`pipeline/threat_guard.rs`)

- **Client IP Resolution (`resolve_client_ip`)**: When `global_threat_protection.trust_x_forwarded_for` is `true`, takes the left-most valid IP/socket token from `X-Forwarded-For`; otherwise uses the TCP peer address. IPv4-mapped IPv6 addresses (`::ffff:1.2.3.4`) are normalized to IPv4.
- **IP Denylist & Whitelist Verification (`is_ip_denied`, `ip_allowlist`)**: Supports exact IPv4/IPv6 addresses and CIDR subnets (`10.0.0.0/8`, `2001:db8::/32`). Denylist matches return **HTTP 403** (`ip-denied`) and always take precedence; when `ip_allowlist` is non-empty, any client IP outside the allowlist is rejected early with **HTTP 403** (`ip-not-allowed`). Route-level `effective_policy.threat_protection` overrides global settings per API/route.
- **Payload Size Enforcement**:
  - Header check (`parse_content_length`) rejects invalid `Content-Length` with **HTTP 400** and oversized `Content-Length > max_body_bytes` with **HTTP 413**.
  - Streaming check in `request_body_filter` tracks `body_bytes_received` across chunks (protecting chunked transfer requests without `Content-Length`) and aborts with **HTTP 413** (`ErrorType::HTTPStatus(413)`) if exceeded.
- **Streaming JSON Depth Scanner (`JsonDepthScanner`)**: Activated when `Content-Type` is `application/json` or `*+json`. Tracks `{`/`[` nesting depth across chunk boundaries while properly ignoring braces/brackets inside string literals (`"..."`) and escape sequences (`\"`, `\\`). Exceeding `max_json_depth` aborts with **HTTP 400**.
- **Global RPS Limit (`enforce_global_rps_limit`)**: Evaluates `global_threat_protection.global_rps_limit` atomically in Redis (`{prefix}:rl:global`, 1-second Token Bucket) **before route lookup**, returning **HTTP 429** (`Retry-After`, `X-RateLimit-Remaining: 0`, RFC 7807 `application/problem+json`) when exceeded and failing open on transient Redis outages.

### Stage 2: Transport Enforcement (`pipeline/transport.rs`)

`EffectivePolicy.transport` (`require_https` and optional `on_plain_http`: `REJECT_403` | `REDIRECT_308`) is enforced in `request_filter` immediately after route matching and before Stage 3 Auth:
- **HTTPS Detection (`is_request_https`)**: Passes when the downstream Pingora session uses TLS (`ssl_digest.is_some()`) or, when `global_threat_protection.trust_x_forwarded_for` is `true`, when the left-most token of `X-Forwarded-Proto` is `https` (case-insensitive).
- **Plain HTTP Handling (`enforce_transport`)**:
  - `REJECT_403` *(default)*: Rejects plain HTTP with **HTTP 403** RFC 7807 (`https://custom-api-gateway.internal/errors/https-required`) and `X-Request-ID`.
  - `REDIRECT_308`: Responds with **HTTP 308 Permanent Redirect** (`Location: https://<host><path_and_query>`, `X-Request-ID`, `Cache-Control: no-store`), falling back to `403` if no valid `Host` header is present.

### Stage 3: Identify & Authorize (`pipeline/auth.rs`)

Supports `API_KEY`, `JWT`, `BASIC`, and `IP` authentication methods with three application lookup modes plus fine-grained authorization guards:

| Mechanism | Details |
| --- | --- |
| **API Key (`API_KEY`)** | Reads `policy.api_key_header` (defaults to `X-API-Key`), falling back to `?api_key=` query parameter. Computes `sha256:<64 hex>` via `hash_api_key()` and compares against active entries in `ApplicationConfig.api_key_entries` (filtering out entries whose RFC-3339 `expires_at` timestamp has passed for zero-downtime key rotation) plus `ApplicationConfig.api_key_hashes` using `subtle::ConstantTimeEq` (`constant_time_hash_matches`). |
| **HTTP Basic (`BASIC`)** | Decodes `Authorization: Basic <base64(user:pass)>`, computes `sha256:<64 hex>` of the password, and checks `policy.basic_users` with `constant_time_hash_matches` (`subtle::ConstantTimeEq`). |
| **IP Allowlist (`IP` / `allowed_ips`)** | Evaluates `ctx.client_ip` against per-route IPv4/IPv6 CIDR rules in `policy.allowed_ips` via `threat_guard::is_ip_in_cidrs`, returning **HTTP 403** (`ip-not-allowed`) when outside the allowlist. |
| **JWT (`JWT`) & Scopes/Claims** | Extracts `Authorization: Bearer <token>`. Accepts `RS256` and `ES256` only, validating via `JwksCache`. Enforces optional `required_scopes[]` (against `scope` / `scp` claims) and `required_claims{}` (including nested dot-paths and array membership), returning **HTTP 403** (`insufficient-scope`) when unmet. |
| **OAuth2 Introspection (`OAUTH2` / RFC 7662)** | When `policy.introspection_uri` is configured (or opaque Bearer token falls back from JWT decode), POSTs `token=<token>` (with optional `introspection_auth_header`) to the IDP introspection endpoint, caches `{ active, claims }` lock-free in `JwksCache` (`introspection_cache_ttl_secs`, default `30s`, bounded by `exp`), and validates `iss`, `aud`, `lookup_mode`, `required_scopes`, and `required_claims`. |
| **Invalid Token Status (`invalid_token_status`)** | Optional `401` *(default)* or `403` override (`AuthError::problem_spec_for_policy`) so strict APIs can return RFC 7807 **HTTP 403 Forbidden** when an access token is invalid, revoked, or expired. |
| **`JwksCache`** | Backed by `ArcSwap<HashMap<String, CachedJwks>>` (`300s` TTL) + lock-free introspection cache (`ArcSwap`, capped at 2,048 entries) + `tokio::sync::Mutex<()>` single-flight refresh lock + `5s` HTTP timeout. If a token header specifies an unknown `kid`, forces a single refresh to handle key rotation seamlessly. Enforces `exp` (zero leeway), optional `jwt_issuer`, and optional `jwt_audience`. |
| **Lookup Modes** | `REGISTERED_APPS`: requires the resolved `application_id` (or JWT `client_id` / `azp` / `sub`) to exist in `policy.allowed_app_ids` (else **HTTP 403** `forbidden-application`).<br/>`GLOBAL_APPS`: accepts any valid application in `snapshot.applications` (or authenticated JWT principal).<br/>`DEFAULT_APP`: permits anonymous fallback as `"default"` when credentials are omitted. |

### Stage 4: Request Processing & API Mocking (`pipeline/request_transform.rs` & `variables/mod.rs`)

- **Variable Framework (`variables/mod.rs`)**: `resolve_template()` resolves `${...}` placeholders at runtime (unknown placeholders resolve to `""`):
  - `${request.headers.<name>}`, `${request.query.<name>}`, `${request.path.<param>}`, `${request.client_ip}`
  - `${auth.application_id}`, `${auth.consumer_name}`, `${auth.jwt.claims.<claim>}` (supports nested dot-paths like `${auth.jwt.claims.org.tier}`)
  - `${system.request_id}`, `${system.timestamp}` (UTC RFC 3339 formatted via Howard Hinnant's civil-from-days algorithm)
- **Parameter & Payload Validation (`validate_request_parameters`, `validate_json_body_fields`)**: Evaluates optional `request_processing.validation` before forwarding upstream, rejecting violations with RFC 7807 **HTTP 400** (`https://custom-api-gateway.internal/errors/parameter-validation-failed`):
  - `required_headers` (case-insensitive) & `required_query` (URL-decoded)
  - `header_params`, `query_params`, and `path_params` rules validating `param_type` (`string` | `integer` | `number` | `boolean`), `pattern` (regex pre-validated at snapshot load), `enum_values`, and `min` / `max` bounds (numeric value or string character length)
  - `body_allowed_content_types` media-type check and buffered JSON `body_required_fields` (supporting dot-separated paths like `customer.email`) validated in `request_body_filter` before flushing to upstream
- **Header & Query Manipulation (`apply_request_processing`, `apply_query_processing`)**: Runs in `upstream_request_filter` — removes headers listed in `strip_headers`, inserts `set_headers` with `${...}` variable interpolation, strips query parameters listed in `strip_query`, and sets/overwrites query parameters in `set_query` with `${...}` interpolation and RFC 3986 percent-encoding before forwarding upstream.
- **API Mocking (`build_mock_response`, `send_mock_response`)**: If `route.mock.enabled` is `true`, Stage 4 short-circuits in `request_filter` before contacting any upstream: evaluates `mock.rules[]` in order against request headers, query params, or JWT claims via `evaluate_predicate` before falling back to top-level `mock`, interpolates `${...}` in headers and string bodies, applies Stage 7 `response_processing` (CORS, `strip_headers`, `set_headers`, and optional `mask_response_body`), injects `Content-Length` and `X-Request-ID`, and writes the response directly to `session`.

### Stage 5: Routing (`pipeline/routing.rs`)

- **Strategy, Conditional, Weighted Traffic Splitting & True Least-Connections (`build_http_peer_resilient_full`)**:
  - Evaluates `routing.conditions[]` first (`HEADER`, `QUERY`, `JWT_CLAIM` with `EQUALS`/`PREFIX`/`REGEX`/`EXISTS`, and `canary_percent`).
  - Next evaluates `routing.traffic_split` (`select_traffic_split`): divides traffic across named weighted variants (`v1`, `v2`, `v3`) using deterministic FNV-1a 64-bit hashing when `sticky_by` is `HEADER` (`sticky_header`), `CONSUMER`, or `IP` (or weighted sequence when `NONE`), injecting `X-Traffic-Split: <variant>` onto responses.
  - Next checks lock-free `ServiceDiscoveryRegistry` when `routing.service_discovery` is configured (`DNS_A` periodic hostname resolution or `ACTIVE_HEALTH` HTTP probe loop executed by `ServiceDiscoveryService` in background without blocking the hot path).
  - Selects from the winning healthy upstream pool via `STRAIGHT_THROUGH` (`pool[0]`), `ROUND_ROBIN`, `WEIGHTED_ROUND_ROBIN`, or true **`LEAST_CONN`** (`select_least_connections` backed by lock-free atomic `UpstreamConnectionTracker` + RAII `InFlightGuard` minimizing `in_flight / weight`).
- **Peer & Timeouts (`build_http_peer_for_request`)**: Parses `http://` / `https://` target URLs (`parse_upstream_url`), resolves socket addresses, sets TLS SNI when `https://`, and applies `connect_timeout_ms` (`connection_timeout` & `total_connection_timeout`) and `read_timeout_ms` (`read_timeout` & `write_timeout`).
- **Path Rewriting (`rewrite_upstream_path_full`)**: Strips `routing.strip_prefix` (segment-boundary safe), applies optional regex `routing.path_rewrite` (`pattern` -> `replacement` with `$1` capture groups, pre-validated at snapshot load), prepends any upstream `base_path`, preserves query strings, and sets `Host` and `X-Request-ID`.
- **Outbound Upstream Auth (`apply_outbound_auth`)**: Injects `routing.outbound_auth` (`BEARER`, `API_KEY`, `BASIC`, or `HEADER`, resolved from `${alias.*}` by the Control Plane) onto outgoing `upstream_request` headers. Custom `Debug` redaction and automatic inclusion of `outbound_auth` header names in `sanitize_logged_headers` prevent secret leakage into logs.
- **Upstream Resilience (`pipeline/resilience.rs` & `ProxyHttp` hooks)**:
  - **Idempotent Retries (`can_retry_request`, `backoff_duration`)**: Automatically retries idempotent methods (`GET`, `HEAD`, `PUT`, `DELETE`, `OPTIONS`) — or non-idempotent requests carrying `X-Idempotency-Key`, `X-Retry-Enabled: true`, or configured `retry_non_idempotent_with_header` — on `502`/`503`/`504` (or `retry_on_statuses`), connect errors, and timeouts up to `routing.retry.max_retries` with exponential backoff (`backoff_ms * 2^(attempt-1)` capped by `max_backoff_ms`), failing over away from failed upstreams when alternates exist.
  - **Passive Health Check & Circuit Breaker (`CircuitBreakerRegistry`)**: Lock-free `ArcSwap` + atomic per-upstream state machine (`Closed` -> `Open` after `failure_threshold` consecutive failures -> `HalfOpen` probe after `open_duration_ms` -> `Closed` on success or `Open` on probe failure).
- **WebSocket Pass-Through (`is_websocket_upgrade`, `prepare_websocket_upstream_headers`)**: Routes with `protocol: "WEBSOCKET"` bypass GET response caching and JSON depth scanning when `Upgrade: websocket` is present, preserve `Upgrade`/`Connection`/`Sec-WebSocket-*` handshake headers, and stream HTTP/1.1 `101 Switching Protocols` duplex frames natively through Pingora.

### Stage 6: Traffic Monitoring (`pipeline/traffic.rs`)

`RedisTrafficClient` maintains a lazy `RwLock<Option<MultiplexedConnection>>` that invalidates and reconnects automatically on Redis errors while **failing open** on transient Redis outages so gateway availability is preserved.

1. **Route Rate Limits (`TOKEN_BUCKET_LUA`)**: Evaluates each rule in `traffic_monitoring.rate_limits` (`APPLICATION`, `IP`, or `GLOBAL` key dimension) atomically via a Redis Lua Token Bucket script (`HMGET` tokens/last_ts, continuous refill `capacity / (window_secs * 1000)`, `HSET` + `PEXPIRE`).
2. **Monetization Plan RPM & Monthly Quota**: If the authenticated consumer application has `plan_rate_limit_rpm` or `plan_monthly_quota` synced from the Control Plane:
   - Evaluates a 60-second Token Bucket on `{prefix}:rl:plan:{app_id}`.
   - Evaluates an atomic `INCR` + `EXPIRE` (32-day TTL) counter via `MONTHLY_QUOTA_LUA` on `{prefix}:quota:{app_id}:current`.
   - Any limit breach immediately rejects the request with **HTTP 429**, `Retry-After: <secs>`, and `X-RateLimit-Remaining: 0`. Otherwise injects the minimum `X-RateLimit-Remaining` header onto the response.
3. **Adaptive Throttling (`THROTTLE_COUNTER_LUA`, `evaluate_throttling`)**: When `traffic_monitoring.throttling` is configured (`key_by`, `soft_limit`, `window_secs`, `delay_ms`, `max_delay_ms`), increments an atomic fixed-window Redis counter (`{prefix}:throttle:{route_id}:{dimension}`). Requests above `soft_limit` incur a non-blocking progressive `tokio::time::sleep` delay capped at `max_delay_ms` (default `5000ms`) and include `X-Throttle-Delay-Ms: <ms>` on proxied, mocked, and cached responses.
4. **Service Result Cache (GET)**: When `route.method == GET` and `traffic_monitoring.cache.enabled` (`ttl_secs > 0`):
   - Builds a deterministic key via `build_cache_key_with_vary` incorporating sorted `cache.vary_headers` (e.g. `Accept-Language`, `Accept-Encoding`).
   - When `cache.respect_cache_control` is `true`, honors request `Cache-Control: no-cache | no-store | max-age=0` and upstream response `Cache-Control: no-store | no-cache | private`.
   - Checks Redis in `request_filter`. On hit, sends the cached status, headers, and body immediately with `X-Cache: HIT`, `X-Request-ID`, and optional `X-Throttle-Delay-Ms`.
   - On miss, adds `X-Cache: MISS` in `response_filter`, buffers `2xx` response bodies up to `1_048_576` bytes (`MAX_CACHEABLE_BODY_BYTES`) in `response_body_filter`, and writes `SETEX` in `logging()`.

### Stage 7: Response Processing (`pipeline/response_transform.rs`)

- **`apply_response_processing_with_ctx`**: Strips configured `strip_headers`, injects response `set_headers` (static security headers or `${...}` interpolated values), and injects CORS headers (`Access-Control-Allow-Origin`, `Vary: Origin` for non-wildcard origins, `Access-Control-Allow-Methods`, and `Access-Control-Allow-Headers` defaulting to `cors.allow_headers` or `Content-Type, Authorization, X-API-Key, X-Request-ID`) when the request `Origin` matches `allow_origins` (or `*`).
- **Automatic CORS Preflight (`match_cors_preflight_route` + `build_cors_preflight_response`)**: Incoming `OPTIONS` requests carrying an `Origin` header (when no explicit `OPTIONS` route is defined) resolve the matching route's `response_processing.cors` directly inside the Data Plane in `request_filter` (bypassing Stage 3 Auth, Stage 6 rate limits, and upstream forwarding), responding with **HTTP 204 No Content**, `Access-Control-Allow-*`, `Access-Control-Max-Age` (default `86400`), `Content-Length: 0`, and `X-Request-ID`.
- **Recursive PII Masking & Response Body Masking (`mask_json_value` / `mask_json_bytes` / `mask_json_response_bytes`)**: Traverses JSON objects and arrays case-insensitively, replacing any key listed in `response_processing.mask_fields` or `log_invocation.mask_fields` with `"***MASKED***"`. When `response_processing.mask_response_body` is `true` and the response `Content-Type` is JSON, `response_filter` switches HTTP/1.1 framing cleanly from `Content-Length` to chunked encoding and `response_body_filter` buffers up to `4 MiB` (`MAX_RESPONSE_MASK_BYTES`) before returning the masked JSON payload to clients (and downstream response caching).

### Stage 8: Error Handling & Zero Leakage (`pipeline/error_handler.rs`)

- **Normalized RFC 7807 Output**: `write_problem_response_with_headers` emits `Content-Type: application/problem+json`, `Cache-Control: no-store`, `X-Request-ID`, and `{ type, title, status, detail, instance }`.
- **Custom Error Templates (`ProblemSpec::with_error_policy`)**: Route-level `error_handling.custom_responses` maps status codes (`401`, `403`, `429`, `502`, `504`, or `"default"`) to custom `type`, `title`, and `detail` templates (supporting `${...}` variable interpolation) across Stage 2 transport rejection, Stage 3 auth failures, Stage 6 rate limits, and `fail_to_proxy` upstream/timeout errors while keeping RFC 7807 compliance and `X-Request-ID`.
- **Header Sanitization (`sanitize_response_headers`)**: Unconditionally removes `server`, `x-powered-by`, `x-aspnet-version`, and `x-aspnetmvc-version` and injects `X-Request-ID`.
- **Upstream 5xx Masking**: In `response_filter`, when `error_handling.hide_upstream_details` is `true`, any upstream `>= 500` status triggers an internal Pingora error mapped to `504` (if upstream returned `504`) or `502` (for all other `5xx`), replacing upstream stack traces/HTML bodies with sanitized RFC 7807 JSON via `handle_fail_to_proxy_with_policy`.
- **Timeout Mapping (`ProblemSpec::from_pingora_error`)**: `ConnectTimedout`, `ReadTimedout`, and `WriteTimedout` map to **HTTP 504**; upstream/internal errors map to **HTTP 502**; downstream closed-socket errors return `None` without writing to a dead socket.

### Telemetry, Prometheus Metrics & Structured Access Logging (`telemetry/mod.rs`, `telemetry/metrics.rs`)

1. **Prometheus `/metrics` & Admin Status (`telemetry/metrics.rs`)**: `AdminMetricsService` binds `GATEWAY_ADMIN_ADDR` (default `127.0.0.1:9090`) as a Pingora `BackgroundService` serving `GET /metrics` (`text/plain; version=0.0.4`), `GET /health` (`status`, `config_version`, `routes`, `uptime_secs`, `rss_mb`), and `GET /admin/status` (`status`, `uptime_secs`, `active_snapshot_version`, `routes_loaded`, `cpu_usage_pct`, `memory_used_mb`, `memory_total_mb`, `process_rss_mb`, `redis_connected`, `upstream_health` via `sysinfo` + `CircuitBreakerRegistry`). Hot-path updates use lock-free atomics (`GatewayMetrics`) tracking:
   - `gateway_requests_total{status_class="2xx|3xx|4xx|5xx|other"}`
   - `gateway_request_duration_seconds_bucket`, `_sum`, `_count`
   - `gateway_upstream_errors_total`
   - `gateway_cache_hits_total`
   - `gateway_config_version` and `gateway_routes_loaded` (read live from `ArcSwap<GatewayRuntimeState>`)

2. **Structured JSON Access Logging (`telemetry/mod.rs`)**: In Pingora's `logging()` callback (unless `log_invocation.enabled == false`):
   - Builds an `AccessLogRecord` (`request_id`, `route_id`, `api_id`, `consumer_id`, `method`, `path`, `status`, `latency_ms`, `masked_headers`, `masked_body`).
   - `sanitize_logged_headers` always masks `Authorization`, `X-API-Key`, `Cookie`, `Set-Cookie`, plus any `mask_fields`. `req_body_sample` (captured up to `4096` bytes when `log_invocation.enabled` is `true`) is masked via `mask_json_bytes`.
   - `emit_access_log` opens a `tracing::info_span!("http_request", ...)` and logs `"gateway_access_log"` with the serialized JSON payload.
   - Pushes an `AnalyticsEvent` (`api_id`, `route_id`, `consumer_id`, `method`, `path`, `status`, `latency_ms`, `timestamp_ms`) to Redis via `record_analytics_event` (`LPUSH` + `LTRIM 0 4999` under a `50ms` timeout).

## Redis Keyspace Used by Data Plane

| Key / Channel | Type | Purpose |
| --- | --- | --- |
| `gateway:config:updated` *(configurable via `CONFIG_PUBSUB_CHANNEL`)* | Pub/Sub | Receives `{"version": N}` reload triggers from Control Plane |
| `{prefix}:rl:global` | Hash (Lua) | Stage 1 global RPS Token Bucket (`1s` window) |
| `{prefix}:rl:{route_id}:app:{app_id}` | Hash (Lua) | Route-level per-application Token Bucket (`tokens`, `last_ts`) |
| `{prefix}:rl:{route_id}:ip:{client_ip}` | Hash (Lua) | Route-level per-IP Token Bucket |
| `{prefix}:rl:{route_id}:global` | Hash (Lua) | Route-level global Token Bucket |
| `{prefix}:rl:plan:{app_id}` | Hash (Lua) | Subscription plan RPM Token Bucket |
| `{prefix}:throttle:{route_id}:{app\|ip\|global}:...` | String (Lua) | Stage 6 Adaptive Throttling fixed-window counter (`INCR` + `EXPIRE`) |
| `{prefix}:quota:{app_id}:current` | String (Lua) | Subscription plan monthly request counter (`32d` TTL) |
| `{prefix}:cache:{route_id}:{path_and_query}[:vary\|...]` | String (JSON) | GET Service Result Cache (`SETEX ttl_secs`, optional `vary_headers`, `<= 1 MiB` body) |
| `{prefix}:analytics:events` | List (JSON) | Capped (`0..4999`) stream of `AnalyticsEvent` records |

## Verification & Tests (`cargo test`)

Run all Rust formatting, Clippy (`-D warnings`), unit, and live Pingora + Redis integration tests:

```bash
cd data-plane
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

Module test suites (**64 tests**) cover:
- `config::state::tests` & `config::sync::tests`: `matchit` static/dynamic/catch-all routing, checksum validation, corrupt snapshot rejection, and live Redis Pub/Sub hot-reload.
- `pipeline::threat_guard::tests`: XFF trust toggle, IPv4/IPv6 CIDR denylist & Stage 1 `ip_allowlist` whitelist verification (`403`), streaming chunked body limit (`413`), and chunk-split `JsonDepthScanner` (`400`).
- `pipeline::transport::transport_and_global_rps`: Stage 2 `require_https` (`403` / `308` redirect / trusted vs untrusted `X-Forwarded-Proto`) and Stage 1 Redis `global_rps_limit` pre-route enforcement (`429` + `Retry-After`).
- `pipeline::auth::tests`: Constant-time API key (with multi-key grace period expiry) & HTTP Basic auth, per-route IPv4/IPv6 CIDR allowlist (`403` `ip-not-allowed`), RS256/ES256 JWT validation against live mock JWKS with `kid` key rotation, OAuth2 RFC 7662 Token Introspection with lock-free TTL cache & `invalid_token_status` (`403`), `required_scopes[]` / `required_claims{}` enforcement (`403` `insufficient-scope`), and `REGISTERED_APPS`/`GLOBAL_APPS`/`DEFAULT_APP`.
- `pipeline::request_transform::tests`: Stage 4 parameter & JSON payload validation (`required_headers`, `required_query`, regex/type/min/max, Content-Type, nested `body_required_fields` -> `400`), `${request.*}`/`${auth.*}`/`${system.*}` header & query transforms, `strip_prefix`, and conditional API Mock short-circuiting.
- `pipeline::resilience::tests` & `pipeline::routing::tests`: Straight-Through, Weighted Round-Robin, true atomic `LEAST_CONN`, conditional/canary routing, sticky weighted `traffic_split` (`X-Traffic-Split`), active HTTP health-check `ServiceDiscoveryRegistry`, regex `path_rewrite`, `outbound_auth` with log/Debug redaction, idempotent retries with exponential backoff, lock-free circuit breaker (`Closed` -> `Open` -> `HalfOpen` -> `Closed`), WebSocket `101` duplex pass-through, URL `base_path` rewrite, and `404`/`504` handling.
- `pipeline::traffic::tests`: Atomic Lua Token Bucket `429` + `Retry-After`, adaptive throttling progressive delay + `X-Throttle-Delay-Ms`, plan RPM/monthly quota enforcement, and Vary/Cache-Control GET cache hit/miss.
- `pipeline::response_transform::tests`, `pipeline::error_handler::tests`, `variables::tests`, `telemetry::tests`, `telemetry::metrics::tests`: Auto CORS preflight, response `set_headers`, recursive JSON body PII masking, custom RFC 7807 `502`/`504` sanitization, masked JSON access logging, and live Prometheus `/metrics` + `/admin/status` endpoints.

---

Next: [Control Plane Deep Dive](./control-plane.md) &middot; [REST API Reference](./api-reference.md)
