# Custom API Gateway (Rust Data Plane + Next.js Control Plane)

Starter monorepo untuk Milestone 1 (M1) berbasis `docs/api-gateway-knowledge-base.md` dan `AGENTS.md`.

## Quick Start (Lokal / Antigravity IDE)

1. Jalankan infrastruktur lokal menggunakan Docker atau Podman (PostgreSQL 16, Redis 7, Mock Upstream):
   ```bash
   # Docker:
   docker compose -f infra/docker-compose.yml up -d
   # atau Podman:
   podman compose -f infra/docker-compose.yml up -d
   ```
2. Install dependency Control Plane & cek build:
   ```bash
   cd control-plane && pnpm install && pnpm lint && pnpm build
   ```
3. Cek compile Rust Data Plane:
   ```bash
   cd data-plane && cargo check
   ```
4. Jalankan gate verifikasi Milestone 1:
   ```bash
   ./harness/verify.sh M1
   ```
5. Buka repo di **Antigravity IDE**, lalu gunakan prompt di `harness/ANTIGRAVITY_PROMPT.md` untuk melanjutkan ke Milestone 2–6.
