# Control Plane REST API & Security Reference

Every `/api/v1/*` endpoint in the Next.js Control Plane validates request bodies with **Zod**, enforces **RBAC functional privileges** backed by PostgreSQL (`teams` and `team_members`), and writes an immutable entry to `audit_logs` on every mutation.

## Authentication & RBAC Headers

Send caller identity using HTTP headers:

- `x-actor-id`: Caller identifier (defaults to the seeded `"admin"` platform administrator when omitted locally).
- `x-team-id`: Optional explicit team scope (when supplied together with a non-`admin` `x-actor-id`, membership in `team_members` is verified).

### Functional Privileges

| Privilege | Granted Access |
| --- | --- |
| `MANAGE_APIS` | Create, update, delete APIs & Routes; import OpenAPI 3.0 specs; manage consumer applications; push analytics events |
| `MANAGE_POLICIES` | Create, update, delete non-security policies & policy templates; preview & publish snapshots |
| `MANAGE_SECURITY` | Mutate sensitive **Stage 1 Threat Protection** policies (`stage = 1` or `THREAT*` / `IP_DENY*`), **Aliases**, and **RBAC Teams** (missing actors receive **HTTP 403**) |
| `MANAGE_PLANS` | Manage Monetization **Packages**, **Plans**, and **Subscriptions** |
| `VIEW_ANALYTICS` | Query `/api/v1/analytics/summary` and telemetry aggregates |

> [!IMPORTANT]
> Attempting to create, modify, toggle, or delete a Stage 1 Threat Protection policy or any Environment Alias without `MANAGE_SECURITY` is rejected with `HTTP 403 Forbidden`.

## Endpoint Catalog

| Resource / Endpoint | Methods | Purpose | Required Privilege (Mutate) |
| --- | --- | --- | --- |
| `/api/v1/apis`, `/api/v1/apis/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | Manage API definitions (`slug`, `basePath`, `version`, `status`) | `MANAGE_APIS` |
| `/api/v1/routes`, `/api/v1/routes/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | Manage per-method path patterns and API Mock responses | `MANAGE_APIS` |
| `/api/v1/openapi/import` | `POST` | Import OpenAPI 3.0 spec into API + Routes + Stage 5 Routing policy | `MANAGE_APIS` |
| `/api/v1/policies`, `/api/v1/policies/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | Manage scoped policies (`GLOBAL`, `API`, `RESOURCE`, `METHOD`) across Stages 1–8 | `MANAGE_POLICIES` or `MANAGE_SECURITY` |
| `/api/v1/policy-templates`, `/api/v1/policy-templates/[id]` | `GET`, `POST`, `DELETE` | Manage reusable multi-stage policy bundles | `MANAGE_POLICIES` / `MANAGE_SECURITY` |
| `/api/v1/aliases`, `/api/v1/aliases/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | Encrypted (`AES-256-GCM`) per-environment aliases (`DEV`, `STAGING`, `PROD`) | `MANAGE_SECURITY` |
| `/api/v1/applications`, `/api/v1/applications/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | Consumer applications with SHA-256 hashed API Keys (`gw_live_...`) & key rotation | `MANAGE_APIS` / `MANAGE_SECURITY` |
| `/api/v1/packages`, `/api/v1/packages/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | API monetization packages grouping API IDs | `MANAGE_PLANS` |
| `/api/v1/plans`, `/api/v1/plans/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | Tiered plans (`rateLimitRpm`, `monthlyQuota`, `priceMonthlyCents`) | `MANAGE_PLANS` |
| `/api/v1/subscriptions`, `/api/v1/subscriptions/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | Bind consumer applications to active monetization plans | `MANAGE_PLANS` / `MANAGE_APIS` |
| `/api/v1/teams`, `/api/v1/teams/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | RBAC teams, privilege assignments, and actor memberships | `MANAGE_SECURITY` |
| `/api/v1/compiler/preview` | `POST` | Dry-run compile 4-level precedence policy snapshot without saving | `MANAGE_POLICIES` / `MANAGE_APIS` / `MANAGE_SECURITY` |
| `/api/v1/snapshots` | `GET` | List published snapshot versions and checksums | Any valid team privilege |
| `/api/v1/snapshots/publish` | `POST` | Compile, persist to `config_snapshots`, record audit log, publish to Redis Pub/Sub | `MANAGE_POLICIES` / `MANAGE_APIS` / `MANAGE_SECURITY` / `MANAGE_PLANS` |
| `/api/v1/analytics/summary` | `GET` | Aggregate top APIs, 4xx/5xx error rates, p50/p95/p99 latency, and quota usage | `VIEW_ANALYTICS` |
| `/api/v1/analytics/ingest` | `POST` | Batch ingest telemetry events into Redis list `gw:analytics:events` | `VIEW_ANALYTICS` / `MANAGE_APIS` |
| `/api/v1/audit-logs` | `GET` | Query recent asset mutations with actor, team, action, and resource ID | Any valid team privilege |
| `/internal/config/snapshot` | `GET` | Data Plane snapshot pull endpoint (`?version=N`), guarded by `INTERNAL_CONFIG_TOKEN` if configured | `X-Internal-Token` (optional) |
| `/api/health` | `GET` | Health probe for Control Plane availability | Public |

## Monetization Quota Synchronization

When publishing a snapshot via `POST /api/v1/snapshots/publish`:

1. Control Plane resolves every `ACTIVE` subscription joined against `ACTIVE` plans.
2. Each application entry in `snapshot.applications[app_id]` receives `plan_rate_limit_rpm` and `plan_monthly_quota`.
3. Pingora enforces both counters atomically inside Redis (`gw:rl:plan:<app_id>` and `gw:quota:<app_id>:current`) using Lua scripts and returns `HTTP 429` + `Retry-After` when exceeded.

## Observability & Telemetry Pipeline

- **Data Plane Emission**: On request completion (`logging`), Pingora emits a structured JSON access log (`gateway_access_log`, masking `Authorization`, `X-API-Key`, `Cookie`, and PII fields) and non-blockingly pushes a compact telemetry record onto Redis `{key_prefix}:analytics:events` (capped at the latest 5,000 events).
- **Analytics Summary (`GET /api/v1/analytics/summary`)**: Joins Redis event stream + monthly quota counters with PostgreSQL metadata to compute:
  - `totalRequests`, `count4xx`, `count5xx`, `errorRate4xxPct`, `errorRate5xxPct`
  - `latencyPercentiles`: `{ p50Ms, p95Ms, p99Ms, avgMs }`
  - `topApis`: Sorted descending by request volume with per-API error rate & average latency
  - `consumerQuotas`: `usedMonthlyQuota`, `planMonthlyQuota`, `utilizationPct`

## RFC 7807 Error Contract

All Data Plane error responses (`401`, `403`, `404`, `413`, `429`, `502`, `504`) return `Content-Type: application/problem+json` along with an `X-Request-ID` header and zero upstream details:

```json
{
  "type": "https://custom-api-gateway.internal/errors/rate-limit-exceeded",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Rate limit or monthly quota exceeded for this consumer",
  "instance": "/billing/invoices"
}
```

---

Back: [Architecture & 8-Stage Pipeline](./architecture.md) &middot; [Documentation Hub](./README.md)
