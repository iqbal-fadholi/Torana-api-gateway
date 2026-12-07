# AGENTS.md — Antigravity IDE & Harness Agent Operating Manual

Dokumen ini adalah kontrak kerja wajib untuk setiap sesi **Antigravity IDE / Harness Agent** yang mengembangkan proyek **Custom API Gateway (Rust Data Plane + Next.js Control Plane)**.

## 1. Source of Truth & File Wajib Dibaca

Sebelum menulis atau mengubah satu baris kode pun, agen **wajib** membaca:
1. `docs/api-gateway-knowledge-base.md` — Spesifikasi fitur lengkap, 8-Stage Policy Pipeline, skema PostgreSQL, dan kontrak JSON `ConfigSnapshot`.
2. `README.md` & `docs/README.md` (`docs/installation.md`, `docs/architecture.md`, `docs/api-reference.md`) — Dokumentasi teknis GitHub-ready & panduan instalasi.
3. `docs/phase-2-enhancement-plan.md` — Rencana penyempurnaan Phase 2 (`M7`–`M11`) untuk fleksibilitas konfigurasi & UX.
4. `harness/feature-list.json` — Daftar fitur atomik (`M1`–`M11`), status terkini, dependensi, dan kriteria penerimaan.
5. `git status` dan `git log -n 5 --oneline` — Konteks perubahan terakhir.

## 2. Aturan Arsitektur Tidak Bisa Ditawar (Hard Invariants)

Pelanggaran terhadap salah satu aturan di bawah ini dianggap **gagal total** (akan ditolak oleh `harness/verify.sh`):

1. **Data Plane Stateless (Zero DB on Hot Path):**
   - `data-plane/` (Rust) **dilarang keras** menambahkan dependency PostgreSQL (`sqlx`, `tokio-postgres`, `diesel`, `sea-orm`) atau melakukan query DB saat melayani request klien.
   - Semua konfigurasi route, policy, dan aplikasi dibaca dari memori lokal via `ArcSwap<GatewayRuntimeState>`.
2. **Lock-Free Hot Reload:**
   - Pembaruan konfigurasi di Data Plane wajib memakai `arc_swap::ArcSwap` (bukan `Mutex`/`RwLock` pada hot path).
   - Jika parsing atau validasi checksum SHA-256 snapshot gagal, pertahankan state lama dan catat error log.
3. **Zero `.unwrap()` / `.expect()` pada Hot Path Rust:**
   - Semua error runtime di `data-plane/src/pipeline/` wajib ditangani dengan `Result` dan dipetakan melalui Stage 8 (`error_handler.rs`).
4. **Deterministic Policy Precedence & Validation:**
   - Policy Compiler di `control-plane/src/compiler/` wajib menyelesaikan konflik dengan urutan: `Global > Method > Resource > API`.
   - Tolak kompilasi jika: (a) lebih dari satu policy Routing aktif pada satu route, atau (b) `Traffic Optimization` / `Monitor SLA` aktif tanpa `Identify & Authorize`.
5. **RFC 7807 Error Format & Zero Leakage:**
   - Semua error dari gateway (401, 403, 404, 413, 429, 502, 504) wajib mengembalikan `Content-Type: application/problem+json` dengan field `type`, `title`, `status`, `detail`, `instance`, dan header `X-Request-ID`.
   - Strip header internal upstream (`Server`, `X-Powered-By`) dan jangan pernah mengekspos stack trace atau IP internal upstream.
6. **Security Hygiene:**
   - Perbandingan API Key hash di Rust wajib menggunakan perbandingan *constant-time* (`subtle::ConstantTimeEq`).
   - Semua endpoint Control Plane (`/api/v1/*`) wajib memvalidasi input menggunakan Zod dan memeriksa RBAC privilege pada Milestone 6.

## 3. Protokol Loop Eksekusi Harness (Wajib Dijalankan per Sesi)

Setiap sesi agen harus mengikuti siklus ketat ini:

1. **Orient:** Baca `harness/feature-list.json` dan cari **1 fitur** berstatus `"pending"` (atau `"in_progress"`) yang seluruh `dependencies`-nya sudah `"verified"`.
2. **Claim:** Ubah status fitur tersebut di `harness/feature-list.json` menjadi `"in_progress"` sebelum mulai coding.
3. **Implement:** Tulis kode bersih dan modular sesuai struktur direktori di `docs/api-gateway-knowledge-base.md`. Jangan mengimplementasikan fitur di luar cakupan fitur yang sedang dikerjakan. Jika perubahan memengaruhi alur instalasi, environment variables, endpoint `/api/v1/*` / `/internal/*`, arsitektur, atau pipeline 8-stage, perbarui dokumen Markdown GitHub-ready terkait (`README.md`, `docs/README.md`, `docs/installation.md`, `docs/architecture.md`, atau `docs/api-reference.md`) agar tetap sinkron.
4. **Test & Verify:**
   - Tulis unit/integration test yang mencakup seluruh `acceptance_criteria` fitur tersebut.
   - Jalankan `./harness/verify.sh <MILESTONE>` (mis. `./harness/verify.sh M2`) dan `verification_command` spesifik fitur.
   - **Dilarang keras** menghapus, mengomentari, atau melemahkan test agar lulus verifikasi.
5. **Record & Commit:**
   - Jika seluruh gate lulus (exit code `0`), ubah status fitur di `harness/feature-list.json` menjadi `"verified"`, isi `verified_at` (ISO-8601), dan tambahkan catatan singkat di `notes`.
   - Buat satu git commit yang rapi dengan format: `feat(<milestone>-<id>): <ringkasan singkat>`.
6. **Stop Cleanly:** Berhenti setelah 1–2 fitur atomik terverifikasi dengan bersih, atau laporkan ringkasan status ke pengguna.

## 4. Protokol Penanganan Kegagalan (Anti-Thrashing)

- Jika sebuah build atau test gagal dengan error yang sama **2 kali berturut-turut**, berhenti mencoba tambal sulam acak.
- Analisis akar masalah (dependency mismatch, schema drift, port conflict, atau bug logika).
- Jika tetap terblokir oleh faktor lingkungan (mis. Docker daemon / Podman machine mati atau kredensial eksternal tidak tersedia), ubah status fitur di `harness/feature-list.json` menjadi `"blocked"`, catat error persisnya di `notes`, dan minta bantuan pengguna.

## 5. Standar Kode & Konvensi

- **Rust (`data-plane/`):**
  - Jalankan `cargo fmt --check` dan `cargo clippy --all-targets -- -D warnings`.
  - Gunakan `tracing` untuk structured JSON logging (jangan pakai `println!`).
- **TypeScript / Next.js (`control-plane/`):**
  - Gunakan TypeScript `strict: true`, hindari `any`.
  - Gunakan `pnpm` sebagai package manager standar.
  - Jalankan `pnpm lint`, `pnpm test`, dan `pnpm build`.
- **Container Runtime (`infra/`):**
  - Gunakan `docker compose` atau `podman compose` sesuai runtime yang tersedia di environment (pada shell non-interaktif tanpa alias `docker=podman`, gunakan `podman compose -f infra/docker-compose.yml ...` jika Podman yang terpasang).
- **Shared Contract (`shared/schemas/`):**
  - Setiap perubahan pada `config-snapshot.schema.json` wajib disinkronkan secara bersamaan pada struct Rust (`data-plane/src/config/mod.rs`) dan tipe TypeScript (`control-plane/src/compiler/types.ts`), serta menjaga backward compatibility (`#[serde(default)]` pada field baru Phase 2).
- **Dokumentasi (`README.md` & `docs/*.md`):**
  - Setiap perubahan fitur yang berdampak pada instalasi, konfigurasi env, endpoint API, RBAC/monetisasi, atau arsitektur wajib memperbarui file Markdown terkait (`README.md`, `docs/installation.md`, `docs/architecture.md`, `docs/api-reference.md`) dengan gaya GitHub Flavored Markdown (Mermaid, Alerts, tanpa URL gambar eksternal) dan tautan relatif valid (`harness/verify.sh`).
