# Custom API Gateway

**Stateless Rust / Cloudflare Pingora Data Plane + Next.js 15 & PostgreSQL Control Plane** with lock-free hot reload, an 8-stage policy pipeline, consumer monetization, RBAC, and Redis-backed observability.

> [!NOTE]
> Complete technical documentation lives in [`docs/`](./docs/README.md). If you are setting up the repository for the first time, jump straight to the [Installation Guide](./docs/installation.md).

## Architecture Overview

```mermaid
flowchart LR
  Client["Client (HTTP/JSON)"] --> DP["Data Plane (Rust Pingora :8080)<br/>matchit Router &middot; ArcSwap &middot; 8-Stage Pipeline"]
  DP --> Upstream["Upstream Backend (:9000)"]
  DP <-->|"Rate Limit &middot; Quota &middot; Cache &middot; Analytics Events"| Redis["Redis 7 (:6379)"]
  CP["Control Plane (Next.js 15 :3000)"] -->|"Publish Snapshot Event (Pub/Sub)"| Redis
  DP -.->|"Fetch Signed Snapshot (/internal/config/snapshot)"| CP
  CP <-->|"Drizzle ORM &middot; Schemas &middot; Snapshots &middot; Audit Logs"| PG["PostgreSQL 16 (:5432)"]
```

## Key Capabilities

- **Zero-DB Hot Path**: `gateway-data-plane` serves all routes and policies strictly from in-memory `ArcSwap<GatewayRuntimeState>` snapshots compiled by the Control Plane.
- **Zero-Downtime Hot Reload (< 1s)**: Publishing a snapshot broadcasts `{ "version": N }` on Redis Pub/Sub (`gateway:config:updated`), verified via constant-time SHA-256 checksum comparison with automatic 30s HTTP fallback polling.
- **8-Stage Policy Pipeline**: Threat protection, transport enforcement, constant-time API Key & RS256/ES256 JWKS auth, request transform & API mocking, weighted round-robin routing, Redis Lua token-bucket rate limits & GET caching, CORS/PII masking, and normalized RFC 7807 errors.
- **Deterministic Policy Compiler**: Resolves scope precedence (`GLOBAL > METHOD > RESOURCE > API`), rejects conflicting Stage 5 Routing rules or unauthenticated traffic-optimization rules, and substitutes `${alias.*}` per environment (`DEV`, `STAGING`, `PROD`).
- **Control Plane Admin UI & APIs**: OpenAPI 3.0 importer, visual 8-stage policy editor, live Effective Policy JSON preview, monetization (`packages`, `plans`, `subscriptions`), team-based RBAC, audit logging, and real-time analytics (`p50`/`p95`/`p99` latency, 4xx/5xx error rates, top APIs, and quota utilization).

## Quick Start

### One-Command Lifecycle Script (`./gateway.sh`)

Start all components (`infra` + production Control Plane `:3000` + release Rust Data Plane `:8080`/`:9090`) in background daemon mode:

```bash
./gateway.sh start          # Auto-generates .env on first run, builds prod & release, starts all
./gateway.sh status         # Check live health & PIDs across Postgres, Redis, Mock, Control & Data Plane
./gateway.sh logs -f        # Tail Control Plane & Data Plane logs
./gateway.sh stop           # Stop Control Plane & Data Plane (keeps Postgres/Redis containers running)
./gateway.sh stop --with-infra # Also stop infra containers (volumes preserved)
```

Optional flags: `--foreground` (interactive Ctrl+C), `--skip-build`, or component target (`infra | control-plane | data-plane`).

### Manual Component Setup

1. **Start local infrastructure (PostgreSQL 16, Redis 7, Mock Upstream)**

   <details open>
   <summary><strong>Podman Compose</strong></summary>

   ```bash
   podman compose -f infra/docker-compose.yml up -d
   ```

   </details>

   <details>
   <summary><strong>Docker Compose</strong></summary>

   ```bash
   docker compose -f infra/docker-compose.yml up -d
   ```

   </details>

2. **Install Control Plane dependencies & launch UI**

   ```bash
   cd control-plane
   pnpm install
   pnpm dev
   ```

3. **Build & run the Rust Data Plane**

   ```bash
   cd data-plane
   CONTROL_PLANE_URL=http://127.0.0.1:3000 \
   REDIS_URL=redis://127.0.0.1:6379 \
   GATEWAY_LISTEN_ADDR=127.0.0.1:8080 \
   cargo run --bin gateway-data-plane
   ```

4. **Verify all milestones (M1–M6)**

   ```bash
   ./harness/verify.sh all
   ```

## Documentation Map

| Document | Scope |
| --- | --- |
| [`docs/README.md`](./docs/README.md) | Documentation hub, topic index, and M1–M6 milestone wrap-up |
| [`docs/installation.md`](./docs/installation.md) | Prerequisites, step-by-step setup, environment variables, smoke test, and verification gates |
| [`docs/architecture.md`](./docs/architecture.md) | Architecture invariants, monorepo layout, shared contract, 8-stage pipeline, and hot reload |
| [`docs/data-plane.md`](./docs/data-plane.md) | Rust Pingora Data Plane internals (`ProxyHttp`, `ArcSwap`, `matchit`, Stages 1–8, Lua & Redis) |
| [`docs/control-plane.md`](./docs/control-plane.md) | Next.js Control Plane internals (13-table DB schema, Policy Compiler, RBAC, Admin UI views) |
| [`docs/api-reference.md`](./docs/api-reference.md) | Control Plane REST endpoints, Zod schemas, RBAC privileges, monetization, analytics, and RFC 7807 errors |
| [`docs/api-gateway-knowledge-base.md`](./docs/api-gateway-knowledge-base.md) | Original full specification & M1–M6 milestone blueprint (Indonesian) |
| [`AGENTS.md`](./AGENTS.md) | Mandatory agent operating rules & harness loop protocol |
