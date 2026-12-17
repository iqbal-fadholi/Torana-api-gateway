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
    │   ├── schema.ts               # Drizzle pgTable definitions for all 14 PostgreSQL tables (incl. users)
    │   └── index.ts                # Pool singleton, ensureDatabaseSchema() auto-DDL & admin seed
    ├── compiler/
    │   ├── types.ts                # TypeScript ConfigSnapshot & RouteSpec contract (synced with Rust & JSON Schema)
    │   └── index.ts                # 4-level precedence compiler, validator, alias resolver, draft discard, checksum, Redis publish
    ├── lib/
    │   ├── api-helpers.ts          # Zod body parser, prefixed UUIDs, audit_logs writer, PG error mapper
    │   ├── crypto.ts               # gw_live_* API key generator, SHA-256 hash, AES-256-GCM alias encryption
    │   ├── gitops.ts               # Declarative JSON/YAML export/import bundle (secret-safe) & OpenAPI Re-Sync
    │   ├── global-search.ts        # Client-side Search Anything index, ranking, highlighting & recent history
    │   ├── oauth-idp.ts            # Built-in RS256 OAuth2 client_credentials JWT signer & JWKS public key generator
    │   ├── onboarding-and-recipes.ts # 4-step Onboarding Checklist evaluator, 4 Recipe Playbooks & Quick Glossary
    │   ├── openapi.ts              # OpenAPI 3.0 parser (JSON/YAML, servers, basePath, paths/methods -> routes + upstream)
    │   ├── pipeline-simulator.ts   # Scope Precedence Waterfall, Rate/Canary visualizer & 5-scenario Dry-Run Simulator
    │   ├── policy-designer-helpers.ts # Policy presets, compiler conflict Quick Fixes & JSON Diff helpers
    │   ├── policy-guides.ts        # 8-stage plain-language guides, tips, pitfalls, Before/After & field tooltips
    │   ├── publish-review.ts       # Grouped draft-vs-published diff & per-item discard helpers
    │   ├── rbac.ts                 # 5 functional privileges, team membership check, Stage 1/Alias security guard
    │   ├── redis.ts                # publishConfigUpdated() on gateway:config:updated
    │   ├── server-auth.ts          # Server-side redirect guard for /, /login, /setup, /change-password
    │   ├── session-auth.ts         # HMAC-SHA256 gw_session cookie & Bearer token verification
    │   ├── system-health.ts        # Aggregator probing /admin/status, Redis/PG latency, OS CPU/RAM & snapshot sync
    │   ├── user-auth.ts            # Per-user PostgreSQL scrypt password hashing & 5x brute-force lockout
    │   ├── analytics.ts            # Redis event & quota aggregation (p50/p95/p99, 4xx/5xx, top APIs, timeSeries)
    │   └── validation.ts           # Zod request schemas for all /api/v1/* endpoints
    ├── app/
    │   ├── page.tsx                # Server shell rendering <GatewayConsole /> (auth-guarded)
    │   ├── login/ & setup/ & change-password/  # Per-user authentication pages
    │   ├── .well-known/jwks.json/route.ts      # Public RS256 JWKS endpoint for built-in OAuth2 IDP
    │   ├── internal/config/snapshot/route.ts   # Data Plane pull endpoint (?version=N, X-Internal-Token)
    │   └── api/                    # /api/health & /api/v1/* REST Route Handlers (incl. /api/v1/oauth/token)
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

Additional governance, identity & monetization tables (**14 tables total**):
- **`users`**: Per-user Control Plane accounts (`username`, `email`, salted `scrypt` `password_hash`, `display_name`, `status`, `must_change_password`, `failed_login_attempts`, `locked_until`).
- **`policy_templates`**: Stores reusable multi-stage policy arrays (`policies_json`) by unique `name`.
- **`packages`**: Groups `api_ids` into monetizable API products (`ACTIVE` / `ARCHIVED`).
- **`plans`**: Defines `rate_limit_rpm`, `monthly_quota`, and `price_monthly_cents` per package.
- **`subscriptions`**: Unique `(application_id, plan_id)` binding with status `ACTIVE | SUSPENDED | CANCELLED`.
- **`teams` & `team_members`**: Maps `actor_id` members to granted functional privileges (`privileges` JSONB array).
- Note: `applications` also stores `api_key_entries` (JSONB array with `expiresAt` for zero-downtime key rotation), and `config_snapshots` stores `source_state_json` to support exact draft-change discarding (`POST /api/v1/snapshots/discard`).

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
- **Stage 1 (`global_threat_protection` & per-route `threat_protection`)**: Merged across enabled `GLOBAL` and per-API/route policies (`stage === 1` or `THREAT_PROTECTION`), starting from defaults (`max_body_bytes: 1048576`, `max_json_depth: 16`, `global_rps_limit: 5000`, `trust_x_forwarded_for: false`, `ip_denylist: []`, plus optional `ip_allowlist[]` whitelist verification).
- **Stage 2 (`transport`)**: Higher precedence overwrites `require_https` and optional `on_plain_http` (`"REJECT_403"` | `"REDIRECT_308"`).
- **Stage 3 (`identify_and_authorize`)**: Highest-precedence matching policy wins (`methods`, `lookup_mode`, `api_key_header`, `jwks_uri`, `jwt_issuer`, `jwt_audience`, `introspection_uri`, `introspection_auth_header`, `introspection_cache_ttl_secs`, `invalid_token_status` `401|403`, `allowed_app_ids`, `basic_users`, `allowed_ips`, `required_scopes`, `required_claims`).
- **Stage 4 (`request_processing`)**: Merges `set_headers`, `set_query` (higher precedence wins per key), unions `strip_headers` and `strip_query`, and compiles `validation` (`required_headers`, `required_query`, `header_params`/`query_params`/`path_params` regex/type/enum/min/max validated at compile time, `body_allowed_content_types`, `body_required_fields`).
- **Stage 5 (`routing`)**: Supports `upstreams[]` (or single `upstream_url`), `strategy`, `algorithm` (`ROUND_ROBIN` | `WEIGHTED_ROUND_ROBIN` | `LEAST_CONN`), `connect_timeout_ms`, `read_timeout_ms` (or `timeout_ms`), `strip_prefix`, `path_rewrite` (regex validated at compile time), `conditions[]`, `traffic_split` (`sticky_by`, `sticky_header`, `splits[]`), `service_discovery` (`DNS_A` | `ACTIVE_HEALTH`), `outbound_auth` (with `${alias.*}` resolution), `retry`, `circuit_breaker`, and `route.protocol` (`REST` | `WEBSOCKET` | `GRAPHQL` | `GRPC`).
- **Stage 6 (`traffic_monitoring`)**: Merges sub-features (`rate_limits`, `throttling`, `cache` including `vary_headers` & `respect_cache_control`, `log_invocation`) with higher precedence overriding per sub-feature.
- **Stage 7 (`response_processing`)**: Always seeds `strip_headers` with `["Server", "X-Powered-By"]` plus any configured headers, merges `cors` (including optional `allow_headers` / `max_age_secs`) and `set_headers`, and carries `mask_response_body` plus unioned `mask_fields`.
- **Stage 8 (`error_handling`)**: Forces `format: "RFC7807"`, resolves `hide_upstream_details` (default `true`), and merges `custom_responses` per status code (`401`, `403`, `429`, `502`, `504`, etc.) following precedence. Route `mockResponseJson` also supports optional conditional `rules[]` (`match` + `status_code`/`headers`/`body`).
- **Alias Resolution (`substituteAliasesInValue`)**: Decrypts aliases via `decryptAliasValue()` for the requested `env` and substitutes `${alias.NAME}` recursively across strings, arrays, and objects.
- **Canonical Checksum (`computeSnapshotChecksum`)**: Sets `"checksum": ""`, recursively sorts all JSON object keys alphabetically (`canonicalizeJson`), omits `undefined` fields, and hashes UTF-8 JSON with SHA-256 (`sha256:<64 hex>`).
- **Publish (`publishSnapshotFromDatabase`)**: Persists the snapshot into `config_snapshots`, publishes `{"version": N}` to Redis channel `gateway:config:updated` via `publishConfigUpdated()`, and writes an `audit_logs` record (`PUBLISH_CONFIG_SNAPSHOT`).

## Core Control Plane Libraries (`src/lib/`)

### Cryptography (`lib/crypto.ts`)
- **API Keys**: `generateApiKey()` produces `gw_live_<48 hex chars>` (24 random bytes). `hashApiKey()` computes `sha256:<64 hex chars>`; plaintext keys are returned only on creation or rotation (`rotateApiKey: true`) and never persisted in PostgreSQL.
- **AES-256-GCM Alias Encryption**: `encryptAliasValue()` derives a 32-byte key via `SHA-256(ALIAS_ENCRYPTION_KEY)` and formats ciphertexts as `enc:v1:<12-byte iv hex>:<16-byte auth tag hex>:<ciphertext hex>`. Secret aliases (`isSecret: true`) are always returned masked as `"********"` by `GET /api/v1/aliases`.

### Per-User Auth, Session Auth, Built-in OAuth2 IDP, RBAC & Audit Trail (`lib/user-auth.ts`, `lib/session-auth.ts`, `lib/oauth-idp.ts`, `lib/rbac.ts`, `lib/api-helpers.ts`)
- **Per-User PostgreSQL Auth (`lib/user-auth.ts`)**: First-run `/setup` creates the initial Platform Admin in `users` using salted `scrypt` hashes. `POST /api/v1/auth/login` verifies username/email + password (enforcing 5-attempt 15-minute `HTTP 423` lockout and mandatory `/change-password` when flagged) and issues signed HMAC-SHA256 `gw_session` cookies / Bearer tokens (`gw_sess_v1`). Legacy env-based fallback (`CONTROL_PLANE_ADMIN_PASSWORD`) remains supported for non-DB API actors.
- **Built-in OAuth2 `client_credentials` IDP & JWKS (`lib/oauth-idp.ts`)**: `POST /api/v1/oauth/token` authenticates registered Consumer Applications (`client_id` + API key secret via constant-time comparison) and mints RS256 Bearer JWTs verified against `GET /.well-known/jwks.json` using Node's native `node:crypto` RSA-2048 keypair (optional persistent PEM via `GATEWAY_OAUTH_PRIVATE_KEY_PEM`).
- **Dev Actor Fallback**: When `DEV_ACTOR_SWITCHER=true`, `getActorFromRequest()` falls back to `x-actor-id` (defaults to `"admin"`) and optional `x-team-id`.
- **Privileges**: `MANAGE_APIS`, `MANAGE_POLICIES`, `MANAGE_SECURITY`, `MANAGE_PLANS`, `VIEW_ANALYTICS`.
- **Security-Sensitive Mutations**: `isSecuritySensitivePolicy()` flags any policy with `stage === 1` or `policyType` containing `THREAT` or `IP_DENY`. Mutating those policies, `/api/v1/aliases/*`, `/api/v1/users/*`, or `/api/v1/teams/*` strictly requires `MANAGE_SECURITY`; unauthorized callers receive `HTTP 403`.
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
| **`ApisView.tsx`** | Register/delete APIs, manage per-API **Policy Flow** directly inside API details, inspect and add HTTP routes, toggle per-route API Mocking, launch **Try It Playground** on any route, import or **Re-Sync** OpenAPI 3.0 (JSON/YAML) preserving existing policies, and export/import **GitOps Bundles**. |
| **`PolicyDesigner.tsx`** | Hybrid 8-Stage Pipeline **inline accordion** designer for API defaults and per-route overrides with Lucide stage icons, scope pills (`API Default`, `Route Override`), structured forms covering all M1–M12 fields (IP allowlist, parameter validation, OAuth2 introspection, sticky traffic splitting, service discovery, adaptive throttling, cache vary), 1-click Policy Presets, compiler conflict Quick Fix actions, `?` field tooltips, and tabbed right inspector (`Guide \| Effective JSON \| Diff`). |
| **`PublishReviewModal.tsx`** | Pre-publish grouped diff review dialog with PROD safeguard plus full and per-item **Discard Draft** (`POST /api/v1/snapshots/discard`). |
| **`PlaybooksView.tsx`** | Gallery of 4+ ready-to-use **Recipe Playbooks** (*Public Mobile API*, *Partner B2B Rate-Limited API*, *Frontend Mock Sandbox*, *Zero-Downtime Canary Release*) with inline SVG flow diagrams and 1-click **Terapkan Recipe**. |
| **`TemplatesView.tsx`** | Author reusable multi-stage policy JSON bundles (`policy_templates`) and apply them to any registered API in one click. |
| **`AliasesView.tsx`** | Table-first environment-scoped `${alias.NAME}` manager (`DEV` / `STAGING` / `PROD`) with modal dialogs and AES-256-GCM secret masking toggle. |
| **`ConsumersView.tsx`** | Table-first Consumer Applications & Monetization manager with modal dialogs for `gw_live_...` API key issuance, zero-downtime key rotation with grace periods (`apiKeyEntries`), Packages, Plans (`rateLimitRpm`, `monthlyQuota`), and Subscriptions. |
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

| Test File (**22 files, 71 tests**) | Verified Behavior |
| --- | --- |
| `api-v1.test.ts` | Zod validation (`400`), CRUD for APIs/Routes/Policies/Templates/Aliases/Apps, AES-256-GCM encryption & secret masking, key rotation, `/internal/config/snapshot`, and OpenAPI 3.0 import. |
| `compiler.test.ts` | 4-level precedence (`GLOBAL > METHOD > RESOURCE > API`), conflict rejection (`422`), `${alias.*}` resolution, canonical SHA-256 parity, and M7–M12 fields (`ip_allowlist`, `validation`, `throttling`, `cache.vary_headers`, `traffic_split`, `service_discovery`). |
| `oauth-idp.test.ts` | Built-in `POST /api/v1/oauth/token` (`client_credentials`), `GET /.well-known/jwks.json`, cryptographic RS256 signature verification, and Stage 3 introspection compiler fields. |
| `user-auth.test.ts` & `auth-rotation.test.ts` | Per-user PostgreSQL `scrypt` auth, first-run `/setup`, 5x brute-force lockout (`423`), mandatory password change, signed `gw_session` enforcement (`DEV_ACTOR_SWITCHER=false`), and multi-key grace-period rotation. |
| `e2e-sync.test.ts` | Live end-to-end test: Control Plane snapshot publish -> Redis Pub/Sub -> Rust Pingora `ConfigSyncService` hot-reload in `< 1s` -> live HTTP proxy enforcement. |
| `monetization.test.ts` & `rbac.test.ts` | Packages/Plans/Subscriptions CRUD, live Rust Data Plane `429` enforcement, `MANAGE_SECURITY` `403` guard, team membership checks, and `audit_logs` recording. |
| `snapshot-lifecycle.test.ts`, `publish-review.test.ts`, `discard-draft.test.ts` | Snapshot diff, 1-click rollback, cross-env promotion `${alias.*}` pre-flight check, grouped publish review, and full/per-item draft discard. |
| `gitops.test.ts`, `playground.test.ts`, `dashboard.test.ts` | Secret-safe GitOps JSON/YAML export/import, OpenAPI Re-Sync, Try It Playground execution, and System Dashboard (`ONLINE`/`OFFLINE` & snapshot sync) aggregation. |
| `analytics.test.ts` & `analytics-timeseries.test.ts` | Event ingestion (`/api/v1/analytics/ingest`), percentile & error-rate calculations, time-series buckets, and API/Consumer filtering. |
| `policy-designer.test.ts`, `guides.test.ts`, `simulator.test.ts`, `onboarding-recipes-glossary.test.ts`, `global-search.test.ts`, `table-first-views.test.ts` | Policy Designer UI, 8-stage guides & tooltips, 5-scenario dry-run simulator, onboarding checklist, recipe playbooks, quick glossary, `Cmd+K` global search, and table-first views. |

---

Back: [Data Plane Deep Dive](./data-plane.md) &middot; Next: [REST API Reference](./api-reference.md)
