<p align="center">
  <img src="./docs/assets/torana-logo.png" alt="Torana : API Gateway" width="220" />
</p>

<h1 align="center">Torana : API Gateway</h1>

<p align="center">
  <strong>Stateless Rust / Cloudflare Pingora Data Plane + Next.js 15 &amp; PostgreSQL Control Plane + Prometheus &amp; Grafana Observability</strong><br/>
  Lock-free <code>&lt; 1s</code> hot reload &middot; 8-stage policy pipeline &middot; Built-in OAuth2 <code>client_credentials</code> IDP &middot; Consumer monetization &middot; Team RBAC &middot; GitOps portability
</p>

<p align="center">
  <code>Rust 2021</code> &middot; <code>Cloudflare Pingora 0.9</code> &middot; <code>Next.js 15</code> &middot; <code>PostgreSQL 16</code> &middot; <code>Redis 7</code> &middot; <code>Prometheus</code> &middot; <code>Grafana</code> &middot; <a href="./LICENSE"><code>MIT License</code></a>
</p>

> [!NOTE]
> Complete technical documentation lives in [`docs/`](./docs/README.md). For step-by-step setup, environment variables, and verification gates, see the [Installation Guide](./docs/installation.md).

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Key Capabilities](#key-capabilities)
- [8-Stage Policy Pipeline](#8-stage-policy-pipeline)
- [Quick Start](#quick-start)
- [Services & Ports](#services--ports)
- [Monitoring (Prometheus & Grafana)](#monitoring-prometheus--grafana)
- [Verification & Testing](#verification--testing)
- [Documentation Map](#documentation-map)
- [Contributing & Security](#contributing--security)
- [License](#license)

## Architecture Overview

Torana strictly separates runtime request handling (**Rust Data Plane**) from configuration authoring, policy compilation, monetization, RBAC governance, and analytics aggregation (**Next.js Control Plane**). The Data Plane never queries PostgreSQL on the hot path; every route and policy is served from an in-memory `ArcSwap<GatewayRuntimeState>` snapshot synchronized via Redis Pub/Sub.

```mermaid
flowchart LR
  Client["Client (HTTP / WS / JSON)"] --> DP["Rust Data Plane (:8080)<br/>Cloudflare Pingora &middot; matchit &middot; ArcSwap<br/>8-Stage Policy Pipeline"]
  DP --> Upstream["Upstream Services (:9000+)"]
  DP <-->|"Rate Limit &middot; Throttling &middot; Quota &middot; Cache &middot; Analytics"| Redis["Redis 7 (:6379)"]
  CP["Next.js Control Plane (:3000)<br/>Admin UI &middot; Policy Compiler &middot; OAuth2 IDP &middot; RBAC"] -->|"Publish {version} (Pub/Sub)"| Redis
  DP -.->|"GET /internal/config/snapshot (SHA-256)"| CP
  CP <-->|"Drizzle ORM &middot; 14 Tables"| PG["PostgreSQL 16 (:5432)"]
  Prom["Prometheus (:9091)"] -.->|"Scrape /metrics (:9090)"| DP
  Graf["Grafana (:3001)"] -->|"PromQL 11-Panel Dashboard"| Prom
```

## Key Capabilities

- **Zero-DB Hot Path & Lock-Free Hot Reload (`< 1s`)**: `gateway-data-plane` serves traffic strictly from `ArcSwap<GatewayRuntimeState>` with per-method `matchit` radix routers. Publishing a snapshot broadcasts `{ "version": N }` on `gateway:config:updated`, verified via constant-time SHA-256 checksum comparison with 30-second HTTP fallback polling.
- **Enterprise Security & Built-in OAuth2 IDP**: Constant-time SHA-256 API Keys (with multi-key grace-period rotation), HTTP Basic, IPv4/IPv6 CIDR denylist & whitelist, RS256/ES256 JWT validation with lock-free `JwksCache`, OAuth2 RFC 7662 token introspection, fine-grained `required_scopes`/`required_claims`, plus built-in `POST /api/v1/oauth/token` (`client_credentials`) and `GET /.well-known/jwks.json`.
- **Advanced Traffic Control & Resilience**: Atomic Redis Lua Token Bucket rate limits, progressive non-blocking **Adaptive Throttling** (`X-Throttle-Delay-Ms`), Vary-aware & `Cache-Control`-compliant GET caching (`X-Cache`), weighted multi-version sticky **Traffic Splitting** (`X-Traffic-Split`), true atomic **Least-Connections** LB, background **Service Discovery** (`DNS_A` & `ACTIVE_HEALTH`), idempotent exponential-backoff retries, lock-free circuit breakers, and WebSocket pass-through.
- **Deterministic Policy Compiler**: Resolves scope precedence (`GLOBAL > METHOD > RESOURCE > API`), rejects conflicting Stage 5 Routing rules or unauthenticated traffic-optimization rules, and substitutes AES-256-GCM-encrypted `${alias.*}` variables per environment (`DEV`, `STAGING`, `PROD`).
- **Control Plane Admin Console & GitOps**: Per-user `scrypt` authentication with lockout, team-based RBAC, OpenAPI 3.0 import & policy-preserving re-sync, Hybrid 8-Stage Policy Designer (presets, Quick Fixes, Guided Mode, dry-run simulator), Snapshot Diff / 1-click Rollback / Draft Discard / Cross-Env Promotion, secret-safe GitOps JSON/YAML export/import, built-in "Try It" Playground, Monetization (`packages`, `plans`, `subscriptions`), System Dashboard, and Time-Series Analytics.

## 8-Stage Policy Pipeline

| Stage | Name | Core Capabilities |
| --- | --- | --- |
| **1** | **Threat Protection** | Trusted `X-Forwarded-For` IP extraction, IPv4/IPv6 CIDR `ip_denylist` & `ip_allowlist` (`403`), atomic Redis `global_rps_limit` (`429`), streaming `max_body_bytes` (`413`), streaming `JsonDepthScanner` (`400`) |
| **2** | **Transport** | Enforces `require_https` via native TLS or trusted `X-Forwarded-Proto: https` (`REJECT_403` or `REDIRECT_308`) |
| **3** | **Identify & Authorize** | Constant-time API Key & HTTP Basic, per-route IP CIDR allowlist, RS256/ES256 JWT/JWKS, OAuth2 RFC 7662 introspection with TTL cache, `required_scopes`/`required_claims`, configurable `invalid_token_status` (`401`/`403`) |
| **4** | **Request Processing** | Parameter & JSON payload validation (`required_headers`, `required_query`, regex/type/enum/min/max, `body_required_fields` -> `400`), header/query transforms with `${request.*}`/`${auth.*}`/`${system.*}`, conditional API Mocking |
| **5** | **Routing** | Straight-Through, Load Balancer (`ROUND_ROBIN`, `WEIGHTED_ROUND_ROBIN`, true atomic `LEAST_CONN`), Conditional/Canary, sticky weighted `traffic_split`, active `service_discovery` (`DNS_A`/`ACTIVE_HEALTH`), regex `path_rewrite`, `outbound_auth`, retries, circuit breakers, WebSocket upgrade |
| **6** | **Traffic Monitoring** | Atomic Redis Lua Token Bucket (`429` + `Retry-After` + `X-RateLimit-Remaining`), plan RPM & monthly quota enforcement, Adaptive Throttling (`X-Throttle-Delay-Ms`), Vary/Cache-Control GET caching (`X-Cache`), structured JSON access logs & Redis analytics |
| **7** | **Response Processing** | Auto CORS `OPTIONS` preflight (`204`), CORS headers, response `set_headers`/`strip_headers`, recursive JSON PII body masking |
| **8** | **Error Handling** | Normalized RFC 7807 `application/problem+json` with `X-Request-ID`, custom per-status error templates, upstream 5xx masking & header sanitization (`Server`, `X-Powered-By`) |

## Quick Start

### Prerequisites

- **Docker Compose v2** or **Podman Compose** (for containerized mode)
- **Rust toolchain (`rustc`/`cargo` 2021 edition)**, **Node.js 20+**, **pnpm**, and **Python 3** (for local `--host` dev & verification)

### 1. Clone the Repository

```bash
git clone https://github.com/iqbal-fadholi/Torana-api-gateway.git
cd Torana-api-gateway
```

### 2. Start the Full Stack with One Command (`./gateway.sh`)

[`gateway.sh`](./gateway.sh) launches all **7 containers** (`postgres`, `redis`, `mock-upstream`, production `control-plane`, release `data-plane`, `prometheus`, and `grafana`) via [`infra/docker-compose.yml`](./infra/docker-compose.yml) + [`infra/docker-compose.gateway.yml`](./infra/docker-compose.gateway.yml):

```bash
./gateway.sh start               # Auto-generates .env on first run, builds missing images, starts all 7 containers
./gateway.sh status              # Check live health & container/PID status across all components
./gateway.sh logs -f             # Stream container logs (or target: infra | control-plane | data-plane | monitoring)
./gateway.sh build               # Rebuild Control Plane & Data Plane container images
./gateway.sh stop                # Stop all 7 containers (named volumes preserved)
./gateway.sh down                # Stop & remove containers and network (named volumes preserved)
```

Optional flags: `--build` (force rebuild), `--foreground` (attach logs; Ctrl+C stops), `--host` (run Control Plane & Data Plane natively on the host with PID files), or component target (`infra | control-plane | data-plane | monitoring | prometheus | grafana`).

> [!TIP]
> On first launch, open `http://127.0.0.1:3000` to create your initial Platform Admin account via `/setup`. In container mode, sample upstreams default to `http://mock-upstream:9000`; to route to a backend running directly on your host machine, point the upstream URL to `http://host.docker.internal:<PORT>`.

### 3. Manual Local Development (Optional)

<details>
<summary><strong>Run Control Plane &amp; Data Plane natively on host</strong></summary>

1. Start local infrastructure (`postgres:16`, `redis:7`, `mock-upstream`):
   ```bash
   docker compose -f infra/docker-compose.yml up -d
   # or: podman compose -f infra/docker-compose.yml up -d
   ```
2. Launch Next.js Control Plane (`:3000`):
   ```bash
   cd control-plane && pnpm install && pnpm dev
   ```
3. Launch Rust Data Plane (`:8080` proxy, `:9090` admin/metrics):
   ```bash
   cd data-plane && \
   CONTROL_PLANE_URL=http://127.0.0.1:3000 \
   REDIS_URL=redis://127.0.0.1:6379 \
   GATEWAY_LISTEN_ADDR=127.0.0.1:8080 \
   cargo run --bin gateway-data-plane
   ```

</details>

## Services & Ports

| Service | Container | Host URL / Port | Notes |
| --- | --- | --- | --- |
| **Control Plane (Admin UI & API)** | `gw-control-plane` | `http://127.0.0.1:3000` | Next.js 15 App Router, `/api/v1/*`, `/.well-known/jwks.json` |
| **Data Plane (Proxy)** | `gw-data-plane` | `http://127.0.0.1:8080` | Public HTTP/WebSocket entry point (Cloudflare Pingora) |
| **Data Plane (Admin & Metrics)** | `gw-data-plane` | `http://127.0.0.1:9090` | `GET /metrics` (Prometheus), `GET /admin/status`, `GET /health` |
| **Prometheus** | `gw-prometheus` | `http://127.0.0.1:9091` | Scrapes `data-plane:9090/metrics` every `5s` |
| **Grafana** | `gw-grafana` | `http://127.0.0.1:3001` | Default login `admin` / `admin` (override via `.env`) |
| **PostgreSQL 16** | `gw-postgres` | `127.0.0.1:5432` | 14 Control Plane tables (`gateway_cp`) |
| **Redis 7** | `gw-redis` | `127.0.0.1:6379` | Pub/Sub hot reload, rate limits, throttling, quotas, cache, analytics |
| **Mock Upstream** | `gw-mock-upstream` | `http://127.0.0.1:9000` | Echo server with delay & error simulation for testing |

## Monitoring (Prometheus & Grafana)

Torana ships with a ready-to-use observability stack out of the box:

- **Prometheus (`http://127.0.0.1:9091`)**: Configured via [`infra/prometheus/prometheus.yml`](./infra/prometheus/prometheus.yml) to scrape `gateway-data-plane` (`data-plane:9090/metrics`) every `5s`.
- **Grafana (`http://127.0.0.1:3001`)**: Auto-provisioned with the Prometheus datasource and an 11-panel home dashboard (**Custom API Gateway — Data Plane Overview**, [`infra/grafana/dashboards/custom-api-gateway.json`](./infra/grafana/dashboards/custom-api-gateway.json)) tracking Data Plane status, total requests, RPS throughput, 5xx error rate %, snapshot version, active routes, status-class throughput, latency percentiles (`p50`/`p95`/`p99`), cache hits, and upstream errors.

```bash
./gateway.sh start monitoring    # Start only Prometheus & Grafana containers
./gateway.sh logs -f monitoring  # Follow Prometheus & Grafana logs
```

## Verification & Testing

Run architectural invariants, Markdown link checks, Rust formatting/Clippy (`-D warnings`)/tests (**64 tests**), and Next.js lint/Vitest (**22 test files, 71 tests**)/production build via [`harness/verify.sh`](./harness/verify.sh):

```bash
./harness/verify.sh all          # Run all verification gates across M1-M12
./harness/verify.sh M12          # Run Rust + Control Plane quality & test gates
```

## Documentation Map

| Document | Scope |
| --- | --- |
| [`docs/README.md`](./docs/README.md) | Documentation hub, topic index, and **M1–M12** (39 features) milestone wrap-up |
| [`docs/installation.md`](./docs/installation.md) | Prerequisites, step-by-step setup, environment variables, monitoring setup, smoke test, and verification gates |
| [`docs/architecture.md`](./docs/architecture.md) | Architecture invariants, monorepo layout, shared `ConfigSnapshot` contract, 8-stage pipeline, and hot reload |
| [`docs/data-plane.md`](./docs/data-plane.md) | Rust Pingora Data Plane internals (`ProxyHttp`, `ArcSwap`, `matchit`, Stages 1–8, Lua & Redis, Service Discovery) |
| [`docs/control-plane.md`](./docs/control-plane.md) | Next.js Control Plane internals (14-table DB schema, Policy Compiler, per-user Auth, OAuth2 IDP, RBAC, Admin UI) |
| [`docs/api-reference.md`](./docs/api-reference.md) | Control Plane REST endpoints, OAuth2 `client_credentials` flow, Zod schemas, RBAC, runtime headers, and RFC 7807 errors |
| [`docs/api-gateway-knowledge-base.md`](./docs/api-gateway-knowledge-base.md) | Full design specification & M1–M12 reference coverage matrix (Indonesian) |
| [`docs/phase-2-enhancement-plan.md`](./docs/phase-2-enhancement-plan.md) | Phase 2 enhancement roadmap (M7–M11, completed) |
| [`AGENTS.md`](./AGENTS.md) | Engineering hard invariants & automated harness operating manual |

## Contributing & Security

- **Architectural Invariants**: Contributions must preserve zero DB dependencies in `data-plane/Cargo.toml`, lock-free `ArcSwap` hot-path reads, zero `.unwrap()`/`.expect()` in `data-plane/src/pipeline/`, constant-time secret comparisons, Zod input validation, and RFC 7807 error formatting.
- **Before Opening a PR**: Ensure `./harness/verify.sh all` exits with code `0` and keep `shared/schemas/config-snapshot.schema.json`, `data-plane/src/config/mod.rs`, and `control-plane/src/compiler/types.ts` synchronized for any snapshot contract changes.
- **Security**: Never commit `.env` or production secrets. Override `ALIAS_ENCRYPTION_KEY`, `CONTROL_PLANE_SESSION_SECRET`, `INTERNAL_CONFIG_TOKEN`, and `GRAFANA_ADMIN_PASSWORD` before deploying outside local development.

## License

This project is licensed under the **MIT License** — see the [`LICENSE`](./LICENSE) file for details.

Copyright &copy; 2026 **Muhammad Iqbal Fadholi**.
