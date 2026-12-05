# Phase 2 Enhancement Plan — Usability, Configuration Flexibility & Enterprise Hardening (M7–M10)

Dokumen ini adalah rencana pengembangan **Phase 2 (Milestone 7 hingga Milestone 10)** untuk menyempurnakan implementasi **Custom API Gateway (M1–M6)** yang sudah lulus verifikasi penuh di Antigravity IDE.

Fokus utama Phase 2 ada dua:
1. **Fleksibilitas Konfigurasi Gateway:** Menutup celah antara skema dan runtime (`require_https`, `global_rps_limit`, `CONDITIONAL`/`DYNAMIC` routing) serta menambahkan *upstream resilience* (retries, circuit breaker, passive health check), *outbound auth*, transformasi request/response yang lebih dalam, dan WebSocket pass-through.
2. **Kemudahan Pengguna (Control Plane UX):** Mempercepat kerja harian admin melalui *Hybrid Policy Designer* (8-stage vertical list + Lucide icons + right inspector `Settings | Effective JSON | Diff`), *1-Click Policy Presets*, *Snapshot Diff & Rollback*, *Environment Promotion (`DEV → STAGING → PROD`)*, dan *Built-in API Playground ("Try It")*.

## 1. Audit Celah dari Implementasi M1–M6

Berdasarkan inspeksi `docs/data-plane.md`, `docs/control-plane.md`, dan `harness/feature-list.json` (18/18 fitur M1–M6 berstatus `verified`), berikut celah bernilai tinggi yang langsung berdampak ke fleksibilitas dan kenyamanan pengguna:

| Area | Status Saat Ini (M1–M6) | Celah / Keterbatasan | Solusi di Phase 2 |
| :--- | :--- | :--- | :--- |
| **Stage 1 & Stage 2** | `require_https` dan `global_rps_limit` sudah ada di `ConfigSnapshot` | Belum ditegakkan saat runtime di Data Plane | **M7-01**: Enforce `require_https` (via TLS/`X-Forwarded-Proto`) dan Redis Global RPS limiter |
| **Stage 5 Routing** | Straight-Through & Weighted Round-Robin bekerja | `CONDITIONAL`/`DYNAMIC` fallback ke LB; belum ada Outbound Auth, retry, atau circuit breaker | **M7-02 & M7-03**: Rule-based/Canary routing, Outbound Auth via `${alias.*}`, retries, circuit breaker, & WebSocket |
| **Stage 3 Auth** | API Key (constant-time) & JWT/JWKS bekerja | Belum ada HTTP Basic, IP Allowlist, atau pengecekan `required_scopes`/claims JWT | **M8-01**: Extended Auth & Fine-Grained Scope/Claim Authorization |
| **Stage 4, 7 & 8** | Header inject/strip, CORS basic, log PII masking, RFC 7807 | Belum ada query transform, CORS `OPTIONS` preflight otomatis, response `set_headers`, response body PII masking, & conditional mock | **M8-02 & M8-03**: Deep Transform, Auto CORS Preflight, Response Body Masking, Conditional Mock, & Custom Error Templates |
| **Policy Designer UX** | 8-stage editor & JSON preview sudah ada | Belum ada preset 1-klik, visual diff draft vs aktif, rollback snapshot, & promosi lintas env | **M9-01 & M9-02**: Hybrid UI polish, Policy Presets, Snapshot Diff/Rollback, & Env Promotion |
| **Testing & Debugging** | Tes lewat `curl` / Postman eksternal | Admin harus bolak-balik alat untuk test route & cek `X-Request-ID` | **M9-03**: Built-in "Try It" Gateway Playground + Live Request Trace Viewer di UI |
| **Operasional & Skala** | RBAC pakai simulated `x-actor-id`; analytics dari Redis list 5.000 event | Belum ada GitOps export/import, key rotation grace period, session auth, & Prometheus `/metrics` | **M10-01, M10-02, M10-03**: GitOps Bundle, Session Auth + Key Grace Period, Prometheus `/metrics` + Time-Series Charts |

## 2. Roadmap Fitur Phase 2 (M7–M10)

### Milestone 7 (M7): Flexible Routing, Resilience & Protocol Hardening

1. **`M7-01` — Stage 2 Transport Enforcement & Stage 1 Global RPS Limit**
   - Menegakkan `transport.require_https` di `request_filter` (memeriksa koneksi TLS atau header `X-Forwarded-Proto: https` saat `trust_x_forwarded_for=true`; mendukung mode `REJECT_403` atau `REDIRECT_308`).
   - Menegakkan `global_threat_protection.global_rps_limit` menggunakan Redis Lua Token Bucket sebelum route lookup.
2. **`M7-02` — Conditional & Canary Routing, Regex Path Rewrite & Outbound Auth**
   - Mendukung `routing.conditions[]` (match berdasarkan header, query param, atau `${auth.jwt.claims.*}`) untuk mengarahkan trafik ke upstream pool tertentu (mis. *Canary Release* 10% atau routing khusus tenant VIP).
   - Mendukung `routing.path_rewrite` (regex pattern → replacement) dan `routing.outbound_auth` (injeksi header `Authorization` / API Key ke backend menggunakan `${alias.*}` terenkripsi).
3. **`M7-03` — Upstream Resilience (Retries, Passive Health Check, Circuit Breaker) & WebSocket**
   - Retry idempotent (`GET`/`HEAD`/`PUT`/`DELETE` atau header opt-in) saat upstream error 502/503/504 dengan *exponential backoff* dan batas `max_retries`.
   - *Passive health check & circuit breaker* per upstream target (menandai upstream tidak sehat sementara setelah N kegagalan beruntun, lalu half-open probe otomatis).
   - Dukungan *WebSocket Upgrade pass-through* (`Upgrade: websocket`) pada route bertipe `WEBSOCKET`.

### Milestone 8 (M8): Advanced Policy Flexibility — Auth, Transform & Dynamic Mocking

1. **`M8-01` — Extended Auth (Basic Auth, IP Allowlist) & Fine-Grained JWT Scope/Claim Guard**
   - Menambahkan metode `BASIC` (hash SHA-256/Argon2 constant-time) dan `IP` (allowlist CIDR per route) di Stage 3.
   - Menambahkan `required_scopes[]` dan `required_claims{}` pada `identify_and_authorize` sehingga route tertentu hanya bisa diakses token JWT dengan scope/role spesifik (HTTP 403 `insufficient-scope`).
2. **`M8-02` — Deep Request/Response Transformation, Auto CORS Preflight & Response Body PII Masking**
   - Stage 4: manipulasi query parameter (`set_query`, `strip_query`).
   - Stage 7: `response_processing.set_headers` (mis. `Strict-Transport-Security`, `X-Content-Type-Options`), penanganan otomatis `OPTIONS` CORS preflight di Data Plane tanpa meneruskan ke upstream, dan opsi `mask_response_body: true` untuk benar-benar menyensor field PII di payload JSON yang dikirim ke klien.
3. **`M8-03` — Conditional API Mocking & Custom Stage 8 Error Templates**
   - Mendukung `mock.rules[]` (kembalikan status/body berbeda berdasarkan header atau query param, mis. `?scenario=not_found` → 404).
   - Mendukung `error_handling.custom_responses` per kode status (401/403/429/502/504) untuk menyesuaikan `title`, `detail`, dan `type` RFC 7807 per API.

### Milestone 9 (M9): User-Friendly Control Plane UX, Built-in Playground & Snapshot Lifecycle

1. **`M9-01` — Hybrid Policy Designer Polish, Lucide Icons & 1-Click Policy Presets**
   - Menyempurnakan `PolicyDesigner.tsx` sesuai desain Hybrid final: sidebar kiri minimalis, daftar vertikal 8 tahap dengan ikon Lucide + *tinted badge* + *scope pill*, serta panel kanan bertab **`Settings | Effective JSON | Diff`**.
   - Menyediakan **Policy Presets 1-Klik** (*Public External REST*, *Internal Microservice*, *Partner B2B High-Security*) dan pesan validasi konflik interaktif yang langsung menawarkan tombol perbaikan cepat (*Quick Fix*, mis. "Aktifkan Stage 3 Auth").
2. **`M9-02` — Snapshot Diff, 1-Click Rollback & Cross-Environment Promotion (`DEV → STAGING → PROD`)**
   - Endpoint `GET /api/v1/snapshots/diff?from=N&to=M` dan tampilan visual diff di UI sebelum klik Publish.
   - Endpoint `POST /api/v1/snapshots/:version/rollback` untuk memulihkan konfigurasi versi lama secara instan (< 1 detik di Data Plane) dengan pencatatan audit log.
   - Wizard **Promote Environment** (`DEV → STAGING → PROD`) dengan *pre-flight check* yang mendeteksi `${alias.*}` yang belum terisi di environment tujuan.
3. **`M9-03` — Built-in "Try It" Gateway Playground & Live Request Trace Viewer**
   - Panel uji coba langsung di `ApisView` / `PolicyDesigner`: kirim request HTTP ke Data Plane (`GATEWAY_PUBLIC_URL`), pilih consumer API Key atau Mock JWT, lalu tampilkan status, latency, response body, header penting (`X-Request-ID`, `X-Cache`, `X-RateLimit-Remaining`), serta link ke log transaksi terkait.

### Milestone 10 (M10): GitOps Portability, Production Auth & Extended Observability

1. **`M10-01` — GitOps Declarative Export/Import Bundle & OpenAPI Re-Sync**
   - Endpoint `GET /api/v1/export` dan `POST /api/v1/import` untuk ekspor/impor seluruh aset (APIs, routes, policies, templates, kerangka alias tanpa nilai rahasia) dalam format JSON/YAML deterministik untuk CI/CD GitOps.
   - Fitur **OpenAPI Re-Sync** untuk memperbarui route dari file OpenAPI versi baru tanpa menghapus policy yang sudah terpasang pada route lama.
2. **`M10-02` — Production Control Plane Auth & Zero-Downtime API Key Rotation (Grace Period)**
   - Menambahkan autentikasi sesi/JWT nyata untuk Control Plane (tetap menyediakan toggle `DEV_ACTOR_SWITCHER=true` untuk pengembangan lokal).
   - Mendukung **multi-active API keys dengan masa tenggang (`expires_at`)** pada `applications` sehingga consumer dapat merotasi API Key tanpa downtime.
3. **`M10-03` — Data Plane Prometheus `/metrics` & Time-Series Analytics Dashboard**
   - Mengekspos endpoint internal `/metrics` (Prometheus text format: `gateway_requests_total`, `gateway_request_duration_seconds`, `gateway_upstream_errors_total`, `gateway_cache_hits_total`, `gateway_config_version`) pada port admin terpisah (`GATEWAY_ADMIN_ADDR`, default `127.0.0.1:9090`).
   - Meningkatkan `AnalyticsView.tsx` dengan grafik *time-series* (throughput, error rate, p95 latency per menit/jam) dan filter per API / Consumer / Status Code.

## 3. Aturan Kompatibilitas Skema (Backward Compatibility)

Seluruh penambahan field di `shared/schemas/config-snapshot.schema.json` untuk M7–M10 **wajib bersifat opsional (`#[serde(default)]` di Rust dan optional `?` di TypeScript)** sehingga snapshot versi M1–M6 tetap valid dan tidak memutus kompatibilitas mundur.
