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
      "Blocks abusive traffic at the edge before route lookup — enforcing max body size, JSON nesting depth, global RPS caps, and IP denylists.",
    whenToUse:
      "Always keep enabled globally to protect backend services from oversized payloads, JSON bombs, and known bad IPs.",
    dataFlowSteps: [
      { label: "Client Request", detail: "IP + Payload" },
      { label: "Edge Guard", detail: "RPS, Size & Denylist" },
      { label: "Next Stage", detail: "403 / 413 / 429 on fail" },
    ],
    quickTip:
      "Set global_rps_limit slightly above your combined peak traffic so spikes are absorbed safely without tripping normal users.",
    commonPitfalls: [
      "Enabling trust_x_forwarded_for without a trusted reverse proxy/CDN in front allows clients to spoof X-Forwarded-For.",
      "Setting max_body_bytes too low breaks file-upload or bulk batch endpoints.",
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
      recommendedScope: "GLOBAL",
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
      "Ensures clients communicate over encrypted HTTPS (or trusted X-Forwarded-Proto: https) before credentials are evaluated.",
    whenToUse:
      "Enable require_https in STAGING and PROD for any public or partner API handling tokens, API keys, or sensitive data.",
    dataFlowSteps: [
      { label: "Client HTTP/S", detail: "TLS or X-Proto" },
      { label: "Transport Check", detail: "Verify HTTPS" },
      { label: "Action", detail: "Allow / 403 / 308" },
    ],
    quickTip:
      "Use REJECT_403 for machine-to-machine REST APIs (prevents clients accidentally downgrading POSTs), and REDIRECT_308 for browser traffic.",
    commonPitfalls: [
      "Enabling require_https behind an HTTP-only load balancer without trust_x_forwarded_for=true will reject valid HTTPS users.",
      "Using 308 redirect on non-idempotent API clients that do not resend headers safely.",
    ],
    beforeAfter: {
      beforeLabel: "Before (Plain HTTP Allowed)",
      beforeCode: '{\n  "require_https": false\n}',
      afterLabel: "After (HTTPS Enforced)",
      afterCode: '{\n  "require_https": true,\n  "on_plain_http": "REJECT_403"\n}',
    },
    safeExample: {
      label: "Apply Safe Example",
      recommendedScope: "GLOBAL",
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
      "Verifies who is calling your API and checks their permissions before they can access backend services.",
    whenToUse:
      "Required whenever you want authenticated consumers, per-app rate limits, monetization plans, or JWT scope/claim enforcement.",
    dataFlowSteps: [
      { label: "Client", detail: "+ API Key / JWT" },
      { label: "Gateway Auth Check", detail: "Constant-time / JWKS" },
      { label: "Backend", detail: "X-Consumer-Id" },
    ],
    quickTip:
      "Use REGISTERED_APPS when client identity needs validation against an internal catalog. Use GLOBAL_APPS for open or rate-limited tier access without identity registration.",
    commonPitfalls: [
      "Turning on Stage 6 Traffic Monitoring rate limits without an active Stage 3 Auth policy causes a compiler conflict.",
      "Leaving jwks_uri empty when JWT is selected prevents signature verification.",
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
      "Modifies incoming headers and query parameters before forwarding to upstream — or returns an instant API Mock payload without calling the backend.",
    whenToUse:
      "Use to inject correlation IDs (${system.request_id}), forward consumer identity (${auth.application_id}), or strip untrusted client headers.",
    dataFlowSteps: [
      { label: "Auth Context", detail: "Request + Claims" },
      { label: "Header/Query Transform", detail: "${var} interpolation" },
      { label: "Clean Upstream Req", detail: "Or Mock Reply" },
    ],
    quickTip:
      "Strip internal headers like X-Internal-User or Cookie from untrusted callers before setting trusted X-Consumer-Id values from ${auth.application_id}.",
    commonPitfalls: [
      "Forgetting to strip client-supplied identity headers lets callers spoof downstream headers if set_headers does not overwrite them.",
      "Using ${auth.*} variables on unauthenticated routes resolves to empty values.",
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
      "Selects the backend upstream target, rewrites URL paths, injects outbound credentials via ${alias.*}, and applies retries & circuit breakers.",
    whenToUse:
      "Every non-mocked route needs exactly one active Stage 5 Routing policy pointing to its backend service or load-balanced pool.",
    dataFlowSteps: [
      { label: "Matched Route", detail: "Path + Conditions" },
      { label: "LB / Canary / Rewrite", detail: "Outbound Auth" },
      { label: "Upstream Pool", detail: "Retry & CB Guard" },
    ],
    quickTip:
      "Reference upstream URLs and outbound tokens via ${alias.BACKEND_URL} so DEV, STAGING, and PROD promote cleanly without editing policies.",
    commonPitfalls: [
      "Having 2 active Routing policies on the same route (e.g., API + METHOD both enabled) triggers a compiler conflict.",
      "Setting read_timeout_ms lower than upstream p99 latency causes spurious 504 Gateway Timeout errors.",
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
      "Enforces atomic Redis Token Bucket rate limits, caches idempotent GET responses, and emits structured invocation analytics with PII masking.",
    whenToUse:
      "Enable to protect backends from burst traffic, speed up read-heavy endpoints with short TTL caching, and track consumer quota usage.",
    dataFlowSteps: [
      { label: "Authenticated Req", detail: "App / IP Key" },
      { label: "Redis Token Bucket", detail: "+ GET Cache" },
      { label: "Metered Upstream", detail: "429 + Retry-After" },
    ],
    quickTip:
      "Use key_by: APPLICATION for fair per-consumer quotas and key_by: IP to stop unauthenticated scraping bursts.",
    commonPitfalls: [
      "Enabling Stage 6 without Stage 3 Identify & Authorize fails policy compilation (conflict).",
      "Caching authenticated user-specific GET responses with shared cache keys leaks data across users.",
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
      "Applies CORS headers (and handles OPTIONS preflight automatically), strips leaky server headers, injects security headers, and masks PII in JSON responses.",
    whenToUse:
      "Enable whenever browser apps call your API (CORS) or when strict security headers and response PII redaction are required.",
    dataFlowSteps: [
      { label: "Upstream Resp", detail: "Headers + JSON" },
      { label: "Response Filter", detail: "CORS + Strip + Mask" },
      { label: "Safe Client Resp", detail: "No Server Leak" },
    ],
    quickTip:
      "Always keep Server and X-Powered-By in strip_headers and restrict CORS allow_origins to explicit domains in PROD.",
    commonPitfalls: [
      "Using allow_origins: ['*'] together with credentials exposes sensitive browser APIs.",
      "Removing Server or X-Powered-By strips reduces fingerprinting resistance.",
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
      recommendedScope: "GLOBAL",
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
      "Standardizes all gateway errors (401, 403, 404, 413, 429, 502, 504) into RFC 7807 application/problem+json with X-Request-ID and zero internal leakage.",
    whenToUse:
      "Keep enabled globally so consumers get predictable machine-readable error contracts and internal stack traces or IPs are never exposed.",
    dataFlowSteps: [
      { label: "Error Event", detail: "4xx / 5xx Fault" },
      { label: "RFC 7807 Mapper", detail: "Mask Stack + IPs" },
      { label: "Problem+JSON", detail: "+ X-Request-ID" },
    ],
    quickTip:
      "Keep hide_upstream_details: true in production; use custom_responses to provide developer-friendly titles per status code.",
    commonPitfalls: [
      "Disabling hide_upstream_details in PROD can leak internal hostnames or backend error strings.",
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
      recommendedScope: "GLOBAL",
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
    summary: "When multiple policies match a route, conflicts resolve in strict order: GLOBAL > METHOD > RESOURCE > API.",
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
};

export function getStageGuide(stage: number): StagePolicyGuide {
  return POLICY_STAGE_GUIDES.find((g) => g.stage === stage) ?? POLICY_STAGE_GUIDES[2];
}
