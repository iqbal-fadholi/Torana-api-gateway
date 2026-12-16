import type { PolicyScopeType } from "@/components/types";

export interface StageFlowStep {
  label: string;
  detail: string;
}

export interface StagePolicyGuide {
  stage: number;
  title: string;
  whatDoesItDo: string;
  whenToUse: string;
  dataFlowSteps: StageFlowStep[];
  quickTip: string;
  commonPitfalls: string[];
  beforeAfter: {
    beforeLabel: string;
    beforeCode: string;
    afterLabel: string;
    afterCode: string;
  };
  safeExample: {
    label: string;
    recommendedScope: PolicyScopeType;
    configJson: Record<string, unknown>;
  };
}

export interface FieldHelpTooltip {
  key: string;
  title: string;
  summary: string;
  pitfall?: string;
  example?: string;
}

export const POLICY_STAGE_GUIDES: StagePolicyGuide[] = [
  {
    stage: 1,
    title: "Threat Protection",
    whatDoesItDo:
      "Blocks abusive traffic at the edge before route matching by enforcing payload size limits, JSON depth, global RPS caps, and IP denylists.",
    whenToUse:
      "Keep enabled on your API to protect every backend from oversized requests, JSON bombs, and blocked IPs.",
    dataFlowSteps: [
      { label: "Client Request", detail: "IP + Payload" },
      { label: "Edge Guard", detail: "RPS, Size & Denylist" },
      { label: "Next Stage", detail: "403 / 413 / 429 on fail" },
    ],
    quickTip:
      "Set global_rps_limit slightly above peak traffic so normal bursts pass while floods are stopped early.",
    commonPitfalls: [
      "Only enable trust_x_forwarded_for behind a trusted proxy or CDN so clients cannot spoof their IP.",
      "Too-low max_body_bytes breaks file upload or bulk batch endpoints.",
    ],
    beforeAfter: {
      beforeLabel: "Before (Unprotected)",
      beforeCode: '{\n  "max_body_bytes": null,\n  "global_rps_limit": null\n}',
      afterLabel: "After (Safe Edge Guard)",
      afterCode:
        '{\n  "trust_x_forwarded_for": true,\n  "max_body_bytes": 1048576,\n  "max_json_depth": 16,\n  "global_rps_limit": 5000\n}',
    },
    safeExample: {
      label: "Apply Safe Example",
      recommendedScope: "API",
      configJson: {
        trust_x_forwarded_for: true,
        max_body_bytes: 1048576,
        max_json_depth: 16,
        global_rps_limit: 5000,
        ip_denylist: [],
      },
    },
  },
  {
    stage: 2,
    title: "Transport",
    whatDoesItDo:
      "Enforces HTTPS encryption before credentials are inspected, using native TLS or a trusted X-Forwarded-Proto header.",
    whenToUse:
      "Enable in STAGING and PROD for any API handling API keys, tokens, or sensitive payloads.",
    dataFlowSteps: [
      { label: "Client HTTP/S", detail: "TLS or X-Proto" },
      { label: "Transport Check", detail: "Verify HTTPS" },
      { label: "Action", detail: "Allow / 403 / 308" },
    ],
    quickTip:
      "Use REJECT_403 for machine-to-machine REST APIs and REDIRECT_308 only for browser-facing traffic.",
    commonPitfalls: [
      "Enabling require_https behind a TLS-terminating proxy without trust_x_forwarded_for rejects valid HTTPS users.",
      "Many API clients do not safely replay headers or request bodies across 308 redirects.",
    ],
    beforeAfter: {
      beforeLabel: "Before (Plain HTTP Allowed)",
      beforeCode: '{\n  "require_https": false\n}',
      afterLabel: "After (HTTPS Enforced)",
      afterCode: '{\n  "require_https": true,\n  "on_plain_http": "REJECT_403"\n}',
    },
    safeExample: {
      label: "Apply Safe Example",
      recommendedScope: "API",
      configJson: {
        require_https: true,
        on_plain_http: "REJECT_403",
      },
    },
  },
  {
    stage: 3,
    title: "Identify & Authorize",
    whatDoesItDo:
      "Verifies caller identity (API Key, JWT, OAuth2, Basic, or IP allowlist) and checks scopes or claims before reaching your backend.",
    whenToUse:
      "Required for authenticated routes, per-app rate limits, monetization plans, or scope and claim checks.",
    dataFlowSteps: [
      { label: "Client", detail: "+ API Key / JWT" },
      { label: "Gateway Auth Check", detail: "Constant-time / JWKS" },
      { label: "Backend", detail: "X-Consumer-Id" },
    ],
    quickTip:
      "Use REGISTERED_APPS to restrict access to catalog-managed consumers, or GLOBAL_APPS to accept any active app.",
    commonPitfalls: [
      "Stage 6 Traffic Monitoring requires an active Stage 3 policy on the route or compilation fails.",
      "Leaving jwks_uri blank when JWT is enabled prevents signature verification.",
    ],
    beforeAfter: {
      beforeLabel: "Before (Incomplete)",
      beforeCode: '{\n  "auth": null\n}',
      afterLabel: "After (Configured)",
      afterCode:
        '{\n  "methods": ["API_KEY", "JWT"],\n  "lookup_mode": "REGISTERED_APPS",\n  "api_key_header": "x-api-key"\n}',
    },
    safeExample: {
      label: "Apply Safe Example",
      recommendedScope: "METHOD",
      configJson: {
        methods: ["API_KEY", "JWT"],
        lookup_mode: "REGISTERED_APPS",
        api_key_header: "X-API-Key",
        jwks_uri: "https://auth.api.v1/keys",
        allowed_app_ids: [],
      },
    },
  },
  {
    stage: 4,
    title: "Request Processing",
    whatDoesItDo:
      "Transforms request headers and query parameters before forwarding upstream — or returns a mock response directly.",
    whenToUse:
      "Use to inject correlation IDs (${system.request_id}), forward consumer identity (${auth.application_id}), or strip untrusted headers.",
    dataFlowSteps: [
      { label: "Auth Context", detail: "Request + Claims" },
      { label: "Header/Query Transform", detail: "${var} interpolation" },
      { label: "Clean Upstream Req", detail: "Or Mock Reply" },
    ],
    quickTip:
      "Strip untrusted caller headers (like X-Internal-User or Cookie) before setting trusted downstream headers.",
    commonPitfalls: [
      "Without stripping caller-supplied identity headers, clients can spoof fields that aren't overwritten.",
      "${auth.*} variables resolve to empty values on unauthenticated routes.",
    ],
    beforeAfter: {
      beforeLabel: "Before (Raw Headers)",
      beforeCode: '{\n  "set_headers": {},\n  "strip_headers": []\n}',
      afterLabel: "After (Correlated & Sanitized)",
      afterCode:
        '{\n  "set_headers": {\n    "X-Request-ID": "${system.request_id}",\n    "X-Consumer-Id": "${auth.application_id}"\n  },\n  "strip_headers": ["X-Internal-Secret"]\n}',
    },
    safeExample: {
      label: "Apply Safe Example",
      recommendedScope: "API",
      configJson: {
        set_headers: {
          "X-Gateway-Request-Id": "${system.request_id}",
          "X-Consumer-Id": "${auth.application_id}",
        },
        strip_headers: ["X-Internal-Secret"],
      },
    },
  },
  {
    stage: 5,
    title: "Routing",
    whatDoesItDo:
      "Selects the upstream backend, rewrites request paths, injects outbound credentials via ${alias.*}, and applies retries and circuit breakers.",
    whenToUse:
      "Every non-mocked route needs exactly one active Stage 5 Routing policy pointing to its backend pool.",
    dataFlowSteps: [
      { label: "Matched Route", detail: "Path + Conditions" },
      { label: "LB / Canary / Rewrite", detail: "Outbound Auth" },
      { label: "Upstream Pool", detail: "Retry & CB Guard" },
    ],
    quickTip:
      "Store backend URLs and tokens in ${alias.NAME} so policies promote cleanly across DEV, STAGING, and PROD.",
    commonPitfalls: [
      "More than one active Routing policy on the same route (e.g. API + METHOD both enabled) triggers a compiler conflict.",
      "Setting read_timeout_ms below upstream p99 latency causes avoidable 504 timeouts.",
    ],
    beforeAfter: {
      beforeLabel: "Before (Hardcoded Single Host)",
      beforeCode: '{\n  "upstreams": [{"url": "http://localhost:9000"}]\n}',
      afterLabel: "After (Resilient Pool)",
      afterCode:
        '{\n  "strategy": "LOAD_BALANCER",\n  "algorithm": "WEIGHTED_ROUND_ROBIN",\n  "connect_timeout_ms": 2000,\n  "read_timeout_ms": 5000,\n  "upstreams": [{"url": "http://127.0.0.1:9000", "weight": 1}]\n}',
    },
    safeExample: {
      label: "Apply Safe Example",
      recommendedScope: "METHOD",
      configJson: {
        strategy: "LOAD_BALANCER",
        algorithm: "WEIGHTED_ROUND_ROBIN",
        connect_timeout_ms: 2000,
        read_timeout_ms: 5000,
        strip_prefix: "",
        upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
        retry: { max_retries: 2, backoff_ms: 50, max_backoff_ms: 1000 },
        circuit_breaker: {
          failure_threshold: 5,
          open_duration_ms: 15000,
          half_open_max_requests: 1,
        },
      },
    },
  },
  {
    stage: 6,
    title: "Traffic Monitoring",
    whatDoesItDo:
      "Enforces Redis token-bucket rate limits, caches GET responses, and emits invocation analytics with PII masking.",
    whenToUse:
      "Enable to absorb traffic bursts, speed up read-heavy endpoints, and meter consumer quotas.",
    dataFlowSteps: [
      { label: "Authenticated Req", detail: "App / IP Key" },
      { label: "Redis Token Bucket", detail: "+ GET Cache" },
      { label: "Metered Upstream", detail: "429 + Retry-After" },
    ],
    quickTip:
      "Use key_by: APPLICATION for fair per-consumer quotas and key_by: IP to curb scraping bursts.",
    commonPitfalls: [
      "Requires Stage 3 Identify & Authorize to be active on the route or compilation fails.",
      "Caching user-specific GET responses under a shared key can leak data across users.",
    ],
    beforeAfter: {
      beforeLabel: "Before (Unlimited Burst)",
      beforeCode: '{\n  "rate_limits": [],\n  "cache": { "enabled": false }\n}',
      afterLabel: "After (Protected & Metered)",
      afterCode:
        '{\n  "rate_limits": [{"key_by": "APPLICATION", "limit": 120, "window_secs": 60}],\n  "cache": {"enabled": true, "ttl_secs": 30},\n  "log_invocation": {"enabled": true, "mask_fields": ["password", "token"]}\n}',
    },
    safeExample: {
      label: "Apply Safe Example",
      recommendedScope: "API",
      configJson: {
        rate_limits: [{ key_by: "APPLICATION", limit: 120, window_secs: 60 }],
        cache: { enabled: false, ttl_secs: 30 },
        log_invocation: { enabled: true, mask_fields: ["password", "token"] },
      },
    },
  },
  {
    stage: 7,
    title: "Response Processing",
    whatDoesItDo:
      "Applies CORS headers (handling OPTIONS preflight automatically), strips internal server headers, and masks PII in JSON responses.",
    whenToUse:
      "Enable for browser-called APIs (CORS) or to enforce security headers and response PII redaction.",
    dataFlowSteps: [
      { label: "Upstream Resp", detail: "Headers + JSON" },
      { label: "Response Filter", detail: "CORS + Strip + Mask" },
      { label: "Safe Client Resp", detail: "No Server Leak" },
    ],
    quickTip:
      "Always strip Server and X-Powered-By, and restrict CORS allow_origins to explicit domains in PROD.",
    commonPitfalls: [
      "Pairing allow_origins: ['*'] with credentials weakens browser security.",
      "Leaving upstream Server or X-Powered-By headers exposed aids fingerprinting.",
    ],
    beforeAfter: {
      beforeLabel: "Before (Leaky Headers)",
      beforeCode: '{\n  "strip_headers": []\n}',
      afterLabel: "After (Hardened CORS & Headers)",
      afterCode:
        '{\n  "cors": {"allow_origins": ["*"], "allow_methods": ["GET", "POST", "OPTIONS"]},\n  "strip_headers": ["Server", "X-Powered-By"],\n  "set_headers": {"X-Content-Type-Options": "nosniff"}\n}',
    },
    safeExample: {
      label: "Apply Safe Example",
      recommendedScope: "API",
      configJson: {
        cors: { allow_origins: ["*"], allow_methods: ["GET", "POST", "OPTIONS"] },
        strip_headers: ["Server", "X-Powered-By"],
        set_headers: {
          "X-Content-Type-Options": "nosniff",
        },
      },
    },
  },
  {
    stage: 8,
    title: "Error Handling",
    whatDoesItDo:
      "Normalizes gateway errors (401, 403, 404, 413, 429, 502, 504) into RFC 7807 application/problem+json with X-Request-ID.",
    whenToUse:
      "Keep enabled on your API for consistent error contracts without leaking stack traces or internal IPs.",
    dataFlowSteps: [
      { label: "Error Event", detail: "4xx / 5xx Fault" },
      { label: "RFC 7807 Mapper", detail: "Mask Stack + IPs" },
      { label: "Problem+JSON", detail: "+ X-Request-ID" },
    ],
    quickTip:
      "Keep hide_upstream_details: true in PROD and use custom_responses for consumer-friendly error titles.",
    commonPitfalls: [
      "Disabling hide_upstream_details in PROD can expose internal hostnames or raw backend errors.",
    ],
    beforeAfter: {
      beforeLabel: "Before (Raw 502 HTML/Text)",
      beforeCode: '502 Bad Gateway: connect ECONNREFUSED 10.0.4.12:8080',
      afterLabel: "After (RFC 7807 Problem+JSON)",
      afterCode:
        '{\n  "type": "https://gateway.internal/errors/bad-gateway",\n  "title": "Bad Gateway",\n  "status": 502,\n  "detail": "Upstream service unavailable",\n  "instance": "/v1/orders"\n}',
    },
    safeExample: {
      label: "Apply Safe Example",
      recommendedScope: "API",
      configJson: {
        format: "RFC7807",
        hide_upstream_details: true,
      },
    },
  },
];

export const FIELD_HELP_TOOLTIPS: Record<string, FieldHelpTooltip> = {
  trust_x_forwarded_for: {
    key: "trust_x_forwarded_for",
    title: "Trust X-Forwarded-For",
    summary:
      "Reads the client IP and protocol from X-Forwarded-For / X-Forwarded-Proto headers sent by an upstream CDN or reverse proxy.",
    pitfall: "Only enable when your gateway sits behind a trusted proxy that overwrites these headers.",
    example: "X-Forwarded-For: 203.0.113.10, 10.0.0.2",
  },
  max_body_bytes: {
    key: "max_body_bytes",
    title: "Max Body Bytes",
    summary: "Maximum allowed HTTP request body size in bytes before returning HTTP 413 Payload Too Large.",
    example: "1048576 (1 MiB)",
  },
  max_json_depth: {
    key: "max_json_depth",
    title: "Max JSON Depth",
    summary: "Rejects deeply nested JSON objects/arrays beyond this depth (HTTP 400) to prevent parser exhaustion.",
    example: "16",
  },
  global_rps_limit: {
    key: "global_rps_limit",
    title: "Global RPS Limit",
    summary: "Atomic Redis request-per-second ceiling across all routes before route lookup.",
    example: "5000",
  },
  ip_denylist: {
    key: "ip_denylist",
    title: "IP Denylist (CIDR)",
    summary: "Comma-separated IPv4/IPv6 addresses or CIDR blocks immediately rejected with HTTP 403.",
    example: "203.0.113.10, 198.51.100.0/24",
  },
  require_https: {
    key: "require_https",
    title: "Require HTTPS / TLS",
    summary: "Rejects or redirects plain HTTP requests unless TLS is active or X-Forwarded-Proto=https (when XFF is trusted).",
    pitfall: "Keep false for local plain-HTTP development unless testing behind TLS termination.",
  },
  on_plain_http: {
    key: "on_plain_http",
    title: "Plain HTTP Action",
    summary: "Choose REJECT_403 (recommended for APIs) or REDIRECT_308 (permanent HTTPS redirect).",
  },
  auth_methods: {
    key: "auth_methods",
    title: "Authorization Type",
    summary: "Authentication mechanisms accepted by Stage 3 (API Key, JWT via JWKS, OAuth2, HTTP Basic, or IP allowlist).",
  },
  api_key_header: {
    key: "api_key_header",
    title: "API Key Header",
    summary: "HTTP header name where consumers pass their gw_live_* key. Verified via SHA-256 constant-time check.",
    example: "x-api-key",
  },
  jwks_uri: {
    key: "jwks_uri",
    title: "JWT JWKS URL",
    summary: "JSON Web Key Set endpoint used to cache RS256/ES256 public keys in memory for JWT signature verification.",
    example: "https://auth.example.com/.well-known/jwks.json",
  },
  jwt_issuer: {
    key: "jwt_issuer",
    title: "JWT / OIDC Issuer (iss)",
    summary: "Optional expected iss claim value. When set, tokens issued by any other authority are rejected with HTTP 401.",
    example: "https://auth.example.com/",
  },
  jwt_audience: {
    key: "jwt_audience",
    title: "JWT / OIDC Audience (aud)",
    summary: "Optional expected aud claim value. Leave blank to skip audience verification.",
    example: "api://orders",
  },
  required_scopes: {
    key: "required_scopes",
    title: "Required Scopes",
    summary: "Comma-separated OAuth2/JWT scopes checked against the token's scope or scp claim. Missing scopes return HTTP 403 insufficient-scope.",
    example: "orders:read, orders:write",
  },
  required_claims: {
    key: "required_claims",
    title: "Required Token Claims",
    summary: "Expected key-value pairs matched against decoded JWT claims (supports nested dot-paths like org.tier). Mismatches return HTTP 403.",
    example: "org.tier = enterprise",
  },
  basic_users: {
    key: "basic_users",
    title: "HTTP Basic Auth Users",
    summary: "Map of allowed usernames to SHA-256 password hashes (sha256:<64 hex>) or ${alias.NAME}, verified in constant time.",
    pitfall: "Never store plaintext passwords; use the Hash button or reference a secret ${alias.*} holding the sha256 digest.",
    example: "svc_billing -> sha256:...",
  },
  allowed_ips: {
    key: "allowed_ips",
    title: "Allowed Client IPs / CIDRs",
    summary: "Comma-separated IPv4/IPv6 addresses or CIDR ranges permitted to access this route. Non-matching clients receive HTTP 403 ip-not-allowed.",
    pitfall: "When sitting behind a load balancer/CDN, enable Trust X-Forwarded-For in Stage 1 so the real client IP is evaluated.",
    example: "10.0.0.0/8, 192.168.1.50",
  },
  lookup_mode: {
    key: "lookup_mode",
    title: "Lookup Mode",
    summary:
      "REGISTERED_APPS validates against registered consumers; GLOBAL_APPS allows any valid active app; DEFAULT_APP maps anonymous/shared access.",
  },
  allowed_app_ids: {
    key: "allowed_app_ids",
    title: "Allowed App IDs",
    summary: "Optional allowlist restricting this route to specific consumer Application IDs when lookup_mode is REGISTERED_APPS.",
  },
  set_headers: {
    key: "set_headers",
    title: "Set Request Headers",
    summary: "Injects or overwrites upstream request headers. Supports ${system.request_id}, ${auth.application_id}, and ${request.*}.",
  },
  strip_headers: {
    key: "strip_headers",
    title: "Strip Request Headers",
    summary: "Removes listed headers from incoming requests before forwarding to your backend service.",
  },
  routing_strategy: {
    key: "routing_strategy",
    title: "Routing Strategy",
    summary:
      "STRAIGHT_THROUGH forwards to primary upstream; LOAD_BALANCER distributes across pool; CONDITIONAL/DYNAMIC route by rules or canary %.",
  },
  strip_prefix: {
    key: "strip_prefix",
    title: "Strip Prefix",
    summary: "Removes a leading path prefix before sending the request upstream (e.g., /v1/orders/42 with strip /v1 -> /orders/42).",
    example: "/v1",
  },
  upstreams: {
    key: "upstreams",
    title: "Upstreams Pool",
    summary: "Target backend URLs and relative weights. Use ${alias.NAME} for environment-portable hosts.",
    example: "http://127.0.0.1:9000",
  },
  rate_limits: {
    key: "rate_limits",
    title: "Token Bucket Rate Limit",
    summary: "Atomic Redis Lua limiter counting requests per APPLICATION, IP, or GLOBAL over window_secs.",
  },
  cache: {
    key: "cache",
    title: "Service Result Cache",
    summary: "Caches HTTP 200 GET responses in Redis for ttl_secs, returning X-Cache: HIT without calling upstream.",
  },
  cors: {
    key: "cors",
    title: "CORS Allow Origins & Methods",
    summary: "Automatically handles browser OPTIONS preflight requests in Data Plane and adds Access-Control-* headers.",
  },
  hide_upstream_details: {
    key: "hide_upstream_details",
    title: "Hide Upstream Details",
    summary: "Masks backend stack traces, internal IPs, and hostnames inside RFC 7807 error responses.",
  },
  scope_precedence: {
    key: "scope_precedence",
    title: "Scope Precedence Waterfall",
    summary: "Each API defines its own default policy flow, and individual routes can override specific stages (Route Override > API Default).",
  },
  api_base_path: {
    key: "api_base_path",
    title: "API Base Path",
    summary: "Root URL prefix for all routes belonging to this API (must start with /).",
    example: "/v1/orders",
  },
  alias_syntax: {
    key: "alias_syntax",
    title: "Environment Alias (${alias.NAME})",
    summary:
      "Placeholder substituted at compile time per environment (DEV, STAGING, PROD) so policies stay portable across environments.",
    example: "${alias.BACKEND_BASE_URL}",
  },
  alias_secret: {
    key: "alias_secret",
    title: "Mask & Encrypt Secret Alias",
    summary: "Encrypts the value at rest with AES-256-GCM and masks it in API responses and GitOps exports.",
  },
  api_key_grace: {
    key: "api_key_grace",
    title: "Zero-Downtime Key Rotation Grace Period",
    summary: "Keeps the retiring API key valid until expires_at so mobile/partner clients can migrate without outages.",
  },
  plan_rate_limit_rpm: {
    key: "plan_rate_limit_rpm",
    title: "Plan Rate Limit (RPM)",
    summary: "Requests-per-minute limit synced into ConfigSnapshot.applications for subscribed consumers.",
  },
  plan_monthly_quota: {
    key: "plan_monthly_quota",
    title: "Plan Monthly Quota",
    summary: "Total monthly request allowance tracked in Redis per subscribed application.",
  },
  ip_allowlist: {
    key: "ip_allowlist",
    title: "IP Whitelist / Allowlist",
    summary:
      "When non-empty, only client IPs matching these exact IPs or CIDR ranges are allowed through Stage 1 (others receive RFC 7807 HTTP 403).",
    pitfall: "IP Denylist still takes precedence if an IP appears in both lists.",
    example: "10.0.0.0/8, 192.168.1.50",
  },
  request_validation: {
    key: "request_validation",
    title: "Parameter & Payload Validation",
    summary:
      "Validates required headers, query parameters, path/header/query types/regex/enums, allowed Content-Types, and required JSON body fields before hitting upstream (HTTP 400 RFC 7807 on failure).",
    example: "required_headers: [\"X-Tenant-Id\"], body_required_fields: [\"amount\", \"customer.email\"]",
  },
  throttling: {
    key: "throttling",
    title: "Adaptive Throttling",
    summary:
      "Slows heavy callers down progressively (non-blocking async delay + X-Throttle-Delay-Ms header) once requests exceed soft_limit in window_secs, before hard 429 rate limits kick in.",
    example: "soft_limit: 60, delay_ms: 100, max_delay_ms: 2000",
  },
  traffic_split: {
    key: "traffic_split",
    title: "Weighted Traffic Splitting",
    summary:
      "Divides calls across multiple service versions (e.g. v1 80% / v2 20%) with optional deterministic sticky routing by header, consumer, or client IP, returning X-Traffic-Split.",
  },
  service_discovery: {
    key: "service_discovery",
    title: "Service Discovery & Active Health Check",
    summary:
      "Dynamically discovers upstream endpoints via DNS A/AAAA resolution or actively probes HTTP health endpoints in a background loop without blocking the hot path.",
  },
  introspection_uri: {
    key: "introspection_uri",
    title: "OAuth2 Token Introspection (RFC 7662)",
    summary:
      "Validates opaque OAuth2 Bearer tokens against an Identity Provider introspection endpoint with a lock-free in-memory TTL cache. Built-in Control Plane JWKS is also available at /.well-known/jwks.json.",
  },
};

export function getStageGuide(stage: number): StagePolicyGuide {
  return POLICY_STAGE_GUIDES.find((g) => g.stage === stage) ?? POLICY_STAGE_GUIDES[2];
}
