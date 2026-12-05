# Custom API Gateway Documentation

Welcome to the complete technical documentation for **Custom API Gateway** — a split-plane gateway pairing a stateless **Rust / Cloudflare Pingora Data Plane** (`data-plane/`) with a **Next.js 15 + PostgreSQL Control Plane** (`control-plane/`). All milestones (**M1–M6**, 18 features) are implemented and verified.

## Guides & Deep-Dive References

| Document | Scope |
| --- | --- |
| [**Installation & Local Setup**](./installation.md) | Prerequisites, Podman/Docker infrastructure (`postgres:16`, `redis:7`, `mock-upstream`), building Control Plane & Data Plane, environment variables, smoke test walkthrough, and `./harness/verify.sh` gates. |
| [**System Architecture Overview**](./architecture.md) | Hard architectural invariants, monorepo layout, shared `ConfigSnapshot` contract, 8-stage pipeline summary, Variable Framework, and `< 1s` zero-downtime hot reload. |
| [**Data Plane Deep Dive (`data-plane/`)**](./data-plane.md) | Rust Pingora `ProxyHttp` lifecycle, `matchit` per-method radix router, `ArcSwap` state & `ConfigSyncService`, Stage 1–8 module internals, Redis Lua Token Bucket & monthly quota, GET cache, JWKS cache, and structured telemetry. |
| [**Control Plane Deep Dive (`control-plane/`)**](./control-plane.md) | 13-table PostgreSQL schema & Drizzle migrations, 4-level Policy Compiler (`GLOBAL > METHOD > RESOURCE > API`), AES-256-GCM alias encryption, RBAC, OpenAPI 3.0 importer, Analytics aggregator, and Admin Console UI views. |
| [**Control Plane REST API & Security Reference**](./api-reference.md) | Complete `/api/v1/*` and `/internal/config/snapshot` endpoint catalog, Zod validation contracts, RBAC functional privileges, monetization quota sync, analytics payload, and RFC 7807 error responses. |

## Milestone Wrap-Up (M1–M6)

| Milestone | Scope | Delivered Features |
| --- | --- | --- |
| **M1** | Monorepo & Local Infrastructure | `M1-01` Cargo/Next.js workspace, `M1-02` Podman/Docker Compose (`postgres:16`, `redis:7`, `mock-upstream`), `M1-03` JSON Schema Draft 2020-12 `ConfigSnapshot` contract |
| **M2** | Data Plane Core & Hot Reload | `M2-01` `ConfigSnapshot` structs, `matchit` radix router & `ArcSwap`, `M2-02` Pingora `ProxyHttp` + Stage 5 Routing, `M2-03` `ConfigSyncService` (Redis Pub/Sub + 30s polling + SHA-256) |
| **M3** | Security & Error Normalization | `M3-01` Stage 1 Threat Protection (`XFF`, CIDR denylist, streaming body/JSON depth), `M3-02` Stage 3 Auth (constant-time API Key + RS256/ES256 JWKS), `M3-03` Stage 8 RFC 7807 & zero leakage |
| **M4** | Transforms, Traffic & Observability | `M4-01` Variable Framework + Stage 4 headers & API Mocking, `M4-02` Stage 6 Redis Lua Token Bucket & GET cache, `M4-03` Stage 7 CORS/PII masking & structured JSON access logs |
| **M5** | Control Plane Core & Compiler | `M5-01` PostgreSQL schema & Zod `/api/v1/*` APIs, `M5-02` 4-level Policy Compiler + validator + Redis publish, `M5-03` Next.js Admin UI + OpenAPI 3.0 importer + `< 1s` E2E hot reload |
| **M6** | Monetization, RBAC & Analytics | `M6-01` Packages/Plans/Subscriptions + runtime quota enforcement, `M6-02` Teams/Privileges RBAC & `audit_logs`, `M6-03` Analytics aggregator & Observability Dashboard |

## Engineering Specs & Agent Contracts

- [Specification & M1–M6 Blueprint (`api-gateway-knowledge-base.md`)](./api-gateway-knowledge-base.md)
- [Compiled Snapshot JSON Schema (`../shared/schemas/config-snapshot.schema.json`)](../shared/schemas/config-snapshot.schema.json)
- [Sample Snapshot Payload (`../shared/schemas/sample-snapshot.json`)](../shared/schemas/sample-snapshot.json)
- [Harness Feature Registry (`../harness/feature-list.json`)](../harness/feature-list.json)
- [Agent Operating Manual (`../AGENTS.md`)](../AGENTS.md)
