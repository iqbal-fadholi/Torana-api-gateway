# System Architecture & 8-Stage Policy Pipeline

Custom API Gateway strictly isolates runtime request handling (**[Rust Data Plane](./data-plane.md)**) from configuration authoring, policy compilation, monetization, RBAC governance, and analytics aggregation (**[Next.js Control Plane](./control-plane.md)**).

## System Architecture

```mermaid
flowchart TB
  subgraph Edge["Runtime Hot Path (Stateless Rust / Pingora)"]
    C["Client (HTTP/JSON)"] --> P["Rust Data Plane (:8080)<br/>Cloudflare Pingora ProxyHttp<br/>matchit Radix Router + ArcSwap&lt;GatewayRuntimeState&gt;"]
    P --> U["Upstream Services (:9000+)"]
  end

  subgraph Shared["Shared Distributed State & Monitoring"]
    R["Redis 7 (:6379)<br/>Pub/Sub (gateway:config:updated)<br/>Lua Token Bucket &middot; Throttling &middot; Quotas &middot; GET Cache &middot; Analytics"]
    Prom["Prometheus (:9091)<br/>Scrapes /metrics (:9090) every 5s"]
    Graf["Grafana (:3001)<br/>Auto-Provisioned 11-Panel Dashboard"]
    Graf --> Prom
  end

  subgraph Orchestration["Management & Compiler Plane (Next.js 15)"]
    CP["Next.js Control Plane (:3000)<br/>Admin Console UI &middot; OpenAPI 3.0 Importer &middot; Policy Compiler &middot; OAuth2 IDP &middot; RBAC"]
    DB["PostgreSQL 16 (:5432)<br/>14 Tables: Users &middot; APIs &middot; Routes &middot; Policies &middot; Plans &middot; Snapshots &middot; Audit Logs"]
    CP <--> DB
  end

  P <--> R
  Prom -.->|"GET /metrics"| P
  CP -->|"Publish Snapshot Event {version}"| R
  P -.->|"GET /internal/config/snapshot"| CP
```

## Architectural Hard Invariants

1. **Zero DB on Hot Path**: [`data-plane/Cargo.toml`](../data-plane/Cargo.toml) never includes PostgreSQL crates (`sqlx`, `tokio-postgres`, `diesel`, `sea-orm`). Every request is routed, authenticated, and shaped strictly from in-memory `ArcSwap<GatewayRuntimeState>` snapshots.
2. **Lock-Free Hot Reload**: Snapshot reads use `arc_swap::ArcSwap::load_full` per request rather than blocking `Mutex`/`RwLock` guards. Invalid JSON or SHA-256 checksum mismatches are rejected while retaining the previous active state.
3. **No `.unwrap()` / `.expect()` in Pipeline**: Runtime errors inside `data-plane/src/pipeline/` return `Result` and map through Stage 8 ([`error_handler.rs`](../data-plane/src/pipeline/error_handler.rs)).
4. **Deterministic Policy Precedence**: Scope conflicts compile with strict ordering `GLOBAL > METHOD > RESOURCE > API`, rejecting multiple Stage 5 `ROUTING` policies or `TRAFFIC_OPTIMIZATION` / `MONITOR_SLA` without an active Stage 3 `IDENTIFY_AND_AUTHORIZE` policy.
5. **RFC 7807 & Zero Leakage**: Errors `401`, `403`, `404`, `413`, `429`, `502`, and `504` always emit `Content-Type: application/problem+json` with `X-Request-ID`, stripping `Server`, `X-Powered-By`, `X-AspNet-Version`, and `X-AspNetMvc-Version` headers and hiding upstream internals.
6. **Security Hygiene**: API Key hash verification uses constant-time comparison (`subtle::ConstantTimeEq`). Control Plane `/api/v1/*` handlers validate payloads with Zod and enforce RBAC functional privileges.

## Monorepo Layout

```text
custom-api-gateway-m1-starter/
├── AGENTS.md                            # Mandatory agent rules & harness loop
├── README.md                            # Project overview & quick start
├── docs/
│   ├── README.md                        # Documentation hub & M1-M12 wrap-up
│   ├── installation.md                  # Local setup, env vars, smoke test, monitoring
│   ├── architecture.md                  # This file
│   ├── data-plane.md                    # Rust Pingora Data Plane deep dive
│   ├── control-plane.md                 # Next.js Control Plane & UI deep dive
│   ├── api-reference.md                 # REST endpoints, OAuth2 IDP, Zod, RBAC & RFC 7807
│   ├── phase-2-enhancement-plan.md      # Phase 2 enhancement plan (M7-M11)
│   └── api-gateway-knowledge-base.md    # Original specification & M1-M12 knowledge base
├── shared/schemas/
│   ├── config-snapshot.schema.json      # JSON Schema Draft 2020-12 contract
│   └── sample-snapshot.json
├── data-plane/                          # Rust Pingora crate (gateway-data-plane)
│   └── src/
│       ├── main.rs                      # Pingora server, ConfigSync, ServiceDiscovery & AdminMetrics
│       ├── config/                      # mod.rs, state.rs (ArcSwap/matchit), sync.rs
│       ├── pipeline/                    # ProxyHttp + Stage 1..8 & resilience modules
│       ├── variables/mod.rs             # ${request.*}, ${auth.*}, ${system.*}
│       └── telemetry/                   # Structured JSON access logs & Prometheus /metrics
├── control-plane/                       # Next.js 15 App Router + TypeScript + Drizzle
│   ├── drizzle/                         # SQL migrations (0000..0002)
│   └── src/
│       ├── app/                         # /api/health, /api/v1/*, /.well-known/jwks.json, /internal/*
│       ├── compiler/                    # 4-level policy compiler & SHA-256 checksum
│       ├── components/                  # GatewayConsole, PolicyDesigner, Dashboard & Admin UI views
│       ├── db/                          # 14-table Drizzle schema & ensureDatabaseSchema()
│       ├── lib/                         # OpenAPI, crypto, OAuth2 IDP, Redis, RBAC, Analytics, GitOps, Zod
│       └── __tests__/                   # 22 Vitest unit, compiler, OAuth2, RBAC, monetization & E2E suites
├── infra/
│   ├── docker-compose.yml               # postgres:16, redis:7, mock-upstream
│   ├── docker-compose.gateway.yml       # control-plane, data-plane, prometheus, grafana
│   ├── prometheus/prometheus.yml        # Scrapes data-plane:9090/metrics every 5s
│   ├── grafana/                         # Auto-provisioned datasource & Data Plane dashboard
│   └── mock-upstream/server.mjs
└── harness/
    ├── ANTIGRAVITY_PROMPT.md
    ├── feature-list.json
    └── verify.sh
```

## Shared `ConfigSnapshot` Contract

The boundary between Control Plane and Data Plane is defined in [`shared/schemas/config-snapshot.schema.json`](../shared/schemas/config-snapshot.schema.json) and kept in lockstep across TypeScript ([`control-plane/src/compiler/types.ts`](../control-plane/src/compiler/types.ts)) and Rust ([`data-plane/src/config/mod.rs`](../data-plane/src/config/mod.rs)):

- `version` (`u64 >= 1`) & `generated_at` (ISO-8601)
- `checksum` (`sha256:<64 hex>`, computed over canonical key-sorted JSON with `"checksum": ""`)
- `global_threat_protection`: `trust_x_forwarded_for`, `max_body_bytes`, `max_json_depth`, `global_rps_limit`, `ip_denylist`, optional `ip_allowlist`
- `routes[]`: `route_id`, `api_id`, optional `protocol` (`REST|WEBSOCKET|GRAPHQL|GRPC`), `method`, `path_pattern`, `mock` (with optional conditional `rules[]`), and compiled `effective_policy` (optional route `threat_protection`, `transport`, `identify_and_authorize` with JWKS/OAuth2 introspection/scopes/claims/Basic/IP, `request_processing` with header/query transforms & `validation`, `routing` with `conditions[]`, `traffic_split`, `service_discovery`, `path_rewrite`, `outbound_auth`, `retry`, `circuit_breaker`, `traffic_monitoring` with `rate_limits`, `throttling`, `cache.vary_headers` / `respect_cache_control`, `response_processing`, and `error_handling` with `custom_responses`)
- `applications`: map of `app_id -> { api_key_hashes, api_key_entries?, plan_rate_limit_rpm?, plan_monthly_quota? }`

## 8-Stage Policy Pipeline

| Stage | Name | Pingora Hook | Implemented Behavior |
| --- | --- | --- | --- |
| **1** | **Threat Protection** | `request_filter` + `request_body_filter` | `trust_x_forwarded_for` client IP extraction, exact & IPv4/IPv6 CIDR `ip_denylist` & `ip_allowlist` whitelist verification (`403`), atomic Redis `global_rps_limit` (`429`), `max_body_bytes` header & streaming enforcement (`413`), streaming `JsonDepthScanner` (`400`) |
| **2** | **Transport** | `request_filter` | Enforces `require_https` via native TLS or trusted `X-Forwarded-Proto: https` (`REJECT_403` or `REDIRECT_308`) |
| **3** | **Identify & Access** | `request_filter` | Constant-time SHA-256 API Key & HTTP Basic verification (`subtle::ConstantTimeEq`), per-route IP CIDR allowlist, RS256/ES256 JWT validation with lock-free `ArcSwap` `JwksCache`, OAuth2 RFC 7662 token introspection with TTL cache, `required_scopes`/`required_claims`, configurable `invalid_token_status` (`401`/`403`), and `REGISTERED_APPS` / `GLOBAL_APPS` / `DEFAULT_APP` lookup modes |
| **4** | **Request Processing** | `request_filter` + `request_body_filter` + `upstream_request_filter` | Parameter & payload validation (`required_headers`, `required_query`, header/query/path types/regex/enum/min/max, `body_allowed_content_types`, JSON `body_required_fields` -> `400`), variable-aware header & query manipulation (`${request.*}`, `${auth.*}`, `${system.*}`), and conditional API Mocking short-circuit |
| **5** | **Routing** | `upstream_peer` + `upstream_request_filter` | Mutually exclusive `STRAIGHT_THROUGH`, `LOAD_BALANCER` (`ROUND_ROBIN`, `WEIGHTED_ROUND_ROBIN`, true lock-free atomic `LEAST_CONN`), `CONDITIONAL`, or `DYNAMIC` routing with weighted sticky `traffic_split` (`X-Traffic-Split`), background `service_discovery` (`DNS_A` & `ACTIVE_HEALTH`), regex `path_rewrite`, `outbound_auth`, idempotent retries, passive circuit breakers, and WebSocket pass-through |
| **6** | **Traffic Monitoring** | `request_filter` + `response_body_filter` + `logging` | Atomic Redis Lua Token Bucket (`429` + `Retry-After` + `X-RateLimit-Remaining`), plan RPM & monthly quota enforcement, non-blocking Adaptive Throttling (`X-Throttle-Delay-Ms`), GET Service Result Cache with `vary_headers` & `respect_cache_control` (`X-Cache: HIT/MISS`), access logging & Redis analytics push |
| **7** | **Response Processing** | `response_filter` + `response_body_filter` | Auto CORS `OPTIONS` preflight & CORS headers (`Access-Control-Allow-Origin`, `Vary: Origin`, `Access-Control-Allow-Methods`), response `set_headers` / `strip_headers`, recursive JSON PII body masking |
| **8** | **Error Handling** | `response_filter` + `fail_to_proxy` | Normalizes 400/401/403/404/413/429/502/504 responses to RFC 7807 `application/problem+json` with `X-Request-ID`, custom per-status templates, masking upstream `5xx` details and stripping `Server`/`X-Powered-By` |

> See [Data Plane Deep Dive](./data-plane.md) for exact Rust symbols, Lua scripts, and Redis keys.

## Policy Compiler Rules

The compiler in [`control-plane/src/compiler/index.ts`](../control-plane/src/compiler/index.ts) turns relational tables into one signed `ConfigSnapshot`:

- **4-Level Scope Precedence**: Merges policies ordered low-to-high (`API < RESOURCE < METHOD < GLOBAL`, tie-broken by `priority`), ensuring `GLOBAL` security or transport overrides cannot be bypassed by API-level settings.
- **Conflict & Dependency Validation**: Rejects snapshots (`HTTP 422`) when:
  - A route matches more than one active Stage 5 `ROUTING` policy.
  - A route has zero Stage 5 `ROUTING` policies and `mockEnabled` is `false`.
  - A route activates `TRAFFIC_OPTIMIZATION`, `MONITOR_SLA`, or `rate_limits` without an active Stage 3 `IDENTIFY_AND_AUTHORIZE` policy.
  - A referenced `${alias.NAME}` has no value defined for the target environment (`DEV`, `STAGING`, `PROD`).
- **Canonical Checksum**: Recursively sorts JSON object keys with `"checksum": ""` and hashes compact UTF-8 JSON with SHA-256 (`sha256:<64 hex>`), verified identically by Rust `verify_raw_snapshot_checksum`.

> See [Control Plane Deep Dive](./control-plane.md) for Drizzle tables, AES-256-GCM alias encryption, RBAC, and Admin UI views.

## Variable Framework & Environment Aliases

| Syntax | Evaluated At | Example Use |
| --- | --- | --- |
| `${request.headers.<name>}`, `${request.query.<name>}`, `${request.path.<param>}`, `${request.client_ip}` | Runtime (Rust) | Header propagation & mock payloads |
| `${auth.application_id}`, `${auth.consumer_name}`, `${auth.jwt.claims.<claim>}` | Runtime (Rust) | Forwarding authenticated caller metadata downstream |
| `${system.request_id}`, `${system.timestamp}` | Runtime (Rust) | Correlation ID injection & UTC RFC 3339 mock timestamps |
| `${alias.<ALIAS_NAME>}` | Compile time (Next.js) | Environment-specific upstream URLs or secrets (`DEV` / `STAGING` / `PROD`) |

## Zero-Downtime Hot Reload

```mermaid
sequenceDiagram
  participant Admin as Control Plane
  participant DB as PostgreSQL
  participant Redis as Redis Pub/Sub
  participant DP as Rust Data Plane

  Admin->>DB: Save compiled ConfigSnapshot (version N, checksum)
  Admin->>Redis: PUBLISH gateway:config:updated {"version": N}
  Redis-->>DP: Notify update (sub-second wakeup)
  DP->>Admin: GET /internal/config/snapshot?version=N
  Admin-->>DP: ConfigSnapshot JSON
  DP->>DP: Validate schema + constant-time SHA-256 checksum
  DP->>DP: ArcSwap::store(new GatewayRuntimeState)
```

If Redis Pub/Sub is temporarily unavailable, `ConfigSyncService` falls back to HTTP polling every `CONFIG_POLL_INTERVAL_SECS` (default `30s`) while active proxy requests continue uninterrupted on their pinned `Arc<GatewayRuntimeState>`.

---

Back: [Installation Guide](./installation.md) &middot; Next: [Data Plane Deep Dive](./data-plane.md) &middot; [Control Plane Deep Dive](./control-plane.md)
