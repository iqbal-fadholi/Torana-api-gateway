# Installation & Local Setup Guide

This guide walks through setting up local container dependencies, installing and building both the **Next.js Control Plane** and **Rust Data Plane**, configuring environment variables, and running verification checks.

## Prerequisites

| Requirement | Version / Components | Purpose |
| --- | --- | --- |
| **Rust Toolchain** | `rustc` / `cargo` (2021 edition), `clippy`, `rustfmt` | Build, lint, and test `data-plane` (`gateway-data-plane`) |
| **Node.js & pnpm** | Node.js 20+ and `pnpm` | Install dependencies, lint, test (Vitest), and build `control-plane` |
| **Container Runtime** | Docker Compose v2 or Podman Compose | Run local PostgreSQL 16, Redis 7, and Mock HTTP Upstream |
| **Python 3** | Python 3.8+ | JSON, schema, and Markdown link validation inside [`harness/verify.sh`](../harness/verify.sh) |

## Step-by-Step Setup

### 1. Start Local Infrastructure

[`infra/docker-compose.yml`](../infra/docker-compose.yml) defines three infrastructure services with persistent named volumes (`gw_postgres_data`, `gw_redis_data`): PostgreSQL 16 (`gw-postgres`, port `5432`), Redis 7 (`gw-redis`, port `6379`), and a Node 20 echo mock upstream (`gw-mock-upstream`, port `9000`). [`infra/docker-compose.gateway.yml`](../infra/docker-compose.gateway.yml) overlays the containerized production Control Plane (`gw-control-plane`, port `3000`), Rust Data Plane (`gw-data-plane`, ports `8080`/`9090`), Prometheus (`gw-prometheus`, port `9091`), and Grafana (`gw-grafana`, port `3001`, auto-provisioned with Prometheus datasource & Data Plane dashboard) on top of the same Compose network.

<details open>
<summary><strong>Option A: Podman Compose</strong></summary>

```bash
podman compose -f infra/docker-compose.yml up -d
podman ps
```

</details>

<details>
<summary><strong>Option B: Docker Compose</strong></summary>

```bash
docker compose -f infra/docker-compose.yml up -d
docker compose -f infra/docker-compose.yml ps
```

</details>

> [!NOTE]
> Default local service endpoints:
> - **PostgreSQL**: `postgresql://gateway:gateway_dev_password@127.0.0.1:5432/gateway_cp`
> - **Redis**: `redis://127.0.0.1:6379`
> - **Mock Upstream health**: `http://127.0.0.1:9000/health`

### 2. Install & Build the Control Plane

```bash
cd control-plane
pnpm install
pnpm lint
pnpm build
```

All 14 PostgreSQL tables (`users`, `apis`, `routes`, `policies`, `policy_templates`, `aliases`, `applications`, `packages`, `plans`, `subscriptions`, `teams`, `team_members`, `config_snapshots`, `audit_logs`) and the built-in `team_platform_admin` team are automatically initialized via `ensureDatabaseSchema()`. Equivalent SQL migrations are stored in [`control-plane/drizzle/`](../control-plane/drizzle/0000_init.sql).

### 3. Compile & Test the Rust Data Plane

```bash
cd data-plane
cargo build --bin gateway-data-plane
cargo test
```

> [!TIP]
> If your Rust toolchain is installed in a custom directory (such as a local `puccinialin` cache), export `CARGO_HOME`, `RUSTUP_HOME`, and prepend `$CARGO_HOME/bin` to `PATH` before running `cargo` or `./harness/verify.sh`.

### 4. Verify the Full Workspace

Run all invariants, Rust formatting/lint/test gates, and Next.js lint/Vitest/build gates from the repository root:

```bash
./harness/verify.sh all
```

## Environment Variables

### Control Plane (`control-plane/`)

| Variable | Default (Local Dev) | Description |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql://gateway:gateway_dev_password@127.0.0.1:5432/gateway_cp` | PostgreSQL connection string used by `pg` / Drizzle ORM |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis instance used for Pub/Sub publish notifications, quota lookups, and analytics reads |
| `ALIAS_ENCRYPTION_KEY` | `dev-local-alias-encryption-secret-32b` | Secret hashed with SHA-256 to derive AES-256-GCM encryption keys for aliases |
| `INTERNAL_CONFIG_TOKEN` | *Unset* | Optional shared token checked against `X-Internal-Token` on `/internal/config/snapshot` |
| `CONTROL_PLANE_SESSION_SECRET` | *Derived from `ALIAS_ENCRYPTION_KEY`* | Secret used to sign HMAC-SHA256 `gw_session` cookies and Bearer tokens |
| `CONTROL_PLANE_ADMIN_PASSWORD` | `admin123` (non-prod only) | Password verified by `POST /api/v1/auth/login` when signing into Control Plane sessions |
| `DEV_ACTOR_SWITCHER` | `true` (when `NODE_ENV != production`) | Set to `false` to enforce signed session cookies/Bearer tokens on all `/api/v1/*` routes |
| `GATEWAY_OAUTH_PRIVATE_KEY_PEM` | *Ephemeral RSA-2048 key* | Optional PEM private key for signing built-in OAuth2 `client_credentials` RS256 JWTs (`POST /api/v1/oauth/token` & `GET /.well-known/jwks.json`) |
| `GATEWAY_OAUTH_ISSUER` | *Request origin URL* | Optional `iss` claim override for built-in OAuth2 access tokens |

> [!WARNING]
> Always override `ALIAS_ENCRYPTION_KEY` and set `INTERNAL_CONFIG_TOKEN` before deploying outside local development.

### Data Plane (`data-plane/`)

| Variable | Default | Description |
| --- | --- | --- |
| `GATEWAY_LISTEN_ADDR` | `0.0.0.0:8080` | TCP listener socket for incoming HTTP client requests |
| `GATEWAY_ADMIN_ADDR` | `127.0.0.1:9090` | Admin TCP listener exposing Prometheus `GET /metrics` and `GET /health` |
| `GATEWAY_CONFIG_PATH` | *Unset (starts empty)* | Optional bootstrap snapshot JSON file loaded into memory on startup |
| `CONTROL_PLANE_URL` | *Unset (sync disabled)* | Control Plane base URL (e.g., `http://127.0.0.1:3000`) to enable `ConfigSyncService` |
| `INTERNAL_CONFIG_TOKEN` | *Unset* | Value sent in `X-Internal-Token` when fetching snapshots |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis connection for Pub/Sub hot reload, rate limits, monthly quotas, cache, and telemetry |
| `CONFIG_PUBSUB_CHANNEL` | `gateway:config:updated` | Redis Pub/Sub channel carrying `{ "version": N }` notifications |
| `CONFIG_POLL_INTERVAL_SECS` | `30` | Fallback HTTP snapshot polling cadence in seconds |

### Monitoring (`infra/docker-compose.gateway.yml`)

| Variable | Default | Description |
| --- | --- | --- |
| `PROMETHEUS_PORT` | `9091` | Host port mapped to Prometheus UI & API (`:9090` inside container, avoids colliding with Data Plane admin `:9090`) |
| `GRAFANA_PORT` | `3001` | Host port mapped to Grafana UI (`:3000` inside container, avoids colliding with Control Plane `:3000`) |
| `GRAFANA_ADMIN_USER` | `admin` | Initial Grafana administrator username |
| `GRAFANA_ADMIN_PASSWORD` | `admin` | Initial Grafana administrator password |

## Running Both Services

### Option 1: Unified Lifecycle Script (`./gateway.sh`)

Use [`gateway.sh`](../gateway.sh) at the repository root to run the entire stack inside containers by default (`NODE_ENV=production`, `DEV_ACTOR_SWITCHER=false`, Rust `--release`) via [`infra/docker-compose.yml`](../infra/docker-compose.yml) + [`infra/docker-compose.gateway.yml`](../infra/docker-compose.gateway.yml):

```bash
./gateway.sh start                # Starts all 7 containers (auto-builds missing images)
./gateway.sh start --build        # Rebuilds Control Plane & Data Plane images before starting
./gateway.sh start monitoring     # Starts Prometheus (:9091) and Grafana (:3001) containers
./gateway.sh start --foreground   # Streams attached container logs (Ctrl+C stops)
./gateway.sh build [target]       # Explicitly build control-plane / data-plane / all images
./gateway.sh status               # Checks live health & container/host status of all 7 services
./gateway.sh logs -f [target]     # Streams container logs (all | infra | control-plane | data-plane | monitoring)
./gateway.sh stop [target]        # Stops all 7 containers (or a single target); named volumes preserved
./gateway.sh down                 # Stops & removes containers + compose network (named volumes preserved)
./gateway.sh restart data-plane   # Restart a single component (infra | control-plane | data-plane | monitoring | all)
```

Need to run Control Plane and Data Plane natively on your host instead (for local debugging with PID files)? Pass `--host`:

```bash
./gateway.sh start --host              # Infra in containers + Control Plane & Data Plane on host
./gateway.sh start --host --skip-build # Reuse existing .next build and Rust release binary
./gateway.sh logs -f --host            # Tail .gateway-run/*.log
./gateway.sh stop --host               # Stop host processes (add --with-infra to stop infra too)
```

On first run, `./gateway.sh` auto-generates `.env` (`0600`) with random secrets and prints the initial `admin` login password for Control Plane **User Settings -> Sign In**. Compose overrides internal service URLs (`postgres:5432`, `redis:6379`, `http://control-plane:3000`, `http://data-plane:8080`, `http://data-plane:9090`) while keeping `.env` compatible with `--host` mode and local tests.

> [!NOTE]
> Inside container mode, use `http://mock-upstream:9000` to route to the built-in mock upstream (pre-filled as the UI default via `NEXT_PUBLIC_DEFAULT_UPSTREAM_URL`), or `http://host.docker.internal:<PORT>` to reach services running on your host machine.

### Option 2: Manual Two-Terminal Launch

Launch the Control Plane and Data Plane in two terminals:

```bash
# Terminal 1 — Next.js Control Plane (:3000)
cd control-plane
pnpm dev
```

```bash
# Terminal 2 — Rust Data Plane (:8080)
cd data-plane
CONTROL_PLANE_URL=http://127.0.0.1:3000 \
REDIS_URL=redis://127.0.0.1:6379 \
GATEWAY_LISTEN_ADDR=127.0.0.1:8080 \
cargo run --bin gateway-data-plane
```

## Quick Smoke Walkthrough

1. Open `http://localhost:3000` in your browser.
2. In **APIs & OpenAPI**, import the sample OpenAPI 3.0 specification pointing to `http://127.0.0.1:9000`.
3. In **Consumer Apps**, create an application and note the generated `gw_live_...` API key.
4. In **8-Stage Policy Editor**, attach a Stage 3 `IDENTIFY_AND_AUTHORIZE` policy referencing your consumer app (or `GLOBAL_APPS` lookup mode).
5. Click **Preview Effective Policy JSON** to inspect the compiled snapshot, then click **Publish Snapshot**.
6. Test live enforcement against Pingora (`< 1s` sync):

```bash
# Unauthenticated request returns RFC 7807 HTTP 401
curl -i http://127.0.0.1:8080/orders

# Authenticated request proxies through to mock-upstream (HTTP 200)
curl -i -H "X-API-Key: <YOUR_API_KEY>" http://127.0.0.1:8080/orders
```

7. Verify live observability in **Prometheus** (`http://127.0.0.1:9091/targets`) and **Grafana** (`http://127.0.0.1:3001`, default `admin` / `admin` — auto-lands on **Custom API Gateway — Data Plane Overview**).

## Verification Gates

[`harness/verify.sh`](../harness/verify.sh) validates architectural invariants and runs per-milestone checks:

```bash
./harness/verify.sh M1   # Monorepo structure + invariants/links + Rust cargo check + Next.js lint/build
./harness/verify.sh M4   # Full Rust Data Plane fmt, clippy (-D warnings), and cargo test
./harness/verify.sh M12  # Full Rust + Next.js Control Plane lint, Vitest integration tests, and build
./harness/verify.sh all  # Run everything across M1-M12
```

---

Next: [System Architecture Overview](./architecture.md) &middot; [Data Plane Deep Dive](./data-plane.md) &middot; [Control Plane Deep Dive](./control-plane.md) &middot; [REST API Reference](./api-reference.md)
