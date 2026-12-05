# Custom API Gateway Documentation

Welcome to the documentation hub for **Custom API Gateway** — a split-plane gateway pairing a stateless **Rust / Cloudflare Pingora Data Plane** (`data-plane/`) with a **Next.js 15 + PostgreSQL Control Plane** (`control-plane/`).

## Guides & References

| Guide | Description |
| --- | --- |
| [**Installation & Local Setup**](./installation.md) | Prerequisites, Podman/Docker infrastructure setup, building Control Plane & Data Plane, environment variables, smoke test walkthrough, and `./harness/verify.sh` gates. |
| [**Architecture & 8-Stage Pipeline**](./architecture.md) | Hard architectural invariants, monorepo directory layout, Pingora `ProxyHttp` 8-stage pipeline, Policy Compiler precedence & validation, Variable Framework, and `ArcSwap` hot reload. |
| [**Control Plane REST API & Security Reference**](./api-reference.md) | Complete endpoint catalog (`/api/v1/*`, `/internal/config/snapshot`), RBAC functional privileges, monetization quota sync, analytics aggregation, and RFC 7807 error responses. |

## Engineering Specs & Agent Contracts

- [Specification & M1–M6 Blueprint (`api-gateway-knowledge-base.md`)](./api-gateway-knowledge-base.md)
- [Compiled Snapshot JSON Schema (`../shared/schemas/config-snapshot.schema.json`)](../shared/schemas/config-snapshot.schema.json)
- [Harness Feature Registry (`../harness/feature-list.json`)](../harness/feature-list.json)
- [Agent Operating Manual (`../AGENTS.md`)](../AGENTS.md)
