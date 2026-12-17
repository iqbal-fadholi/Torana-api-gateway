# Custom API Gateway Knowledge Base & Feature Specification (Rust Data Plane + Next.js Control Plane)

Dokumen ini adalah *single source of truth* (knowledge base, spesifikasi fitur, kontrak data, dan *implementation harness*) untuk membangun **Custom API Gateway** yang terinspirasi dari kapabilitas enterprise [IBM webMethods API Gateway 11.1](https://www.ibm.com/docs/en/wam/wm-api-gateway/11.1.0?topic=gateway-what-is-api) menggunakan stack **Rust (Data Plane)** dan **React/Next.js (Control Plane)**.

Dokumen ini dirancang agar bisa langsung dibaca dan dieksekusi secara bertahap oleh **Antigravity IDE + Harness Agent** dengan aturan arsitektur yang ketat, kontrak data eksplisit, dan *verification gates* otomatis di setiap milestone.

## 1. Visi Sistem & Aturan Arsitektur Wajib (Agent Invariants)

Agen pengembang **wajib** mematuhi seluruh aturan berikut selama proses implementasi:

1. **Pemisahan Ketat Control Plane vs. Data Plane:**

   * **Data Plane (Rust)** bersifat *stateless* dan **dilarang keras** melakukan query langsung ke PostgreSQL saat memproses request klien (*hot path*).

   * **Control Plane (Next.js + PostgreSQL)** bertugas mengelola CRUD API, validasi konflik policy, kompilasi *Effective Policy*, manajemen consumer/plan, dan mendorong snapshot konfigurasi ke Data Plane.

2. **Lock-Free Hot Reload:** Perubahan route, policy, atau alias di Control Plane harus diterapkan ke Data Plane tanpa restart dan tanpa *lock contention* menggunakan [ArcSwap](https://docs.rs/arc-swap/latest/arc_swap/type.ArcSwap.html) (`ArcSwap<GatewayRuntimeState>`).

3. **Deterministic Policy Precedence:** Mengadopsi aturan [IBM webMethods Policy Enforcement](https://www.ibm.com/docs/en/wams/wm-api-gateway-saas/11.1.0?topic=implementation-api-level-policies), konflik antar scope diselesaikan pada saat kompilasi di Control Plane dengan urutan prioritas tetap: `Global > Method/Operation > Resource > API`.

4. **Zero Leakage pada Error:** Detail infrastruktur internal (stack trace, IP upstream, header `Server`/`X-Powered-By`) tidak boleh bocor ke klien. Semua error gateway wajib dinormalisasi ke format **RFC 7807 (`application/problem+json`)** disertai `X-Request-ID`.

5. **Distributed State di Redis:** Rate limiting lintas node, kuota plan, IP denylist, dan response cache bersama disimpan di Redis (bukan memori lokal per node saja) agar batas trafik tetap akurat saat Data Plane di-scale secara horizontal di Kubernetes.

## 2. Tech Stack & Struktur Monorepo

### Stack Utama

| Komponen | Teknologi / Crate | Peran Utama | 
| ----- | ----- | ----- | 
| **Data Plane Core** | Rust + [Cloudflare Pingora](https://github.com/cloudflare/pingora) (`pingora-proxy`, `pingora-core`, `pingora-load-balancing`, `pingora-limits`) | HTTP/1.1, HTTP/2, WebSocket, gRPC proxy, TLS/mTLS, upstream connection pooling, graceful reload | 
| **URL Router** | [matchit](https://github.com/ibraheemdev/matchit) | Zero-copy radix tree router untuk matching path statis, parameter (`/{id}`), dan catch-all (`/{*rest}`) | 
| **Hot-Reload State** | [ArcSwap](https://docs.rs/arc-swap/latest/arc_swap/type.ArcSwap.html) | Atomic swap snapshot konfigurasi di memori secara lock-free | 
| **Middleware Alternatif** | [Tower](https://docs.rs/tower) (`Service` / `Layer`) | Dipakai jika membangun komponen HTTP tambahan atau admin health endpoint | 
| **Distributed State** | Redis (Lua Script Token Bucket + Pub/Sub) | Distributed rate limiting, quota counter, IP denylist, cache respons, dan notifikasi config reload | 
| **Control Plane & UI** | Next.js (App Router) + TypeScript + Tailwind CSS + Shadcn UI | Admin dashboard, Visual Policy Editor, OpenAPI 3.0 importer, Policy Compiler API | 
| **Primary Database** | PostgreSQL + Drizzle ORM / Prisma | Penyimpanan konfigurasi API, policies, aliases, applications, packages/plans, audit log, dan snapshots | 
| **Local Infra / Containers** | Docker atau Podman (`docker compose` / `podman compose`) | Menjalankan PostgreSQL 16, Redis 7, dan Mock Upstream HTTP di `infra/docker-compose.yml` |
| **Observability** | OpenTelemetry (`tracing` + OTLP) | Structured access log, latency histogram, distributed tracing (`traceparent`), SLA alerting | 

### Struktur Direktori Monorepo

```
custom-api-gateway/
├── docs/
│   └── api-gateway-knowledge-base.md   # Dokumen ini (source of truth)
├── shared/
│   └── schemas/
│       └── config-snapshot.schema.json # Kontrak JSON Control Plane -> Data Plane
├── data-plane/                         # Rust Workspace (Cargo)
│   ├── Cargo.toml
│   └── src/
│       ├── main.rs                     # Bootstrap Pingora Server & background config sync
│       ├── config/
│       │   ├── mod.rs                  # Struct ConfigSnapshot, EffectivePolicy, RouteSpec
│       │   ├── state.rs                # ArcSwap<GatewayRuntimeState> + matchit router builder
│       │   └── sync.rs                 # Redis Pub/Sub listener + HTTP snapshot fetcher
│       ├── pipeline/
│       │   ├── mod.rs                  # ProxyHttp implementation & RequestCtx
│       │   ├── threat_guard.rs         # Stage 1: DoS, IP block, payload size, SQLi/header guard
│       │   ├── auth.rs                 # Stage 3: API Key, JWT/JWKS, OAuth2/OIDC, Basic Auth
│       │   ├── request_transform.rs    # Stage 4: OpenAPI validation, header/path/body transform
│       │   ├── routing.rs              # Stage 5: Straight-through, LB, Conditional, Dynamic
│       │   ├── traffic.rs              # Stage 6: Redis Rate Limit, Quota, Response Cache
│       │   ├── response_transform.rs   # Stage 7: CORS, PII Data Masking, Header sanitize
│       │   └── error_handler.rs        # Stage 8: RFC 7807 mapper & conditional error mask
│       ├── variables/
│       │   └── mod.rs                  # Variable Framework resolver (${request.*}, ${auth.*})
│       └── telemetry/
│           └── mod.rs                  # OTel tracing, access log emitter, Prometheus metrics
├── control-plane/                      # Next.js App Router + TypeScript
│   ├── src/
│   │   ├── app/                        # Dashboard UI & Route Handlers (/api/v1/*, /internal/*)
│   │   ├── db/                         # PostgreSQL schema & migrations
│   │   ├── compiler/                   # Effective Policy Resolver, Dependency & Conflict Validator
│   │   └── lib/                        # OpenAPI 3.0 Parser, Redis Publisher, RBAC helper
└── infra/
    ├── docker-compose.yml              # PostgreSQL, Redis, Mock Upstream, OTel Collector
    └── k8s/                            # Deployment, HPA, ConfigMap untuk Data & Control Plane

```

## 3. Spesifikasi Fitur Inti (8-Stage Policy Pipeline)

Mengacu pada [IBM webMethods API-level policies](https://www.ibm.com/docs/en/wams/wm-api-gateway-saas/11.1.0?topic=implementation-api-level-policies) dan [Policy Stages](https://www.ibm.com/docs/en/wam/wm-api-gateway/11.1.0?topic=templates-applying-policy-template-api-details-page), setiap request melewati 8 tahap berurutan. Tabel berikut memetakan setiap tahap ke hook `ProxyHttp` di [Pingora](https://github.com/cloudflare/pingora) serta aturan validasinya berdasarkan [IBM Policy Validation and Dependencies](https://www.ibm.com/docs/en/api-connect/software/12.1.1?topic=policies-policy-validation-dependencies).

| Stage | Nama Tahap | Hook Pingora (`ProxyHttp`) | Fitur & Policy yang Didukung | Multi-Instance? | Dependensi / Eksklusivitas | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| **1** | **Threat Protection** | `early_request_filter` / `request_filter` | Global DoS, DoS by IP, Denied IP list, batas ukuran body (`max_body_bytes`), batas kedalaman JSON, filter pola SQLi/XSS, blokir versi mobile app tertentu, dukungan `X-Forwarded-For` terkonfigurasi ([IBM Threat Protection](https://www.ibm.com/docs/en/wm-apigateway-ipaas?topic=securing-threat-protection-policies)) | Ya (per rule) | Dieksekusi paling awal untuk semua trafik masuk | 
| **2** | **Transport** | Server Listener / `upstream_peer` | Paksa HTTPS/TLS, konfigurasi TLS minimum (TLS 1.2/1.3), mTLS client certificate validation | Tidak (maks. 1) | Global Transport mengesampingkan API-level Transport | 
| **3** | **Identify & Access** | `request_filter` | API Key (header/query), JWT (validasi signature via JWKS + claims), OAuth2/OIDC, HTTP Basic, IP/Hostname. Mode lookup: `REGISTERED_APPS`, `GLOBAL_APPS`, `DEFAULT_APP` ([IBM Identify & Authorize](https://www.ibm.com/docs/en/wams/wm-api-gateway-saas/11.1.0?topic=access-identify-authorize)) | Tidak (maks. 1) | Wajib aktif jika menggunakan `Traffic Optimization` atau `Monitor SLA` | 
| **4** | **Request Processing** | `request_filter` / `upstream_request_filter` | Validasi spesifikasi OpenAPI 3.0 (required headers/query/JSON schema), Request Transformation (tambah/hapus/ubah header, query, path rewrite), Data Masking untuk log, API Mocking (short-circuit response) | Ya (Transform); Tidak (Validate & Mask) | Memanfaatkan Variable Framework (`${auth.*}`, `${request.*}`) | 
| **5** | **Routing** | `upstream_peer` | Straight-Through Routing, Load Balancer Routing (Round Robin, Weighted, Least-Conn + Health Check), Conditional Routing (berdasarkan header/query/path), Outbound Auth (inject upstream API key / mTLS), Connection & Read Timeout | Tidak (maks. 1) | Semua tipe routing saling eksklusif (*mutually exclusive*) | 
| **6** | **Traffic Monitoring** | `request_filter` + `logging` | Traffic Optimization (Rate Limit & Quota via Redis), Service Result Cache (cache respons GET berdasarkan key & TTL), Log Invocation, Monitor Performance (latency threshold), Monitor SLA | Ya (Log, SLA, Rate Limit); Tidak (Cache) | `Traffic Optimization` & `Monitor SLA` bergantung pada `Identify & Access` | 
| **7** | **Response Processing** | `response_filter` | Response Transformation (inject/strip headers), CORS policy, PII Data Masking pada body respons (regex/JSONPath), validasi skema respons opsional | Ya (Transform); Tidak (Mask & Validate) | Berjalan sebelum respons dikirim ke klien | 
| **8** | **Error Handling** | `fail_to_proxy` / `response_filter` | Conditional Error Processing (mapping 502/504/429/401 ke payload kustom), Error Data Masking, format standar RFC 7807 (`application/problem+json`) | Ya (Conditional) | Selalu menyertakan `X-Request-ID` | 

## 4. Fitur Platform & Lifecycle (Control Plane)

Selain 8 tahap runtime, Control Plane menyediakan kapabilitas manajemen siklus hidup mengacu pada [IBM Define and Manage APIs](https://www.ibm.com/docs/en/wams/wm-api-gateway-saas/11.1.0?topic=apis-define-manage) dan [API Monetization](https://www.ibm.com/docs/en/wam/wm-api-gateway/11.1.0?topic=apis-api-monetization):

1. **Multi-Protocol Support:**

   * **Fase 1–2:** REST (impor OpenAPI 3.0 / Swagger 2.0 dari file atau URL, atau buat manual), WebSocket pass-through, GraphQL proxy (autentikasi, rate limit, dan logging di endpoint GraphQL).

   * **Fase 3 (Opsional):** gRPC proxy (didukung native oleh [Pingora](https://github.com/cloudflare/pingora)) dan Async REST callback.

2. **Versioning, Grouping & Tagging:** Duplikasi API ke versi baru (`v1`, `v2`) dengan metadata warisan, status `DRAFT` / `ACTIVE` / `DEPRECATED`, pengelompokan kategori, dan pencarian cepat (*type-ahead search*).

3. **Variable Framework:** Sintaks template seragam untuk dipakai di tahap Request/Response Transform dan Conditional Routing:

   * `${request.headers.<name>}`, `${request.query.<name>}`, `${request.path.<param>}`, `${request.client_ip}`

   * `${auth.application_id}`, `${auth.consumer_name}`, `${auth.jwt.claims.<sub>}`

   * `${alias.<alias_name>}`, `${system.request_id}`, `${system.timestamp}`

4. **Aliases (Environment Portability):** Variabel bernama unik (mis. `PAYMENT_BACKEND_URL`, `STRIPE_UPSTREAM_KEY`) yang nilainya berbeda antara `DEV`, `STAGING`, dan `PROD`. Policy hanya merujuk `${alias.PAYMENT_BACKEND_URL}` sehingga konfigurasi API bisa dipromosikan lintas environment tanpa edit manual.

5. **Policy Templates:** Bundel policy standar (mis. *"Public External API Standard"*: HTTPS + JWT + Rate Limit 100 rpm + CORS + Access Log) yang bisa ditempel ke banyak API sekaligus dan tetap bisa di-override di level resource/method.

6. **API Mocking:** Toggle mock per API atau per route yang mengembalikan payload statis/kondisional dari contoh OpenAPI (status code, headers, body) tanpa memanggil upstream—mempercepat integrasi frontend saat backend belum siap.

7. **Monetisasi (Packages, Plans & Subscriptions):**

   * **Package:** Pengelompokan logis beberapa API menjadi satu produk.

   * **Plan:** Kontrak akses bertingkat (`Free`, `Pro`, `Enterprise`) yang mendefinisikan rate limit, kuota bulanan, dan target SLA.

   * **Subscription & Usage Metering:** Consumer mendaftar ke Package + Plan tertentu untuk mendapatkan satu kredensial/API Key yang berlaku untuk semua API dalam package tersebut. Gateway mengekspos endpoint metrik penggunaan dan webhook untuk integrasi ke sistem billing eksternal.

8. **RBAC & Audit Trail:** Akses Control Plane dibagi berdasarkan *Teams* dan *Functional Privileges* (`MANAGE_APIS`, `MANAGE_POLICIES`, `MANAGE_SECURITY`, `MANAGE_PLANS`, `VIEW_ANALYTICS`). Setiap perubahan konfigurasi dicatat di tabel `audit_logs`.

## 5. Kontrak Data: Skema PostgreSQL & Compiled Snapshot JSON

### Tabel Inti PostgreSQL (Control Plane)

| Tabel | Kolom Kunci | Fungsi | 
| ----- | ----- | ----- | 
| `apis` | `id`, `name`, `slug`, `version`, `protocol`, `base_path`, `status`, `openapi_spec_json`, `tags` | Registri utama definisi API | 
| `routes` | `id`, `api_id`, `method`, `path_pattern`, `mock_enabled`, `mock_response_json` | Daftar resource & method per API | 
| `policies` | `id`, `scope_type` (`GLOBAL`/`API`/`RESOURCE`/`METHOD`), `scope_id`, `stage`, `policy_type`, `config_json`, `enabled`, `priority` | Definisi aturan policy mentah sebelum dikompilasi | 
| `policy_templates` | `id`, `name`, `description`, `policies_json` | Template policy reusable | 
| `aliases` | `id`, `env`, `name`, `value_encrypted`, `is_secret` | Substitusi nilai lintas environment | 
| `applications` | `id`, `name`, `owner_team_id`, `api_key_hash`, `oauth_client_id`, `allowed_ips`, `status` | Identitas consumer aplikasi terdaftar | 
| `packages` & `plans` | `package_id`, `api_ids`, `plan_id`, `rate_limit_rpm`, `monthly_quota`, `sla_ms` | Struktur produk API & tier monetisasi | 
| `subscriptions` | `id`, `application_id`, `package_id`, `plan_id`, `status`, `created_at` | Relasi langganan consumer terhadap plan | 
| `config_snapshots` | `version` (monotonic bigint), `checksum_sha256`, `payload_json`, `published_by`, `created_at` | Snapshot terkompilasi untuk Data Plane & rollback | 

### Kontrak JSON `ConfigSnapshot` (Control Plane → Data Plane)

Control Plane mengompilasi semua tabel di atas, menyelesaikan *policy precedence*, memvalidasi dependensi/konflik, serta mensubstitusi `${alias.*}` menjadi satu JSON datar berikut:

```
{
  "version": 42,
  "checksum": "sha256:9f86d081884c7d659a2feaa0c55ad015",
  "generated_at": "2026-12-03T08:00:00Z",
  "global_threat_protection": {
    "trust_x_forwarded_for": true,
    "max_body_bytes": 1048576,
    "max_json_depth": 16,
    "global_rps_limit": 5000,
    "ip_denylist": ["203.0.113.45"]
  },
  "routes": [
    {
      "route_id": "rt_orders_create",
      "api_id": "api_orders_v1",
      "method": "POST",
      "path_pattern": "/v1/orders/{order_id}",
      "mock": {
        "enabled": false
      },
      "effective_policy": {
        "transport": {
          "require_https": true
        },
        "identify_and_authorize": {
          "methods": ["API_KEY", "JWT"],
          "lookup_mode": "REGISTERED_APPS",
          "api_key_header": "X-API-Key",
          "jwks_uri": "https://auth.internal/.well-known/jwks.json",
          "allowed_app_ids": ["app_mobile_id", "app_partner_b2b"]
        },
        "request_processing": {
          "set_headers": {
            "X-Consumer-Id": "${auth.application_id}",
            "X-Correlation-Id": "${system.request_id}"
          },
          "strip_headers": ["X-Internal-Debug"]
        },
        "routing": {
          "strategy": "LOAD_BALANCER",
          "algorithm": "ROUND_ROBIN",
          "connect_timeout_ms": 2000,
          "read_timeout_ms": 10000,
          "upstreams": [
            { "url": "http://orders-svc-1:8080", "weight": 1 },
            { "url": "http://orders-svc-2:8080", "weight": 1 }
          ],
          "strip_prefix": "/v1"
        },
        "traffic_monitoring": {
          "rate_limits": [
            { "key_by": "APPLICATION", "limit": 120, "window_secs": 60 }
          ],
          "cache": { "enabled": false, "ttl_secs": 0 },
          "log_invocation": { "enabled": true, "mask_fields": ["card_number", "password"] }
        },
        "response_processing": {
          "cors": {
            "allow_origins": ["https://app.example.com"],
            "allow_methods": ["GET", "POST", "OPTIONS"]
          },
          "strip_headers": ["Server", "X-Powered-By"]
        },
        "error_handling": {
          "format": "RFC7807",
          "hide_upstream_details": true
        }
      }
    }
  ],
  "applications": {
    "app_mobile_id": {
      "api_key_hashes": ["sha256:..."],
      "plan_rate_limit_rpm": 300,
      "plan_monthly_quota": 100000
    }
  }
}

```

### Protokol Sinkronisasi Config (Zero-Downtime)

1. Admin klik **Publish** di Next.js UI → Policy Compiler memvalidasi aturan (menolak jika ada dua policy routing aktif atau `Traffic Optimization` tanpa `Identify & Authorize`).

2. Control Plane menyimpan baris baru di `config_snapshots`, lalu mempublikasikan event `{ "version": 42 }` ke channel Redis Pub/Sub `gateway:config:updated`.

3. Background task di Rust Data Plane menerima event (plus fallback polling tiap 30 detik jika Pub/Sub terputus), mengambil payload dari `GET /internal/config/snapshot?version=42` dengan *shared internal token*, memvalidasi checksum SHA-256, membangun `matchit::Router` baru, lalu mengeksekusi `runtime_state.store(Arc::new(new_state))` via [ArcSwap](https://docs.rs/arc-swap/latest/arc_swap/type.ArcSwap.html).

4. Jika parsing atau validasi snapshot gagal, Data Plane **tetap mempertahankan state lama** dan mencatat alert error.

## 6. Implementation Harness & Verification Gates untuk Antigravity Agent

Agen eksekutor harus mengerjakan proyek secara berurutan dari **M1 hingga M6**. Agen **dilarang** berpindah ke milestone berikutnya sebelum semua *Verification Gates* pada milestone saat ini lulus (exit code `0`).

### Milestone 1 (M1): Monorepo & Local Infrastructure Bootstrap

* **Tugas Agen:**

  1. Inisialisasi struktur direktori monorepo (`data-plane/`, `control-plane/`, `shared/schemas/`, `infra/`).

  2. Buat `infra/docker-compose.yml` berisi PostgreSQL 16, Redis 7, dan satu layanan *mock upstream HTTP* sederhana (echo headers, path, body, dan simulasi delay/error).

  3. Definisikan `shared/schemas/config-snapshot.schema.json` sesuai Kontrak Data di Bagian 5.

* **Verification Gates:**

  * `docker compose -f infra/docker-compose.yml up -d` atau `podman compose -f infra/docker-compose.yml up -d` berjalan sehat (*healthy*). (Mendukung **Docker** maupun **Podman**.)

  * `cargo check` di `data-plane/` dan `pnpm lint` / `pnpm build` di `control-plane/` lulus tanpa error.

### Milestone 2 (M2): Rust Data Plane Core Proxy, Radix Router & Lock-Free Hot Reload

* **Tugas Agen:**

  1. Implementasikan proxy server menggunakan [Pingora](https://github.com/cloudflare/pingora) (`ProxyHttp`) dengan `RequestCtx` per koneksi.

  2. Integrasikan [matchit](https://github.com/ibraheemdev/matchit) (dipisah per HTTP Method) untuk mencocokkan route + mengekstrak path parameters.

  3. Implementasikan `GatewayRuntimeState` yang dibungkus [ArcSwap](https://docs.rs/arc-swap/latest/arc_swap/type.ArcSwap.html) beserta loader dari file JSON lokal (fallback) dan endpoint HTTP/Redis Pub/Sub.

  4. Implementasikan Stage 5 **Routing** (Straight-Through + Weighted Round-Robin Load Balancer + connect/read timeout).

* **Verification Gates:**

  * Unit test Rust (`cargo test`) membuktikan matching path statis, dinamis (`/{id}`), dan 404 fallback.

  * Integration test: request ke Data Plane berhasil diteruskan ke mock upstream, dan saat snapshot versi baru dipicu via Redis Pub/Sub, routing berubah tanpa memutus koneksi aktif (*zero failed requests*).

### Milestone 3 (M3): Security Pipeline — Threat Guard, Auth & RFC 7807 Error Handler

* **Tugas Agen:**

  1. Implementasikan Stage 1 **Threat Protection**: cek `ip_denylist`, parse `X-Forwarded-For` sesuai flag, tolak request yang melebihi `max_body_bytes` (HTTP 413).

  2. Implementasikan Stage 3 **Identify & Authorize**: validasi API Key (perbandingan hash constant-time) dan validasi JWT (RS256/ES256 dengan JWKS caching in-memory) serta simpan identitas ke `RequestCtx`.

  3. Implementasikan Stage 8 **Error Handling**: semua penolakan (401, 403, 404, 413, 429, 502, 504) mengembalikan payload RFC 7807 dengan `X-Request-ID` tanpa stack trace atau header internal upstream.

* **Verification Gates:**

  * `cargo test` mencakup skenario: IP terblokir (403), payload melebihi batas (413), API Key salah/kosong (401), JWT valid vs expired (200 vs 401), dan upstream mati (502 dengan format RFC 7807).

### Milestone 4 (M4): Traffic Control, Transformation, Mocking & Telemetry

* **Tugas Agen:**

  1. Implementasikan **Variable Framework** resolver (`${request.*}`, `${auth.*}`, `${system.*}`).

  2. Implementasikan Stage 4 **Request Processing** (header/path rewrite & **API Mocking** short-circuit) dan Stage 7 **Response Processing** (CORS, strip header internal, PII masking pada field log/body).

  3. Implementasikan Stage 6 **Traffic Monitoring**: Redis Lua Script *Token Bucket* rate limiter (return HTTP 429 + header `Retry-After`, `X-RateLimit-Remaining`), *Service Result Cache* untuk GET, dan structured JSON access log + OpenTelemetry span.

* **Verification Gates:**

  * Integration test: kirim request melebihi limit RPM dan verifikasi respons 429 akurat dari Redis.

  * Integration test: route dengan `mock.enabled = true` mengembalikan respons mock tanpa menyentuh upstream.

  * Verifikasi access log mencetak `request_id`, `route_id`, `consumer_id`, `status`, `latency_ms`, dan field sensitif telah di-mask.

### Milestone 5 (M5): Next.js Control Plane, Policy Compiler & Admin UI

* **Tugas Agen:**

  1. Bangun skema PostgreSQL (Drizzle/Prisma) untuk `apis`, `routes`, `policies`, `policy_templates`, `aliases`, `applications`, dan `config_snapshots`.

  2. Implementasikan **Policy Compiler** di backend Next.js:

     * Merge policy berdasarkan prioritas `Global > Method > Resource > API`.

     * Validasi aturan dependensi (mis. tolak `Traffic Optimization` jika `Identify & Authorize` tidak aktif) dan eksklusivitas (tolak >1 Routing policy).

     * Substitusi `${alias.*}` sesuai environment target.

     * Simpan ke `config_snapshots` dan publish notifikasi ke Redis Pub/Sub.

  3. Bangun halaman Admin UI (Tailwind + Shadcn UI): API Registry + OpenAPI 3.0 Importer, Visual 8-Stage Policy Editor + Preview *Effective Policy* JSON, Consumer Applications & API Key Generator, dan Aliases Manager.

* **Verification Gates:**

  * Unit test Policy Compiler (`pnpm test`) membuktikan resolusi prioritas 4 level dan penolakan konflik/dependensi.

  * End-to-end test: buat API + aktifkan API Key policy di Next.js UI → klik Publish → Data Plane Rust otomatis menerapkan aturan baru dalam < 1 detik.

### Milestone 6 (M6): Monetization (Packages & Plans), RBAC & Observability Dashboard

* **Tugas Agen:**

  1. Tambahkan modul `packages`, `plans`, dan `subscriptions` di Control Plane serta sinkronisasi limit kuota plan ke snapshot Data Plane.

  2. Implementasikan RBAC berbasis *Teams & Functional Privileges* serta pencatatan `audit_logs` untuk setiap mutasi di Control Plane.

  3. Bangun halaman Analytics Dashboard di Next.js (top APIs, error rate 4xx/5xx, p50/p95/p99 latency, dan status kuota per consumer) dari agregasi log/metrik.

* **Verification Gates:**

  * End-to-end test: subscribe consumer ke Plan dengan limit 10 rpm → verifikasi Data Plane membatasi consumer tersebut di request ke-11.

  * Verifikasi user tanpa privilege `MANAGE_SECURITY` ditolak (403) saat mencoba mengubah Threat Protection atau Aliases.

  * `cargo clippy -- -D warnings`, `cargo test`, `pnpm lint`, dan `pnpm build` seluruhnya lulus bersih.

## 7. Referensi Teknis Utama

 1. [IBM Documentation — What is API Gateway? (IBM webMethods API Gateway 11.1.0)](https://www.ibm.com/docs/en/wam/wm-api-gateway/11.1.0?topic=gateway-what-is-api)

 2. [IBM Documentation — API-level policies, Precedence, Variable Framework & Aliases](https://www.ibm.com/docs/en/wams/wm-api-gateway-saas/11.1.0?topic=implementation-api-level-policies)

 3. [IBM Documentation — Policy Stages & Applying a Policy Template](https://www.ibm.com/docs/en/wam/wm-api-gateway/11.1.0?topic=templates-applying-policy-template-api-details-page)

 4. [IBM Documentation — Threat protection policies](https://www.ibm.com/docs/en/wm-apigateway-ipaas?topic=securing-threat-protection-policies)

 5. [IBM Documentation — Policy Validation and Dependencies Matrix](https://www.ibm.com/docs/en/api-connect/software/12.1.1?topic=policies-policy-validation-dependencies)

 6. [IBM Documentation — Identify and Authorize](https://www.ibm.com/docs/en/wams/wm-api-gateway-saas/11.1.0?topic=access-identify-authorize)

 7. [IBM Documentation — Define and manage APIs](https://www.ibm.com/docs/en/wams/wm-api-gateway-saas/11.1.0?topic=apis-define-manage)

 8. [IBM Documentation — API Monetization (Packages & Plans)](https://www.ibm.com/docs/en/wam/wm-api-gateway/11.1.0?topic=apis-api-monetization)

 9. [GitHub — Cloudflare Pingora (Rust Proxy Framework)](https://github.com/cloudflare/pingora)

10. [Docs.rs — ArcSwap (Lock-Free Atomic Configuration Reload)](https://docs.rs/arc-swap/latest/arc_swap/type.ArcSwap.html)

11. [GitHub — matchit (Zero-Copy Radix Tree URL Router)](https://github.com/ibraheemdev/matchit)

12. [Docs.rs — Tower (Modular Service & Middleware Abstraction)](https://docs.rs/tower)

## 8. Ekstensi Phase 2 & Phase 3 (M7–M12) — Referensi Industri & Monitoring Stack

Setelah **M1–M6** lulus penuh, sistem diperluas hingga **M12 (39 fitur terverifikasi di `harness/feature-list.json`)** agar mencakup seluruh konsep arsitektur API Gateway modern (**16 API Gateway Concepts** & **ByteByteGo API Gateway Cheatsheet**) sambil tetap menjaga seluruh *Hard Invariants* (zero DB di hot path, lock-free `ArcSwap`, RFC 7807 zero leakage, constant-time secret verification):

### Matriks Cakupan Konsep Referensi (`M1–M12`)

| Konsep API Gateway | Stage / Layer | Implementasi Aktual |
| --- | --- | --- |
| **Single Entry Point** | Data Plane (`:8080`) | Cloudflare Pingora `ProxyHttp` + per-method `matchit` radix router |
| **Parameter Validations** | Stage 4 (`M12-01`) | `request_processing.validation`: `required_headers`, `required_query`, tipe/regex/enum/min/max pada header/query/path, `body_allowed_content_types`, dan buffered JSON `body_required_fields` (RFC 7807 `400 parameter-validation-failed`) |
| **Whitelist Verification** | Stage 1 & Stage 3 (`M8-01`, `M12-01`) | `ip_allowlist` (IPv4/IPv6 CIDR pada Stage 1; `ip_denylist` tetap menang) & `allowed_ips` per route pada Stage 3 (`403 ip-not-allowed`) |
| **Authentication & Authorization** | Stage 3 (`M3-02`, `M8-01`, `M12-04`) | API Key (constant-time SHA-256 + multi-key grace period `api_key_entries`), HTTP Basic, IP CIDR, JWT (`RS256`/`ES256` + `JwksCache`), `required_scopes`/`required_claims`, OAuth2 RFC 7662 Token Introspection (lock-free TTL cache), `invalid_token_status` (`401`/`403`), serta built-in Control Plane `POST /api/v1/oauth/token` (`client_credentials`) & `GET /.well-known/jwks.json` |
| **Rate Limits** | Stage 1 & Stage 6 (`M4-02`, `M6-01`, `M7-01`) | Redis Lua Token Bucket (`global_rps_limit`, route `rate_limits`, monetization `plan_rate_limit_rpm` & `plan_monthly_quota`) -> `429` + `Retry-After` + `X-RateLimit-Remaining` |
| **Throttling (Slow Heavy Users)** | Stage 6 (`M12-02`) | `traffic_monitoring.throttling` via Redis Lua `THROTTLE_COUNTER_LUA`: memperlambat heavy caller secara progresif & non-blocking (`tokio::time::sleep`) dengan header `X-Throttle-Delay-Ms` |
| **Routing & Traffic Splitting** | Stage 5 (`M2-02`, `M7-02`, `M12-03`) | Straight-Through, Conditional (`HEADER`/`QUERY`/`JWT_CLAIM`), Canary %, dan `routing.traffic_split` multi-versi berbobot (`v1`/`v2`/`v3`) dengan sticky FNV-1a (`HEADER`/`CONSUMER`/`IP`) + header `X-Traffic-Split`, regex `path_rewrite`, `outbound_auth`, WebSocket pass-through |
| **Load Balancing** | Stage 5 (`M2-02`, `M12-03`) | `ROUND_ROBIN`, `WEIGHTED_ROUND_ROBIN`, dan true lock-free atomic `LEAST_CONN` (`UpstreamConnectionTracker` + RAII `InFlightGuard`) |
| **Service Discovery** | Stage 5 (`M12-03`) | `routing.service_discovery` (`DNS_A` periodik & `ACTIVE_HEALTH` HTTP probe) via background `ServiceDiscoveryService` + lock-free `ArcSwap` `ServiceDiscoveryRegistry` |
| **Request & Response Transformation** | Stage 4 & Stage 7 (`M4-01`, `M8-02`) | Header & query injection/stripping dengan Variable Framework (`${request.*}`, `${auth.*}`, `${system.*}`), auto CORS `OPTIONS` preflight, response `set_headers`/`strip_headers`, dan recursive JSON body PII masking |
| **Caching** | Stage 6 (`M4-02`, `M12-02`) | Redis GET Service Result Cache dengan `vary_headers` dalam cache key & `respect_cache_control` (`no-cache`/`no-store`/`private`) + header `X-Cache: HIT/MISS` |
| **Circuit Breakers, Timeouts & Retries** | Stage 5 (`M2-02`, `M7-03`) | Connect/read/write timeouts (`504`), idempotent exponential-backoff retries dengan failover, dan lock-free `CircuitBreakerRegistry` (`Closed` → `Open` → `HalfOpen`) |
| **Error Handling** | Stage 8 (`M3-03`, `M8-03`) | RFC 7807 (`application/problem+json`) + `X-Request-ID`, custom per-status templates (`custom_responses`), header sanitization, dan upstream 5xx masking |
| **Logging & Monitoring** | Telemetry & Infra (`M4-03`, `M6-03`, `M10-03`, `M10-04`, `M12-05`) | Structured JSON access log + PII masking, Redis analytics (`p50`/`p95`/`p99`, time-series), `GET /admin/status` + System Dashboard, Prometheus `/metrics` (`:9090`), serta container **Prometheus (`gw-prometheus`, `:9091`)** dan **Grafana (`gw-grafana`, `:3001`)** dengan dashboard 11 panel auto-provisioned |

### Perubahan Skema & Operasional (`M7–M12`)

- **PostgreSQL (14 Tabel):** Ditambahkan tabel `users` (autentikasi per-user salted `scrypt`, first-run `/setup`, lockout 5x `HTTP 423`, `/change-password`), kolom `applications.api_key_entries` (rotasi multi-key dengan *grace period*), dan kolom `config_snapshots.source_state_json` (mendukung *Snapshot Diff*, *1-Click Rollback*, *Cross-Env Promotion*, dan *Draft Discard*).
- **Kontrak `ConfigSnapshot` Backward-Compatible:** Seluruh field tambahan M7–M12 di `shared/schemas/config-snapshot.schema.json` bersifat opsional (`#[serde(default)]` di Rust dan `?` di TypeScript) agar tetap kompatibel dengan snapshot lama.
- **Unified Lifecycle (`./gateway.sh`):** Mengelola seluruh 7 container (`gw-postgres`, `gw-redis`, `gw-mock-upstream`, `gw-control-plane`, `gw-data-plane`, `gw-prometheus`, `gw-grafana`) dengan satu perintah (`./gateway.sh start|status|logs|stop|down`).
