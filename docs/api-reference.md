# Control Plane REST API & Security Reference

Every `/api/v1/*` endpoint in the Next.js Control Plane validates request bodies with **Zod** (`control-plane/src/lib/validation.ts`), enforces **RBAC functional privileges** backed by PostgreSQL (`teams` and `team_members`), and writes an immutable entry to `audit_logs` on every mutation.

## Authentication & RBAC Headers / Sessions

Control Plane browser sessions authenticate via **per-user PostgreSQL accounts (`users` table with salted `scrypt` password hashes)** and **signed HMAC-SHA256 `HttpOnly` sessions** (`gw_session`), with optional **dev-mode RBAC headers** for local API testing:

- **First-Run Setup (`/setup` & `POST /api/v1/auth/setup`)**: When the `users` table is empty, opening `/` or `/login` redirects to `/setup` to create the initial Platform Admin account. Once at least one user exists, `/setup` locks permanently (`HTTP 403`).
- **Sign In (`/login` & `POST /api/v1/auth/login`)**: Accepts `{ identifier, password, rememberMe?, teamId?, ttlSecs? }` (matches `username` or `email` case-insensitively; also accepts legacy `actorId`). Issues an `HttpOnly` `gw_session` cookie (24h default, 7 days when `rememberMe: true`) and Bearer token (`gw_sess_v1.<payload>.<sig>`). Enforces brute-force lockout after **5 consecutive failed attempts** (15-minute lock, `HTTP 423`, recorded in `audit_logs`).
- **Mandatory Password Change (`/change-password` & `POST /api/v1/auth/change-password`)**: Users created or reset by an admin with `mustChangePassword: true` are redirected to `/change-password` before accessing `/`.
- **Browser UI vs. API Protection**: Server-side guards protect `/` (redirecting unauthenticated browsers to `/setup` or `/login`), while `/api/v1/*` enforces `Authorization: Bearer <token>` or `gw_session` cookie whenever `DEV_ACTOR_SWITCHER=false` (returning **HTTP 401** if missing, invalid, or if the user account is `DISABLED`).
- `x-actor-id`: Caller identifier allowed on `/api/v1/*` only when `DEV_ACTOR_SWITCHER=true` (default in non-production environments; defaults to `"admin"` when omitted locally).
- `x-team-id`: Optional explicit team scope. When supplied alongside a non-`admin` actor, membership in `team_members` is verified before granting the team's privileges.

### Functional Privileges

| Privilege | Granted Access |
| --- | --- |
| `MANAGE_APIS` | Create, update, delete APIs & Routes; import OpenAPI 3.0 specs; manage consumer applications; push analytics events |
| `MANAGE_POLICIES` | Create, update, delete non-security policies & policy templates; preview & publish snapshots |
| `MANAGE_SECURITY` | Mutate sensitive **Stage 1 Threat Protection** policies (`stage = 1` or `policyType` containing `THREAT` / `IP_DENY`), **Aliases**, and **RBAC Teams** (missing privilege returns **HTTP 403**) |
| `MANAGE_PLANS` | Manage Monetization **Packages**, **Plans**, and **Subscriptions** |
| `VIEW_ANALYTICS` | Query `/api/v1/analytics/summary` and telemetry aggregates |

> [!IMPORTANT]
> Attempting to create, modify, toggle, or delete a Stage 1 Threat Protection policy or any Environment Alias without `MANAGE_SECURITY` is rejected with `HTTP 403 Forbidden`.

## Endpoint Catalog

| Resource / Endpoint | Methods | Query / Body Highlights | Required Privilege (Mutate) |
| --- | --- | --- | --- |
| `/api/v1/auth/status`, `/setup`, `/login`, `/logout`, `/session`, `/change-password` | `GET`, `POST` | First-run admin setup, per-user username/email login (`scrypt`, 5x lockout, Remember Me), signed `gw_session` cookie/Bearer auth, self-service password change | Public (`status`/`setup`/`login`/`logout`/`session`); Active session (`change-password`) |
| `/api/v1/users`, `/api/v1/users/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | Per-user account CRUD (`username`, `email`, `displayName`, `teamIds[]`, `status`, `mustChangePassword`, `resetPassword`, `unlock`) | `MANAGE_SECURITY` |
| `/api/v1/apis`, `/api/v1/apis/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | `name`, `slug` (`^[a-z0-9-]+$`), `version`, `protocol` (`REST\|WEBSOCKET\|GRAPHQL\|GRPC`), `basePath` (`/...`), `status` (`DRAFT\|ACTIVE\|DEPRECATED`), `tags` | `MANAGE_APIS` |
| `/api/v1/routes`, `/api/v1/routes/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | `GET ?apiId=...`; `apiId`, `method`, `pathPattern` (`/...`), `mockEnabled`, `mockResponseJson` (`status_code`, `headers`, `body`, `rules[]`) | `MANAGE_APIS` |
| `/api/v1/openapi/import` | `POST` | `spec` (JSON/YAML string or object, OpenAPI `3.x`), optional `slug`, `basePath`, `status`, `upstreamUrl`, `createRoutingPolicy` (default `true`) | `MANAGE_APIS` |
| `/api/v1/openapi/resync` | `POST` | `{ apiId, spec, basePath?, upstreamUrl?, pruneRemovedRoutes? }`; updates API & adds new routes while keeping existing `route.id` and attached policies intact | `MANAGE_APIS` |
| `/api/v1/export` | `GET` | `GET ?format=json\|yaml`; exports declarative GitOps bundle (`gateway.gitops/v1`) masking `isSecret: true` alias values as `null` | Any valid team privilege |
| `/api/v1/import` | `POST` | JSON or YAML declarative GitOps bundle (`{ bundle }` or raw YAML body); upserts APIs, routes, policies, templates, and non-null aliases without overwriting secret skeletons | `MANAGE_APIS` / `MANAGE_POLICIES` / `MANAGE_SECURITY` |
| `/api/v1/policies`, `/api/v1/policies/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | `scopeType` (`GLOBAL\|API\|RESOURCE\|METHOD`), `scopeId`, `stage` (`1..8`), `policyType`, `configJson`, `enabled`, `priority` | `MANAGE_POLICIES` (or `MANAGE_SECURITY` for Stage 1 / Threat) |
| `/api/v1/policy-templates`, `/api/v1/policy-templates/[id]` | `GET`, `POST`, `DELETE` | `name`, `description`, `policiesJson[]` (`stage`, `policy_type`, `config_json`, `enabled`) | `MANAGE_POLICIES` / `MANAGE_SECURITY` |
| `/api/v1/aliases`, `/api/v1/aliases/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | `GET ?env=DEV\|STAGING\|PROD`; `env`, `name` (`^[A-Z0-9_]+$`), `value` (AES-256-GCM encrypted), `isSecret` (masked as `"********"` on `GET`) | `MANAGE_SECURITY` |
| `/api/v1/applications`, `/api/v1/applications/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | `name`, optional `apiKey` (auto-generates `gw_live_...`), `allowedIps`, `status` (`ACTIVE\|SUSPENDED`), `PATCH { rotateApiKey: true, gracePeriodHours?: number, revokeKeyId?: string }` | `MANAGE_APIS` / `MANAGE_SECURITY` |
| `/api/v1/packages`, `/api/v1/packages/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | `name`, `description`, `apiIds[]`, `status` (`ACTIVE\|ARCHIVED`) | `MANAGE_PLANS` |
| `/api/v1/plans`, `/api/v1/plans/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | `packageId`, `name`, `rateLimitRpm >= 1`, `monthlyQuota >= 1`, `priceMonthlyCents >= 0`, `status` | `MANAGE_PLANS` |
| `/api/v1/subscriptions`, `/api/v1/subscriptions/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | `applicationId`, `planId`, `status` (`ACTIVE\|SUSPENDED\|CANCELLED`) | `MANAGE_PLANS` / `MANAGE_APIS` |
| `/api/v1/teams`, `/api/v1/teams/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | `name`, `privileges[]`, `members[]` (actor IDs) | `MANAGE_SECURITY` |
| `/api/v1/compiler/preview` | `POST` | `{ env: "DEV" \| "STAGING" \| "PROD" }`; returns `{ valid: true, snapshot }` or `422 { valid: false, errors[] }` | `MANAGE_POLICIES` / `MANAGE_APIS` / `MANAGE_SECURITY` |
| `/api/v1/snapshots` | `GET` | Lists latest 25 published `config_snapshots` ordered descending by `version` | Any valid team privilege |
| `/api/v1/snapshots/diff` | `GET` | `GET ?from=N&to=M\|draft&env=DEV\|STAGING\|PROD`; computes line-level JSON diff summary & lines between snapshot versions or active vs draft | Any valid team privilege |
| `/api/v1/snapshots/publish` | `POST` | `{ env, publishedBy, releaseNote? }`; compiles, stores `config_snapshots` (with `source_state_json`), writes `audit_logs`, publishes Redis `{ version }`; returns `201 { snapshot, subscribersNotified }` or `422` | `MANAGE_POLICIES` / `MANAGE_APIS` / `MANAGE_SECURITY` / `MANAGE_PLANS` |
| `/api/v1/snapshots/discard` | `POST` | `{ env?, target? }`; reverts unpublished draft changes (either all draft tables or a single item via `target: { kind: "GLOBAL_SECURITY" \| "ROUTE" \| "APPLICATION", ... }`) back to the latest published snapshot without altering published snapshots, logging `DISCARD_DRAFT_CHANGES` / `DISCARD_DRAFT_ITEM` (enforces `MANAGE_SECURITY` for Threat Protection or Aliases) | `MANAGE_POLICIES` / `MANAGE_APIS` / `MANAGE_SECURITY` / `MANAGE_PLANS` |
| `/api/v1/snapshots/[version]/rollback` | `POST` | Restores historical snapshot `:version` under a new monotonic version, recomputes checksum, notifies Data Plane via Redis Pub/Sub, and records `ROLLBACK_CONFIG_SNAPSHOT` in `audit_logs` | `MANAGE_POLICIES` / `MANAGE_APIS` / `MANAGE_SECURITY` / `MANAGE_PLANS` |
| `/api/v1/snapshots/promote` | `POST` | `{ sourceEnv, targetEnv, action: "preflight"\|"promote" }`; validates required `${alias.*}` keys in `targetEnv` before publishing and logs `PROMOTE_ENVIRONMENT` | `MANAGE_POLICIES` / `MANAGE_APIS` / `MANAGE_SECURITY` / `MANAGE_PLANS` |
| `/api/v1/playground/execute` | `POST` | `{ method, path, targetUrl?, apiKey?, bearerToken?, headers?, body? }`; proxies test requests to `GATEWAY_PUBLIC_URL` (`127.0.0.1:8080`) returning `status`, `latencyMs`, `gatewayMeta` (`requestId`, `cacheStatus`, `rateLimitRemaining`), and body | Any valid team privilege |
| `/api/v1/analytics/summary` | `GET` | `GET ?prefix=gw&apiId=...&consumerId=...`; returns `totalRequests`, `count4xx`, `count5xx`, `errorRate4xxPct`, `errorRate5xxPct`, `latencyPercentiles`, `topApis`, `consumerQuotas`, `timeSeries[]` | `VIEW_ANALYTICS` |
| `/api/v1/analytics/ingest` | `POST` | `{ prefix?, events[] }` batch push to Redis `{prefix}:analytics:events` (`LPUSH` + `LTRIM 0 4999`) | `VIEW_ANALYTICS` / `MANAGE_APIS` |
| `/api/v1/system/dashboard` | `GET` | Aggregates Rust Data Plane `GET /admin/status` (`ONLINE`/`OFFLINE`), snapshot `IN_SYNC`/`OUT_OF_SYNC`, Redis & PostgreSQL ping latencies, server CPU/RAM, active routes, upstream health, 24h traffic summary & recent audit logs | Any valid team privilege |
| `/api/v1/system/health` | `GET` | Alias returning the system health & resource probe snapshot | Any valid team privilege |
| `/api/v1/audit-logs` | `GET` | Returns latest 100 `audit_logs` entries ordered descending by `createdAt` | Any valid team privilege |
| `/api/v1/oauth/token` | `POST` | Built-in OAuth2 `client_credentials` token endpoint (form-urlencoded, JSON, or HTTP Basic using consumer `client_id` & API key secret) issuing RS256 Bearer JWTs | Public (Consumer credentials) |
| `/.well-known/jwks.json` | `GET` | Public RS256 JWKS keyset for verifying built-in OAuth2 access tokens in Data Plane Stage 3 | Public |
| `/internal/config/snapshot` | `GET` | Data Plane pull endpoint (`?version=N`), guarded by `INTERNAL_CONFIG_TOKEN` (`X-Internal-Token`) when configured; returns `404` if none published | `X-Internal-Token` *(optional)* |
| `/api/health` | `GET` | Health probe for Control Plane availability | Public |

> Note: `GET` endpoints across `/api/v1/*` require at least one valid team privilege (`ALL_FUNCTIONAL_PRIVILEGES`). Common PostgreSQL errors map to `409 Conflict` (unique constraint `23505`) and `400 Bad Request` (missing foreign key `23503`).

## API Key Issuance, Rotation & Built-in OAuth2 `client_credentials` Flow

- On `POST /api/v1/applications`, the Control Plane returns the created record plus the plaintext `apiKey` (`gw_live_<48 hex>`) **once** in the HTTP `201` response while storing only `sha256:<64 hex>` in `applications.api_key_hash`.
- On `PATCH /api/v1/applications/[id]` with `{ "rotateApiKey": true, "gracePeriodHours": 24 }`, a new `gw_live_...` key is generated, hashed, persisted alongside active `api_key_entries` with optional `expiresAt` for zero-downtime migration, and returned in `data.apiKey`.
- **Built-in OAuth2 `client_credentials` IDP (`POST /api/v1/oauth/token` & `GET /.well-known/jwks.json`)**:
  1. Consumer Application exchanges `grant_type=client_credentials`, `client_id` (matching `application.id` or `oauthClientId`), and `client_secret` (its active API key, via form-urlencoded, JSON, or HTTP Basic) at `POST /api/v1/oauth/token`.
  2. Control Plane verifies the secret in constant time (`crypto.timingSafeEqual`) and mints an RS256 Bearer JWT (`access_token`, `expires_in`, `scope`, `issuer`, `jwks_uri`).
  3. Consumer invokes the Rust Data Plane with `Authorization: Bearer <access_token>`.
  4. Data Plane Stage 3 fetches and caches public keys from `GET /.well-known/jwks.json` (lock-free `ArcSwap`), validates signature/claims/`required_scopes`, and returns `401` (or `403` when `invalid_token_status: 403`) if invalid.

## Runtime Gateway Headers Emitted by Data Plane

| Header | Stage | Description |
| --- | --- | --- |
| `X-Request-ID` | All / Stage 8 | UUID v4 correlation ID propagated upstream and returned on every response (including errors, mocks, prefights, and cache hits) |
| `X-RateLimit-Remaining` | Stage 6 | Remaining tokens in the tightest matching Redis Token Bucket (`0` on `429`) |
| `Retry-After` | Stage 1 / Stage 6 | Seconds until token bucket refill on `HTTP 429` |
| `X-Throttle-Delay-Ms` | Stage 6 | Non-blocking progressive delay (ms) applied by Adaptive Throttling when caller exceeds `soft_limit` |
| `X-Cache` | Stage 6 | `HIT` (served from Redis GET cache) or `MISS` (proxied to upstream) |
| `X-Traffic-Split` | Stage 5 | Chosen variant label (e.g. `v1`, `v2`, `canary`) when `routing.traffic_split` is active |

## Monetization Quota Synchronization

When publishing a snapshot via `POST /api/v1/snapshots/publish`:

1. Control Plane resolves every `ACTIVE` subscription joined against `ACTIVE` plans (taking `Math.max()` if an app holds multiple active subscriptions).
2. Each application entry in `snapshot.applications[app_id]` receives `plan_rate_limit_rpm` and `plan_monthly_quota`.
3. Pingora enforces both counters atomically inside Redis (`{prefix}:rl:plan:<app_id>` and `{prefix}:quota:<app_id>:current`) using Lua scripts and returns `HTTP 429` + `Retry-After` + `X-RateLimit-Remaining: 0` when exceeded.

## Observability & Telemetry Pipeline

- **Data Plane Emission**: On request completion (`logging`), Pingora emits a structured JSON access log (`gateway_access_log`, masking `Authorization`, `X-API-Key`, `Cookie`, `Set-Cookie`, and configured `mask_fields`) and non-blockingly pushes a compact telemetry record onto Redis `{prefix}:analytics:events` (capped at the latest 5,000 events, `50ms` timeout).
- **Analytics Summary (`GET /api/v1/analytics/summary`)**: Joins Redis event stream + monthly quota counters with PostgreSQL metadata (supporting optional `?apiId=...&consumerId=...&bucketSeconds=...` filtering) to compute:
  - `totalRequests`, `count4xx`, `count5xx`, `errorRate4xxPct`, `errorRate5xxPct`
  - `latencyPercentiles`: `{ p50Ms, p95Ms, p99Ms, avgMs }`
  - `timeSeries`: Chronological per-minute/bucket throughput (`requestCount`), `errorRatePct`, and `p95LatencyMs`
  - `topApis`: Top 10 APIs sorted descending by request volume with per-API error rate & average latency
  - `consumerQuotas`: `usedMonthlyQuota`, `planMonthlyQuota`, `planRateLimitRpm`, `utilizationPct`
- **Data Plane Prometheus Metrics (`GATEWAY_ADMIN_ADDR/metrics`)**: Lock-free counters & histograms exposing `gateway_requests_total`, `gateway_request_duration_seconds`, `gateway_upstream_errors_total`, `gateway_cache_hits_total`, and `gateway_config_version`.

## RFC 7807 Error Contract (Data Plane)

All Data Plane error responses (`400`, `401`, `403`, `404`, `413`, `429`, `502`, `504`) return `Content-Type: application/problem+json`, `Cache-Control: no-store`, an `X-Request-ID` header, and zero upstream details (when route-level Stage 8 `error_handling.custom_responses` is configured for a status code or `"default"`, its `type`, `title`, and `detail` override the default values below):

```json
{
  "type": "https://custom-api-gateway.internal/errors/rate-limit-exceeded",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Request rate limit or plan quota has been exceeded",
  "instance": "/billing/invoices"
}
```

| Status | `type` URI Suffix | Trigger |
| --- | --- | --- |
| `400` | `bad-request`, `invalid-content-length`, `json-depth-exceeded`, `parameter-validation-failed` | Malformed `Content-Length`, JSON nesting > `max_json_depth`, or Stage 4 parameter/payload validation failure |
| `401` | `unauthorized`, `invalid-credentials` | Missing, invalid, or expired API Key / JWT |
| `403` | `forbidden`, `ip-denied`, `ip-not-allowed`, `https-required`, `forbidden-application`, `insufficient-scope` | IP in `ip_denylist` or outside `allowed_ips`, plain HTTP when `require_https=true` (`REJECT_403`), app not in `allowed_app_ids`, or JWT lacks `required_scopes`/`required_claims` |
| `404` | `not-found` | No matching method + path in `matchit` radix router |
| `413` | `payload-too-large` | Request body or `Content-Length` > `max_body_bytes` |
| `429` | `rate-limit-exceeded` | Global RPS limit, route token bucket, plan RPM, or monthly quota exceeded |
| `502` | `bad-gateway`, `jwks-unavailable` | Upstream connection error, masked upstream `5xx`, or JWKS fetch failure |
| `504` | `gateway-timeout` | Upstream connect, read, or write timeout |

---

Back: [Control Plane Deep Dive](./control-plane.md) &middot; [Documentation Hub](./README.md)
