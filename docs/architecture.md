# Architecture & 8-Stage Policy Pipeline

Custom API Gateway strictly isolates runtime request handling (**Rust Data Plane**) from configuration authoring, policy compilation, and analytics aggregation (**Next.js Control Plane**).

## System Architecture

```mermaid
flowchart TB
  subgraph Edge["Runtime Hot Path (Stateless)"]
    C["Client"] --> P["Rust Data Plane (:8080)<br/>Cloudflare Pingora ProxyHttp<br/>matchit Router + ArcSwap Runtime State"]
    P --> U["Upstream Services (:9000+)"]
  end

  subgraph Shared["Shared Distributed State"]
    R["Redis 7 (:6379)<br/>Pub/Sub (gateway:config:updated)<br/>Lua Token Bucket &middot; Quotas &middot; Cache &middot; Analytics List"]
  end

  subgraph Orchestration["Management & Compiler Plane"]
    CP["Next.js 15 Control Plane (:3000)<br/>Admin UI &middot; OpenAPI Importer &middot; Policy Compiler &middot; RBAC"]
    DB["PostgreSQL 16 (:5432)<br/>APIs &middot; Policies &middot; Plans &middot; Snapshots &middot; Audit Logs"]
    CP <--> DB
  end

  P <--> R
  CP -->|"Publish Snapshot Event"| R
  P -.->|"GET /internal/config/snapshot"| CP
```

## Architectural Hard Invariants

1. **Zero DB on Hot Path**: `data-plane/Cargo.toml` must never include PostgreSQL crates (`sqlx`, `tokio-postgres`, `diesel`, `sea-orm`). Every request is routed and authorized strictly from memory.
2. **Lock-Free Hot Reload**: Snapshot state uses `arc_swap::ArcSwap<GatewayRuntimeState>` rather than blocking `Mutex`/`RwLock` guards on the request path. Corrupt JSON or SHA-256 checksum mismatches are rejected while retaining the previous active state.
3. **No `.unwrap()` / `.expect()` in Pipeline**: Runtime errors inside `data-plane/src/pipeline/` return `Result` and map through Stage 8 (`error_handler.rs`).
4. **Deterministic Policy Precedence**: Scope conflicts compile with strict ordering `GLOBAL > METHOD > RESOURCE > API`, rejecting multiple Stage 5 `ROUTING` policies or `TRAFFIC_OPTIMIZATION` / `MONITOR_SLA` without an active Stage 3 `IDENTIFY_AND_AUTHORIZE` policy.
5. **RFC 7807 & Zero Leakage**: Errors `401`, `403`, `404`, `413`, `429`, `502`, and `504` always emit `Content-Type: application/problem+json` with `X-Request-ID`, stripping `Server` and `X-Powered-By` headers and hiding upstream internals.
6. **Security Hygiene**: API Key hash verification uses constant-time comparison (`subtle::ConstantTimeEq`). Control Plane `/api/v1/*` handlers validate payloads with Zod and enforce RBAC privileges.

## Monorepo Layout

```text
custom-api-gateway-m1-starter/
├── AGENTS.md                        # Mandatory agent rules & harness loop
├── README.md                        # Project overview & quick start
├── docs/
│   ├── README.md                    # Documentation hub
│   ├── installation.md              # Local setup, env vars, smoke test
│   ├── architecture.md              # This file
│   ├── api-reference.md             # REST endpoints, RBAC & error contracts
│   └── api-gateway-knowledge-base.md# Original full design spec (Indonesian)
├── shared/schemas/
│   ├── config-snapshot.schema.json  # JSON Schema Draft 2020-12 contract
│   └── sample-snapshot.json
├── data-plane/                      # Rust Pingora crate (gateway-data-plane)
│   └── src/
│       ├── main.rs                  # Pingora server + ConfigSyncService
│       ├── config/                  # mod.rs, state.rs (ArcSwap/matchit), sync.rs
│       ├── pipeline/                # 8-stage pipeline modules + ProxyHttp
│       ├── variables/mod.rs         # ${request.*}, ${auth.*}, ${system.*}
│       └── telemetry/mod.rs         # Structured JSON access logs & masking
├── control-plane/                   # Next.js 15 App Router + TypeScript + Drizzle
│   ├── drizzle/                     # SQL migrations (0000..0002)
│   └── src/
│       ├── app/                     # Admin UI + /api/v1/* + /internal/*
│       ├── compiler/                # 4-level policy compiler & checksum
│       ├── db/                      # Schema definitions & bootstrap
│       └── lib/                     # OpenAPI parser, Redis, RBAC, Analytics
├── infra/
│   ├── docker-compose.yml           # postgres:16, redis:7, mock-upstream
│   └── mock-upstream/server.mjs
└── harness/
    ├── ANTIGRAVITY_PROMPT.md
    ├── feature-list.json
    └── verify.sh
```

## 8-Stage Policy Pipeline

| Stage | Name | Pingora Hook | Implemented Behavior |
| --- | --- | --- | --- |
| **1** | **Threat Protection** | `early_request_filter` / `request_filter` | `trust_x_forwarded_for` client IP extraction, exact/CIDR `ip_denylist` (`403`), `max_body_bytes` (`413`), streaming JSON depth scanner (`400`) |
| **2** | **Transport** | `request_filter` | HTTPS enforcement flag (`require_https`) |
| **3** | **Identify & Access** | `request_filter` | Constant-time SHA-256 API Key check, RS256/ES256 JWT validation with lock-free `ArcSwap` JWKS cache (`exp`/`iss`/`aud`), and `REGISTERED_APPS`, `GLOBAL_APPS`, `DEFAULT_APP` modes |
| **4** | **Request Processing** | `request_filter` / `upstream_request_filter` | Variable-aware header injection & stripping, `strip_prefix`, and short-circuit API Mocking without contacting upstreams |
| **5** | **Routing** | `upstream_peer` | Mutually exclusive `STRAIGHT_THROUGH` or weighted round-robin `LOAD_BALANCER` with connect & read timeouts |
| **6** | **Traffic Monitoring** | `request_filter` + `logging` | Atomic Redis Lua Token Bucket (`429` + `Retry-After` + `X-RateLimit-Remaining`), plan monthly quota check, GET Service Result Cache, access logging & analytics push |
| **7** | **Response Processing** | `response_filter` | CORS headers, response header stripping (`Server`, `X-Powered-By`), recursive JSON PII masking |
| **8** | **Error Handling** | `fail_to_proxy` / guards | Normalizes 401/403/404/413/429/502/504 responses to RFC 7807 `application/problem+json` with `X-Request-ID` |

## Policy Compiler Rules

The compiler in [`control-plane/src/compiler/index.ts`](../control-plane/src/compiler/index.ts) turns relational tables into one signed `ConfigSnapshot`:

- **4-Level Scope Precedence**: Merges policies ordered low-to-high (`API < RESOURCE < METHOD < GLOBAL`), ensuring `GLOBAL` security or transport overrides cannot be bypassed by API-level settings.
- **Conflict & Dependency Validation**: Rejects snapshots (HTTP `422`) when:
  - A route matches more than one active Stage 5 `ROUTING` policy.
  - A route activates `TRAFFIC_OPTIMIZATION`, `MONITOR_SLA`, or `rate_limits` without an active Stage 3 `IDENTIFY_AND_AUTHORIZE` policy.
  - A referenced `${alias.NAME}` has no value defined for the target environment.
- **Canonical Checksum**: Recursively sorts JSON object keys with `"checksum": ""` and hashes compact UTF-8 JSON with SHA-256 (`sha256:<64 hex>`), verified identically by Rust `verify_raw_snapshot_checksum`.

## Variable Framework & Environment Aliases

| Syntax | Evaluated At | Example Use |
| --- | --- | --- |
| `${request.headers.<name>}`, `${request.query.<name>}`, `${request.path.<param>}`, `${request.client_ip}` | Runtime (Rust) | Header propagation & mock payloads |
| `${auth.application_id}`, `${auth.consumer_name}`, `${auth.jwt.claims.<claim>}` | Runtime (Rust) | Forwarding authenticated caller metadata downstream |
| `${system.request_id}`, `${system.timestamp}` | Runtime (Rust) | Correlation ID injection & mock timestamps |
| `${alias.<ALIAS_NAME>}` | Compile time (Next.js) | Environment-specific upstream URLs (`DEV` / `STAGING` / `PROD`) |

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

If Redis Pub/Sub is temporarily unavailable, `ConfigSyncService` falls back to HTTP polling every `CONFIG_POLL_INTERVAL_SECS` (default `30s`) while active proxy requests continue uninterrupted.

---

Back: [Installation Guide](./installation.md) &middot; Next: [REST API Reference](./api-reference.md)
