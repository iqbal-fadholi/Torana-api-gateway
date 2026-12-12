# Control Plane Deep Dive (`control-plane/`)

The **Control Plane** (`gateway-control-plane`) is the management, policy compilation, security governance, monetization, and observability plane built with **Next.js 15 App Router**, **React 19**, **TypeScript (`strict: true`)**, **Tailwind CSS v4**, **shadcn/ui (New York / Zinc)**, **Recharts**, **Sonner**, **cmdk**, **Drizzle ORM (`pg`)**, **Zod**, **ioredis**, and **Vitest**.

> [!NOTE]
> The Control Plane is completely decoupled from runtime client proxy traffic. It compiles relational policies and consumer subscriptions into an immutable, SHA-256-signed `ConfigSnapshot` stored in PostgreSQL and broadcasts lightweight `{ "version": N }` notifications to Rust Data Plane instances over Redis Pub/Sub.

## Module Architecture

```text
control-plane/
├── drizzle/
│   ├── 0000_init.sql               # Core tables (apis, routes, policies, templates, aliases, apps, snapshots, audit)
│   ├── 0001_monetization.sql       # Monetization tables (packages, plans, subscriptions)
│   └── 0002_rbac.sql               # RBAC tables (teams, team_members + default platform admin seed)
└── src/
    ├── db/
    │   ├── schema.ts               # Drizzle pgTable definitions for all 13 PostgreSQL tables
    │   └── index.ts                # Pool singleton, ensureDatabaseSchema() auto-DDL & admin seed
    ├── compiler/
    │   ├── types.ts                # TypeScript ConfigSnapshot & RouteSpec contract (synced with Rust & JSON Schema)
    │   └── index.ts                # 4-level precedence compiler, validator, alias resolver, checksum, Redis publish
    ├── lib/
    │   ├── api-helpers.ts          # Zod body parser, prefixed UUIDs, audit_logs writer, PG error mapper
    │   ├── crypto.ts               # gw_live_* API key generator, SHA-256 hash, AES-256-GCM alias encryption
    │   ├── gitops.ts               # Declarative JSON/YAML export/import bundle (secret-safe) & OpenAPI Re-Sync
    │   ├── global-search.ts        # Client-side Search Anything index, ranking, highlighting & recent history
    │   ├── onboarding-and-recipes.ts # 4-step Onboarding Checklist evaluator, 4 Recipe Playbooks & Quick Glossary
    │   ├── openapi.ts              # OpenAPI 3.0 parser (JSON/YAML, servers, basePath, paths/methods -> routes + upstream)
    │   ├── pipeline-simulator.ts   # Scope Precedence Waterfall, Rate/Canary visualizer & 5-scenario Dry-Run Simulator
    │   ├── policy-designer-helpers.ts # Policy presets, compiler conflict Quick Fixes & JSON Diff helpers
    │   ├── policy-guides.ts        # 8-stage plain-language guides, tips, pitfalls, Before/After & field tooltips
    │   ├── rbac.ts                 # 5 functional privileges, team membership check, Stage 1/Alias security guard
    │   ├── redis.ts                # publishConfigUpdated() on gateway:config:updated
    │   ├── system-health.ts        # Aggregator probing /admin/status, Redis/PG latency, OS CPU/RAM & snapshot sync
    │   ├── analytics.ts            # Redis event & quota aggregation (p50/p95/p99, 4xx/5xx, top APIs)
    │   └── validation.ts           # Zod request schemas for all /api/v1/* endpoints
    ├── app/
    │   ├── page.tsx                # Server shell rendering <GatewayConsole />
    │   ├── internal/config/snapshot/route.ts   # Data Plane pull endpoint (?version=N, X-Internal-Token)
    │   └── api/                    # /api/health & /api/v1/* REST Route Handlers
    ├── components/                 # Next.js Admin Console UI (Tailwind CSS v4 + shadcn/ui New York)
    │   ├── ui/                     # Reusable shadcn/ui primitives (Button, Card, Dialog, Sidebar, Chart, Command, Sonner, etc.)
    │   ├── console/                # GatewayConsole shell, collapsible shadcn Sidebar, Topbar & Promote Environment dialog
    │   ├── policy-designer/        # Modular 8-Stage Policy Designer (StageAccordionCard, StageStructuredForm, InspectorPanel)
    │   ├── settings/               # Modular User Settings, Users, RBAC Teams, Snapshots & Audit tabs
    │   ├── GatewayConsole.tsx      # Public entry re-export for console/GatewayConsole
    │   ├── DashboardView.tsx       # System Dashboard (Data Plane ONLINE/OFFLINE, Redis/PG latency, CPU/RAM, Traffic, Audit)
    │   ├── ApisView.tsx            # API Registry, Route CRUD, Mock toggle, OpenAPI 3.0 Importer & GitOps
    │   ├── PolicyDesigner.tsx      # Public entry re-export for policy-designer/PolicyDesigner
    │   ├── PublishReviewModal.tsx  # Pre-publish grouped diff & PROD safeguard Dialog
    │   ├── GuideDiagrams.tsx       # Inline SVG Pipeline/Waterfall/Rate-Canary diagrams & Dry-Run Simulator
    │   ├── HelpTooltip.tsx         # Accessible ? Popover tooltips for technical gateway fields
    │   ├── OnboardingChecklist.tsx # 4-step DB-driven dismissible Getting Started checklist
    │   ├── PlaybooksView.tsx       # 4 ready-to-use Recipe Playbooks with flow SVGs & 1-click Apply Recipe
    │   ├── GlobalSearchModal.tsx   # Cmd+K Search Anything CommandDialog (category chips, highlights, recent, deep-links)
    │   ├── QuickGlossaryModal.tsx  # Help / sidebar searchable CommandDialog (cmdk) API Gateway glossary
    │   ├── TemplatesView.tsx       # Reusable multi-stage policy template manager & 1-click apply
    │   ├── AliasesView.tsx         # DEV/STAGING/PROD alias manager with secret encryption toggle
    │   ├── ConsumersView.tsx       # Consumer Applications, API Key rotation, Packages, Plans, Subscriptions
    │   ├── AnalyticsView.tsx       # Observability dashboard (shadcn Recharts time-series, KPIs, top APIs, quotas, traces)
    │   ├── TryItPlayground.tsx     # Built-in "Try It" gateway request runner Dialog (X-Request-ID/X-Cache/RateLimit)
    │   ├── UserSettingsView.tsx    # Public entry re-export for settings/UserSettingsView
    │   ├── AuthShell.tsx           # Auth card shell for /login, /setup & /change-password
    │   ├── types.ts                # UI view models & STAGE_DEFINITIONS metadata
    │   └── icons.tsx               # Unified lucide-react icons + brand logo glyph
    └── __tests__/                  # Vitest integration & unit test suites
```

## PostgreSQL Schema & Bootstrap (`src/db/`)

`ensureDatabaseSchema()` (`src/db/index.ts`) runs `CREATE TABLE IF NOT EXISTS` statements idempotently on first DB access and seeds the built-in `team_platform_admin` team containing actor `"admin"` with all 5 functional privileges. Equivalent standalone SQL migrations live in [`control-plane/drizzle/`](../control-plane/drizzle/0000_init.sql).

```mermaid
erDiagram
  apis ||--o{ routes : "has routes (cascade)"
  packages ||--o{ plans : "defines tiers (cascade)"
  plans ||--o{ subscriptions : "subscribed via (cascade)"
  applications ||--o{ subscriptions : "subscribes (cascade)"
  teams ||--o{ team_members : "contains actors (cascade)"

  apis {
    text id PK
    text name
    text slug
    text version
    text protocol
    text base_path
    text status
    jsonb openapi_spec_json
    jsonb tags
  }
  routes {
    text id PK
    text api_id FK
    text method
    text path_pattern
    boolean mock_enabled
    jsonb mock_response_json
  }
  policies {
    text id PK
    text scope_type
    text scope_id
    int stage
    text policy_type
    jsonb config_json
    boolean enabled
    int priority
  }
  aliases {
    text id PK
    text env
    text name
    text value_encrypted
    boolean is_secret
  }
  applications {
    text id PK
    text name
    text owner_team_id
    text api_key_hash
    text oauth_client_id
    jsonb allowed_ips
    text status
  }
  config_snapshots {
    bigint version PK
    text checksum_sha256
    jsonb payload_json
    text published_by
  }
  audit_logs {
    text id PK
    text actor
    text team_id
    text action
    text resource_type
    text resource_id
    jsonb details_json
  }
```

Additional governance & monetization tables:
- **`policy_templates`**: Stores reusable multi-stage policy arrays (`policies_json`) by unique `name`.
- **`packages`**: Groups `api_ids` into monetizable API products (`ACTIVE` / `ARCHIVED`).
- **`plans`**: Defines `rate_limit_rpm`, `monthly_quota`, and `price_monthly_cents` per package.
- **`subscriptions`**: Unique `(application_id, plan_id)` binding with status `ACTIVE | SUSPENDED | CANCELLED`.
- **`teams` & `team_members`**: Maps `actor_id` members to granted functional privileges (`privileges` JSONB array).

## Policy Compiler Engine (`src/compiler/index.ts`)

The compiler transforms relational PostgreSQL state into one deterministic `ConfigSnapshot` via `compileFromDatabase()` and `compileSnapshotFromInputs()`:

### 1. Asset Selection & Monetization Merge
- Excludes APIs whose status is `"DEPRECATED"`.
- Excludes consumer applications whose status is not `"ACTIVE"`.
- Joins active `subscriptions` with active `plans` per `application_id`. When an application holds multiple active subscriptions, the compiler takes `Math.max()` for `planRateLimitRpm` and `planMonthlyQuota` and writes `plan_rate_limit_rpm` and `plan_monthly_quota` into `snapshot.applications[app_id]`.

### 2. 4-Level Scope Precedence & Matching

Policies with `enabled = true` are matched against each route (`isPolicyMatchingRoute`) and sorted low-to-high (`API < RESOURCE < METHOD < GLOBAL`, then ascending `priority`):

| Precedence Rank | `scopeType` | Matching Rule (`scopeId`) |
| --- | --- | --- |
| `1` (Lowest) | `API` | `scopeId === route.apiId` |
| `2` | `RESOURCE` | `scopeId === "${route.apiId}:${route.pathPattern}"` or `scopeId === route.pathPattern` |
| `3` | `METHOD` | `scopeId === route.id` or `scopeId === "${route.method}:${route.pathPattern}"` |
| `4` (Highest) | `GLOBAL` | `scopeId === null` or `scopeId === ""` |

### 3. Conflict & Dependency Validation (`PolicyCompileError` → HTTP 422)

Compilation aborts with `PolicyCompileError` (returning `HTTP 422` on `/api/v1/compiler/preview` and `/api/v1/snapshots/publish`) if any of these invariants fail:
1. **Mutually Exclusive Stage 5 Routing**: A route matches more than 1 active `ROUTING` (`stage === 5`) policy.
2. **Missing Routing Target**: A route has `0` active Routing policies and `mockEnabled === false`.
3. **Auth Prerequisite for Traffic Control**: A route enables `TRAFFIC_OPTIMIZATION`, `MONITOR_SLA`, or `rate_limits[]` without an active Stage 3 `IDENTIFY_AND_AUTHORIZE` policy.
4. **Missing Environment Alias**: Any `${alias.NAME}` placeholder in Stage 1 or route `effective_policy` has no entry in `aliases` for the target environment (`DEV`, `STAGING`, or `PROD`).

### 4. Stage Merge Semantics, Alias Substitution & Checksum
- **Stage 1 (`global_threat_protection`)**: Merged across enabled `GLOBAL` policies (`stage === 1` or `THREAT_PROTECTION`), starting from defaults (`max_body_bytes: 1048576`, `max_json_depth: 16`, `global_rps_limit: 5000`, `trust_x_forwarded_for: false`, `ip_denylist: []`).
- **Stage 2 (`transport`)**: Higher precedence overwrites `require_https` and optional `on_plain_http` (`"REJECT_403"` | `"REDIRECT_308"`).
- **Stage 3 (`identify_and_authorize`)**: Highest-precedence matching policy wins (`methods`, `lookup_mode`, `api_key_header`, `jwks_uri`, `jwt_issuer`, `jwt_audience`, `allowed_app_ids`, plus Phase 2 `basic_users`, `allowed_ips`, `required_scopes`, `required_claims`).
- **Stage 4 (`request_processing`)**: Merges `set_headers` and `set_query` (higher precedence wins per key) and unions `strip_headers` and `strip_query`.
- **Stage 5 (`routing`)**: Supports `upstreams[]` (or single `upstream_url`), `strategy`, `algorithm`, `connect_timeout_ms`, `read_timeout_ms` (or `timeout_ms`), `strip_prefix`, plus optional Phase 2 `path_rewrite` (`pattern`/`replacement` regex validated at compile time), `conditions[]` (`HEADER`/`QUERY`/`JWT_CLAIM` + `canary_percent`), `outbound_auth` (`BEARER`/`API_KEY`/`BASIC`/`HEADER` with `${alias.*}` resolution), `retry` (`max_retries`, `backoff_ms`, `max_backoff_ms`, `retry_on_statuses`), `circuit_breaker` (`failure_threshold`, `open_duration_ms`, `half_open_max_requests`), and `route.protocol` (`REST` | `WEBSOCKET` | `GRAPHQL` | `GRPC`).
- **Stage 6 (`traffic_monitoring`)**: Merges sub-features (`rate_limits`, `cache`, `log_invocation`) with higher precedence overriding per sub-feature.
- **Stage 7 (`response_processing`)**: Always seeds `strip_headers` with `["Server", "X-Powered-By"]` plus any configured headers, merges `cors` (including optional `allow_headers` / `max_age_secs`) and `set_headers`, and carries `mask_response_body` plus unioned `mask_fields`.
- **Stage 8 (`error_handling`)**: Forces `format: "RFC7807"`, resolves `hide_upstream_details` (default `true`), and merges `custom_responses` per status code (`401`, `403`, `429`, `502`, `504`, etc.) following precedence. Route `mockResponseJson` also supports optional conditional `rules[]` (`match` + `status_code`/`headers`/`body`).
- **Alias Resolution (`substituteAliasesInValue`)**: Decrypts aliases via `decryptAliasValue()` for the requested `env` and substitutes `${alias.NAME}` recursively across strings, arrays, and objects.
- **Canonical Checksum (`computeSnapshotChecksum`)**: Sets `"checksum": ""`, recursively sorts all JSON object keys alphabetically (`canonicalizeJson`), omits `undefined` fields, and hashes UTF-8 JSON with SHA-256 (`sha256:<64 hex>`).
- **Publish (`publishSnapshotFromDatabase`)**: Persists the snapshot into `config_snapshots`, publishes `{"version": N}` to Redis channel `gateway:config:updated` via `publishConfigUpdated()`, and writes an `audit_logs` record (`PUBLISH_CONFIG_SNAPSHOT`).

## Core Control Plane Libraries (`src/lib/`)

### Cryptography (`lib/crypto.ts`)
- **API Keys**: `generateApiKey()` produces `gw_live_<48 hex chars>` (24 random bytes). `hashApiKey()` computes `sha256:<64 hex chars>`; plaintext keys are returned only on creation or rotation (`rotateApiKey: true`) and never persisted in PostgreSQL.
- **AES-256-GCM Alias Encryption**: `encryptAliasValue()` derives a 32-byte key via `SHA-256(ALIAS_ENCRYPTION_KEY)` and formats ciphertexts as `enc:v1:<12-byte iv hex>:<16-byte auth tag hex>:<ciphertext hex>`. Secret aliases (`isSecret: true`) are always returned masked as `"********"` by `GET /api/v1/aliases`.

### Session Auth, RBAC & Audit Trail (`lib/session-auth.ts`, `lib/rbac.ts`, `lib/api-helpers.ts`)
- **Signed Session Auth (`lib/session-auth.ts`)**: `POST /api/v1/auth/login` validates credentials against `CONTROL_PLANE_ADMIN_PASSWORD` (default `"admin123"` in non-production) and signs `gw_sess_v1` HMAC-SHA256 session tokens stored in `HttpOnly` cookie `gw_session` (or accepted via `Authorization: Bearer ...`). When `DEV_ACTOR_SWITCHER=false` (or `NODE_ENV=production` without opt-in), unauthenticated `/api/v1/*` requests return `HTTP 401`.
- **Dev Actor Fallback**: When `DEV_ACTOR_SWITCHER=true`, `getActorFromRequest()` falls back to `x-actor-id` (defaults to `"admin"`) and optional `x-team-id`.
- **Privileges**: `MANAGE_APIS`, `MANAGE_POLICIES`, `MANAGE_SECURITY`, `MANAGE_PLANS`, `VIEW_ANALYTICS`.
- **Security-Sensitive Mutations**: `isSecuritySensitivePolicy()` flags any policy with `stage === 1` or `policyType` containing `THREAT` or `IP_DENY`. Mutating those policies, `/api/v1/aliases/*`, or `/api/v1/teams/*` strictly requires `MANAGE_SECURITY`; unauthorized callers receive `HTTP 403`.
- **Audit Trail**: Every `POST`, `PATCH`, and `DELETE` handler calls `recordAuditLog()` storing `actor`, `teamId`, `action`, `resourceType`, `resourceId`, and `detailsJson`.

### OpenAPI 3.0 Importer (`lib/openapi.ts`)
`parseOpenApiSpec()` validates `openapi: "3.x"`, extracts `info.title`, `info.version`, `servers[0].url` (preserving `${alias.*}` expressions if present), normalizes `basePath` and route patterns, and produces a batch of `ParsedOpenApiRoute` entries. `POST /api/v1/openapi/import` inserts the `apis` record, bulk-inserts `routes`, and automatically creates an API-scoped Stage 5 `ROUTING` policy if an upstream URL is provided (`createRoutingPolicy !== false`).

### Analytics Aggregator (`lib/analytics.ts`)
`fetchAnalyticsSummary()` connects to Redis and PostgreSQL in parallel:
- Reads the latest up to 5,000 events from Redis list `{prefix}:analytics:events` (`LRANGE 0 4999`).
- Reads `{prefix}:quota:<appId>:current` counters via `MGET`.
- Computes `totalRequests`, `count4xx`, `count5xx`, `errorRate4xxPct`, `errorRate5xxPct`, `latencyPercentiles` (`p50Ms`, `p95Ms`, `p99Ms`, `avgMs`), `topApis` (top 10 by request count), `consumerQuotas` (`utilizationPct`), and chronological `timeSeries[]` buckets (`requestCount`, `errorRatePct`, `p95LatencyMs`), with optional `apiId` & `consumerId` filtering.

## Admin Console UI (`src/components/`)

The Next.js Admin Console (`GatewayConsole.tsx`) provides a single-page operational workspace with persistent **Environment Selector** (`DEV`, `STAGING`, `PROD`), centered **Search Anything (`Cmd+K`)** command palette across core assets and pages, **First-Run Onboarding Checklist**, **Searchable Quick Glossary** (via **Help**), **Active Actor Badge**, one-click **Publish Snapshot** trigger, **Promote Environment Wizard** (`DEV -> STAGING -> PROD` with `${alias.*}` pre-flight check), and 9 modular views:

| View Component | Capabilities |
| --- | --- |
| **`DashboardView.tsx`** | Real-time **System Dashboard** (top sidebar item) with 5-second auto-refresh showing **Service Health** (Rust Data Plane `ONLINE`/`OFFLINE` + `In Sync`/`Out of Sync`, Redis 7 & PostgreSQL 16 ping latency), **Server Resources** (CPU %, RAM Used/Total, Process RSS MB, Active Routes, Upstream Health), **Quick Traffic Summary (24h)** sparklines, and **Recent Publish & Audit Activity**. |
| **`ApisView.tsx`** | Register/delete APIs, inspect and add HTTP routes, toggle per-route API Mocking, launch **Try It Playground** on any route, import or **Re-Sync** OpenAPI 3.0 (JSON/YAML) preserving existing policies, export/import **GitOps Bundles**, and jump to Policy Designer. |
| **`PolicyDesigner.tsx`** | Hybrid 8-Stage Pipeline **inline accordion** designer supporting `GLOBAL`, `API`, and `ROUTE` targets with Lucide stage icons, scope pills (`Global`, `Method Override`, `Resource`, `API`), single-open step expansion (auto-expanding conflicting stages, with unsaved-changes guard), 3+ 1-click Policy Presets (`Public External REST`, `Internal Microservice`, `Partner B2B High-Security`), interactive compiler conflict Quick Fix actions, `?` field tooltips, and tabbed right inspector (`Guide \| Effective JSON \| Diff`) featuring contextual 8-stage plain-language guides, 1-click **Apply Safe Example**, live inline SVG mini-diagrams (Pipeline Position, Scope Precedence Waterfall, Rate Limit & Canary Split), and the 5-scenario **Dry-Run Request Simulator**. |
| **`PlaybooksView.tsx`** | Gallery of 4+ ready-to-use **Recipe Playbooks** (*Public Mobile API*, *Partner B2B Rate-Limited API*, *Frontend Mock Sandbox*, *Zero-Downtime Canary Release*) with inline SVG flow diagrams and 1-click **Terapkan Recipe**. |
| **`TemplatesView.tsx`** | Author reusable multi-stage policy JSON bundles (`policy_templates`) and apply them to any registered API in one click. |
| **`AliasesView.tsx`** | Manage environment-scoped `${alias.NAME}` variables (`DEV` / `STAGING` / `PROD`) with AES-256-GCM secret masking toggle. |
| **`ConsumersView.tsx`** | Register consumer applications (`gw_live_...` API key issuance), trigger zero-downtime API key rotation with configurable grace periods (`apiKeyEntries`) or immediate revocation, create Monetization Packages and Plans (`rateLimitRpm`, `monthlyQuota`), and bind Subscriptions to applications. |
| **`AnalyticsView.tsx`** | Live observability dashboard rendering total throughput, 4xx/5xx error rate cards, `p50`/`p95`/`p99` latency metrics, interactive SVG **Time-Series Charts** (Throughput, Error Rate %, p95 Latency) with per-API and per-Consumer filters, Top APIs volume bars, Consumer Quota utilization bars, and **Live Request Trace Viewer**. |
| **`TryItPlayground.tsx`** | Built-in test runner dispatching live requests to `GATEWAY_PUBLIC_URL` (`/api/v1/playground/execute`) with API Key / Bearer JWT / custom headers & body, inspecting `status`, `latencyMs`, `X-Request-ID`, `X-Cache`, `X-RateLimit-Remaining`, response payload, and linking to live traces. |
| **`UserSettingsView.tsx`** | Sign in/out of Control Plane sessions (`gw_session`), switch simulated `x-actor-id` when `DEV_ACTOR_SWITCHER=true`, create/manage RBAC Teams and privilege assignments, inspect stored `config_snapshots` payloads, run **Snapshot Diff** comparisons (`vN` vs `vM` or `Draft`), perform 1-click **Rollback**, and audit mutation logs (`audit_logs`). |

## Control Plane Test Suite (`src/__tests__/`)

Run all Control Plane lint, Vitest, and Next.js production build checks:

```bash
cd control-plane
pnpm lint
pnpm test
pnpm build
```

| Test File | Verified Behavior |
| --- | --- |
| `api-v1.test.ts` | Zod validation (`400`), CRUD for APIs/Routes/Policies/Templates/Aliases/Apps, AES-256-GCM encryption & secret masking, key rotation, `/internal/config/snapshot`, and OpenAPI 3.0 import. |
| `compiler.test.ts` | 4-level precedence (`GLOBAL > METHOD > RESOURCE > API`), >1 Routing rejection (`422`), Traffic-without-Auth rejection (`422`), `${alias.*}` per-env resolution, and canonical SHA-256 checksum parity. |
| `e2e-sync.test.ts` | Live end-to-end test: Control Plane snapshot publish -> Redis Pub/Sub -> Rust Pingora `ConfigSyncService` hot-reload in `< 1s` -> live HTTP proxy enforcement. |
| `monetization.test.ts` | Packages, Plans, Subscriptions CRUD, compiler `plan_rate_limit_rpm` & `plan_monthly_quota` sync, and live Rust Data Plane `429` enforcement. |
| `rbac.test.ts` | `MANAGE_SECURITY` enforcement (`403` on Stage 1 Threat Protection & Aliases for unprivileged actors), team membership checks, and `audit_logs` recording. |
| `analytics.test.ts` | Event ingestion (`/api/v1/analytics/ingest`), percentile & error-rate calculations, quota utilization math, and `/api/v1/analytics/summary`. |

---

Back: [Data Plane Deep Dive](./data-plane.md) &middot; Next: [REST API Reference](./api-reference.md)
