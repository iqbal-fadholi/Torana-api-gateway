# Custom API Gateway Documentation

Welcome to the complete technical documentation for **Custom API Gateway** — a split-plane gateway pairing a stateless **Rust / Cloudflare Pingora Data Plane** (`data-plane/`) with a **Next.js 15 + PostgreSQL Control Plane** (`control-plane/`) and containerized **Prometheus + Grafana** observability (`infra/`). All milestones (**M1–M12**, 39 features) are implemented and verified.

## Guides & Deep-Dive References

| Document | Scope |
| --- | --- |
| [**Installation & Local Setup**](./installation.md) | Prerequisites, Podman/Docker infrastructure (`postgres:16`, `redis:7`, `mock-upstream`, `prometheus`, `grafana`), `./gateway.sh` lifecycle script, environment variables, smoke test walkthrough, and `./harness/verify.sh` gates. |
| [**System Architecture Overview**](./architecture.md) | Hard architectural invariants, monorepo layout, shared `ConfigSnapshot` contract, 8-stage pipeline summary, Variable Framework, Prometheus/Grafana scraping, and `< 1s` zero-downtime hot reload. |
| [**Data Plane Deep Dive (`data-plane/`)**](./data-plane.md) | Rust Pingora `ProxyHttp` lifecycle, `matchit` per-method radix router, `ArcSwap` state & `ConfigSyncService`, Stage 1–8 module internals (including IP allowlist, parameter validation, adaptive throttling, sticky traffic splitting, true least-connections, active service discovery, OAuth2 introspection), Redis Lua scripts, and Prometheus `/metrics`. |
| [**Control Plane Deep Dive (`control-plane/`)**](./control-plane.md) | 14-table PostgreSQL schema & Drizzle migrations, 4-level Policy Compiler (`GLOBAL > METHOD > RESOURCE > API`), AES-256-GCM alias encryption, per-user auth & RBAC, built-in OAuth2 `client_credentials` IDP & JWKS, OpenAPI 3.0 importer/re-sync, GitOps export/import, Analytics aggregator, and Admin Console UI views. |
| [**Control Plane REST API & Security Reference**](./api-reference.md) | Complete `/api/v1/*`, `/.well-known/jwks.json`, and `/internal/config/snapshot` endpoint catalog, Zod validation contracts, RBAC functional privileges, OAuth2 flow, monetization quota sync, analytics payload, and RFC 7807 error responses. |

## Milestone Wrap-Up (M1–M12)

| Milestone | Scope | Delivered Features |
| --- | --- | --- |
| **M1** | Monorepo & Local Infrastructure | `M1-01` Cargo/Next.js workspace, `M1-02` Podman/Docker Compose (`postgres:16`, `redis:7`, `mock-upstream`), `M1-03` JSON Schema Draft 2020-12 `ConfigSnapshot` contract |
| **M2** | Data Plane Core & Hot Reload | `M2-01` `ConfigSnapshot` structs, `matchit` radix router & `ArcSwap`, `M2-02` Pingora `ProxyHttp` + Stage 5 Routing, `M2-03` `ConfigSyncService` (Redis Pub/Sub + 30s polling + SHA-256) |
| **M3** | Security & Error Normalization | `M3-01` Stage 1 Threat Protection (`XFF`, CIDR denylist, streaming body/JSON depth), `M3-02` Stage 3 Auth (constant-time API Key + RS256/ES256 JWKS), `M3-03` Stage 8 RFC 7807 & zero leakage |
| **M4** | Transforms, Traffic & Observability | `M4-01` Variable Framework + Stage 4 headers & API Mocking, `M4-02` Stage 6 Redis Lua Token Bucket & GET cache, `M4-03` Stage 7 CORS/PII masking & structured JSON access logs |
| **M5** | Control Plane Core & Compiler | `M5-01` PostgreSQL schema & Zod `/api/v1/*` APIs, `M5-02` 4-level Policy Compiler + validator + Redis publish, `M5-03` Next.js Admin UI + OpenAPI 3.0 importer + `< 1s` E2E hot reload |
| **M6** | Monetization, RBAC & Analytics | `M6-01` Packages/Plans/Subscriptions + runtime quota enforcement, `M6-02` Teams/Privileges RBAC & `audit_logs`, `M6-03` Analytics aggregator & Observability Dashboard |
| **M7** | Flexible Routing & Resilience | `M7-01` Stage 2 `require_https` (`403`/`308`) & Stage 1 Redis `global_rps_limit`, `M7-02` Conditional/Canary routing, regex `path_rewrite` & `outbound_auth`, `M7-03` Idempotent retries, lock-free circuit breaker & WebSocket pass-through |
| **M8** | Advanced Auth, Transform & Mocking | `M8-01` HTTP Basic, per-route IP CIDR allowlist & JWT `required_scopes`/`required_claims`, `M8-02` Query transform, auto CORS `OPTIONS` preflight, response `set_headers` & JSON body PII masking, `M8-03` Conditional `mock.rules[]` & custom Stage 8 RFC 7807 templates |
| **M9** | Control Plane UX & Snapshot Lifecycle | `M9-01` Hybrid Policy Designer (Lucide icons, Presets, Quick Fixes, `Guide \| Effective JSON \| Diff`), `M9-02` Snapshot Diff, 1-click Rollback, Draft Discard & Cross-Env Promotion, `M9-03` Built-in "Try It" Playground & Live Request Trace Viewer |
| **M10** | GitOps, Production Auth & Observability | `M10-01` Declarative JSON/YAML GitOps Export/Import & OpenAPI Re-Sync, `M10-02` Production Control Plane Session/User Auth & Zero-Downtime Multi-Key Rotation, `M10-03` Data Plane Prometheus `/metrics` & Time-Series Charts, `M10-04` System Dashboard (`GET /admin/status` CPU/RAM/health) |
| **M11** | Friendly Guided UX & Learning | `M11-01` Guided Mode, 8-stage `Guide` tab & `?` field tooltips, `M11-02` Inline SVG mini-diagrams & 5-scenario Dry-Run Simulator, `M11-03` Onboarding Checklist, 4 Recipe Playbooks & Searchable Quick Glossary |
| **M12** | Reference Completeness & Monitoring Stack | `M12-01` Stage 1 IP Whitelist (`ip_allowlist`) & Stage 4 Parameter/Payload Validation, `M12-02` Stage 6 Adaptive Throttling (`X-Throttle-Delay-Ms`) & Cache Vary/Cache-Control, `M12-03` Weighted Sticky Traffic Splitting (`X-Traffic-Split`), True `LEAST_CONN` LB & Active Service Discovery, `M12-04` OAuth2 RFC 7662 Introspection (`401`/`403`) & Built-in `client_credentials` IDP + `/.well-known/jwks.json`, `M12-05` Containerized Prometheus (`:9091`) & Grafana (`:3001`) with auto-provisioned 11-panel dashboard |

## Engineering Specs & Agent Contracts

- [Specification & Full Knowledge Base (`api-gateway-knowledge-base.md`)](./api-gateway-knowledge-base.md)
- [Phase 2 Enhancement Plan (`phase-2-enhancement-plan.md`)](./phase-2-enhancement-plan.md)
- [Compiled Snapshot JSON Schema (`../shared/schemas/config-snapshot.schema.json`)](../shared/schemas/config-snapshot.schema.json)
- [Sample Snapshot Payload (`../shared/schemas/sample-snapshot.json`)](../shared/schemas/sample-snapshot.json)
- [Harness Feature Registry (`../harness/feature-list.json`)](../harness/feature-list.json)
- [Agent Operating Manual (`../AGENTS.md`)](../AGENTS.md)
