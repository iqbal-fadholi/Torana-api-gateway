import type {
  AnalyticsSummaryState,
  ApiRecord,
  PolicyRecord,
  SnapshotRecord,
} from "@/components/types";

export interface OnboardingStepStatus {
  id: "register_api" | "apply_preset" | "publish_snapshot" | "test_playground";
  stepNumber: number;
  title: string;
  description: string;
  completed: boolean;
  actionLabel: string;
}

export interface OnboardingChecklistSummary {
  steps: OnboardingStepStatus[];
  completedCount: number;
  totalCount: number;
  allCompleted: boolean;
}

export function computeOnboardingChecklist(params: {
  apis: ApiRecord[];
  policies: PolicyRecord[];
  snapshots: SnapshotRecord[];
  analytics: AnalyticsSummaryState | null;
  playgroundTested?: boolean;
}): OnboardingChecklistSummary {
  const hasApi = params.apis.length > 0;
  const hasSecurityOrPresetPolicy = params.policies.some(
    (p) => p.enabled && (p.stage === 2 || p.stage === 3 || p.stage === 6)
  );
  const hasSnapshot = params.snapshots.length > 0;
  const hasTraffic =
    Boolean(params.playgroundTested) || (params.analytics?.totalRequests ?? 0) > 0;

  const steps: OnboardingStepStatus[] = [
    {
      id: "register_api",
      stepNumber: 1,
      title: "1. Daftarkan / Import API",
      description: "Create an API manually or import an OpenAPI 3.0 specification.",
      completed: hasApi,
      actionLabel: "Go to APIs",
    },
    {
      id: "apply_preset",
      stepNumber: 2,
      title: "2. Pilih Preset Keamanan",
      description: "Apply a 1-click Security Preset or configure Auth & Rate Limits.",
      completed: hasSecurityOrPresetPolicy,
      actionLabel: "Open Policy Designer",
    },
    {
      id: "publish_snapshot",
      stepNumber: 3,
      title: "3. Publish Snapshot",
      description: "Compile and push the signed ConfigSnapshot to Rust Data Plane.",
      completed: hasSnapshot,
      actionLabel: "Publish Now",
    },
    {
      id: "test_playground",
      stepNumber: 4,
      title: "4. Tes di Playground",
      description: "Send a live test request and inspect X-Request-ID & latency.",
      completed: hasTraffic,
      actionLabel: "Try It",
    },
  ];

  const completedCount = steps.filter((s) => s.completed).length;
  return {
    steps,
    completedCount,
    totalCount: steps.length,
    allCompleted: completedCount === steps.length,
  };
}

export interface RecipePolicySpec {
  stage: number;
  policyType: string;
  configJson: Record<string, unknown>;
}

export interface RecipePlaybook {
  id: string;
  title: string;
  audience: string;
  summary: string;
  flowSteps: string[];
  guideSteps: string[];
  enableMockOnFirstRoute?: boolean;
  policies: RecipePolicySpec[];
}

export const RECIPE_PLAYBOOKS: RecipePlaybook[] = [
  {
    id: "public-mobile-api",
    title: "Public Mobile API",
    audience: "Mobile & Public REST",
    summary:
      "HTTPS transport guard, API Key + JWT verification, IP burst rate limiting, GET caching, and hardened CORS headers.",
    flowSteps: ["Mobile App", "HTTPS + Auth", "RL + GET Cache", "Backend"],
    guideSteps: [
      "Enforce HTTPS (REJECT_403) at Stage 2.",
      "Require API Key or JWT via REGISTERED_APPS at Stage 3.",
      "Limit bursts (120 req/60s) and cache GET responses (30s) at Stage 6.",
      "Add security headers and strip Server/X-Powered-By at Stage 7.",
    ],
    policies: [
      {
        stage: 2,
        policyType: "TRANSPORT",
        configJson: { require_https: true, on_plain_http: "REJECT_403" },
      },
      {
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: {
          methods: ["API_KEY", "JWT"],
          lookup_mode: "REGISTERED_APPS",
          api_key_header: "x-api-key",
          jwks_uri: "https://auth.api.v1/keys",
          allowed_app_ids: [],
        },
      },
      {
        stage: 5,
        policyType: "ROUTING",
        configJson: {
          strategy: "STRAIGHT_THROUGH",
          connect_timeout_ms: 2000,
          read_timeout_ms: 5000,
          upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
        },
      },
      {
        stage: 6,
        policyType: "TRAFFIC_OPTIMIZATION",
        configJson: {
          rate_limits: [{ key_by: "IP", limit: 120, window_secs: 60 }],
          cache: { enabled: true, ttl_secs: 30 },
          log_invocation: { enabled: true, mask_fields: ["password", "token"] },
        },
      },
      {
        stage: 7,
        policyType: "RESPONSE_PROCESSING",
        configJson: {
          cors: { allow_origins: ["*"], allow_methods: ["GET", "POST", "OPTIONS"] },
          strip_headers: ["Server", "X-Powered-By"],
          set_headers: { "X-Content-Type-Options": "nosniff" },
        },
      },
    ],
  },
  {
    id: "partner-b2b-api",
    title: "Partner B2B Rate-Limited API",
    audience: "Enterprise B2B",
    summary:
      "Scoped JWT authorization, per-application SLA quota, response body PII masking, and custom RFC 7807 partner error messages.",
    flowSteps: ["Partner Client", "JWT Scope Check", "App SLA Quota", "PII Mask"],
    guideSteps: [
      "Enforce TLS/HTTPS at Stage 2.",
      "Verify partner JWT scope 'partner:read' at Stage 3.",
      "Apply per-application 60 RPM limit and log masking at Stage 6.",
      "Mask PII fields inside JSON response bodies at Stage 7.",
    ],
    policies: [
      {
        stage: 2,
        policyType: "TRANSPORT",
        configJson: { require_https: true, on_plain_http: "REJECT_403" },
      },
      {
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: {
          methods: ["JWT", "API_KEY"],
          lookup_mode: "REGISTERED_APPS",
          api_key_header: "x-api-key",
          required_scopes: ["partner:read"],
          allowed_app_ids: [],
        },
      },
      {
        stage: 5,
        policyType: "ROUTING",
        configJson: {
          strategy: "LOAD_BALANCER",
          algorithm: "WEIGHTED_ROUND_ROBIN",
          connect_timeout_ms: 2000,
          read_timeout_ms: 5000,
          upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
        },
      },
      {
        stage: 6,
        policyType: "MONITOR_SLA",
        configJson: {
          rate_limits: [{ key_by: "APPLICATION", limit: 60, window_secs: 60 }],
          log_invocation: { enabled: true, mask_fields: ["ssn", "card_number", "password"] },
        },
      },
      {
        stage: 7,
        policyType: "RESPONSE_PROCESSING",
        configJson: {
          strip_headers: ["Server", "X-Powered-By"],
          set_headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
          mask_response_body: true,
          mask_fields: ["ssn", "card_number", "password"],
        },
      },
      {
        stage: 8,
        policyType: "ERROR_HANDLING",
        configJson: {
          format: "RFC7807",
          hide_upstream_details: true,
          custom_responses: {
            "403": {
              title: "Partner Access Denied",
              detail: "Token is missing required B2B scope",
            },
          },
        },
      },
    ],
  },
  {
    id: "frontend-mock-sandbox",
    title: "Frontend Mock Sandbox",
    audience: "Frontend & QA",
    summary:
      "Unblock frontend and QA teams before backend endpoints are ready with automatic CORS preflight and Stage 4 request correlation.",
    flowSteps: ["Web Frontend", "CORS Preflight", "Mock Reply", "200 JSON"],
    guideSteps: [
      "Inject correlation headers at Stage 4.",
      "Enable Mock mode on the target route so Data Plane short-circuits safely.",
      "Allow local & staging browser origins via Stage 7 auto CORS preflight.",
    ],
    enableMockOnFirstRoute: true,
    policies: [
      {
        stage: 4,
        policyType: "REQUEST_PROCESSING",
        configJson: {
          set_headers: { "X-Mock-Sandbox": "true", "X-Request-ID": "${system.request_id}" },
          strip_headers: [],
        },
      },
      {
        stage: 5,
        policyType: "ROUTING",
        configJson: {
          strategy: "STRAIGHT_THROUGH",
          connect_timeout_ms: 1500,
          read_timeout_ms: 3000,
          upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
        },
      },
      {
        stage: 7,
        policyType: "RESPONSE_PROCESSING",
        configJson: {
          cors: {
            allow_origins: ["*"],
            allow_methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
          },
          strip_headers: ["Server", "X-Powered-By"],
        },
      },
    ],
  },
  {
    id: "zero-downtime-canary",
    title: "Zero-Downtime Canary Release",
    audience: "Platform & SRE",
    summary:
      "Route 10% of live traffic to a canary backend pool while protecting both pools with idempotent retries and circuit breakers.",
    flowSteps: ["Client Traffic", "Canary 90/10", "Retry + CB", "v1 / v2 Pool"],
    guideSteps: [
      "Authenticate requests via API Key at Stage 3.",
      "Split 10% canary traffic at Stage 5 using CONDITIONAL routing.",
      "Enable 2x exponential backoff retries and circuit breaker (threshold 5).",
    ],
    policies: [
      {
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: {
          methods: ["API_KEY"],
          lookup_mode: "DEFAULT_APP",
          api_key_header: "x-api-key",
          allowed_app_ids: [],
        },
      },
      {
        stage: 5,
        policyType: "ROUTING",
        configJson: {
          strategy: "CONDITIONAL",
          algorithm: "WEIGHTED_ROUND_ROBIN",
          connect_timeout_ms: 1500,
          read_timeout_ms: 4000,
          upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
          conditions: [
            {
              canary_percent: 10,
              upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
            },
          ],
          retry: { max_retries: 2, backoff_ms: 50, max_backoff_ms: 800 },
          circuit_breaker: {
            failure_threshold: 5,
            open_duration_ms: 15000,
            half_open_max_requests: 1,
          },
        },
      },
    ],
  },
];

export interface GlossaryEntry {
  term: string;
  category: string;
  summary: string;
  example?: string;
  relatedStage?: string;
}

export const GATEWAY_GLOSSARY: GlossaryEntry[] = [
  {
    term: "JWT",
    category: "Authentication",
    summary:
      "JSON Web Token — signed bearer token carrying identity claims (sub, iss, aud, exp, scope) verified at Stage 3 without DB lookups.",
    example: "Authorization: Bearer eyJhbGciOiJSUzI1NiIs...",
    relatedStage: "Stage 3",
  },
  {
    term: "JWKS",
    category: "Authentication",
    summary:
      "JSON Web Key Set — HTTPS endpoint publishing public RS256/ES256 keys cached lock-free in memory by the Rust Data Plane.",
    example: "https://auth.api.v1/.well-known/jwks.json",
    relatedStage: "Stage 3",
  },
  {
    term: "CIDR",
    category: "Network Security",
    summary:
      "Classless Inter-Domain Routing — IP range notation (e.g. 198.51.100.0/24) used for Stage 1 IP denylists and Stage 3 IP allowlists.",
    example: "10.20.0.0/16",
    relatedStage: "Stage 1 / Stage 3",
  },
  {
    term: "CORS Preflight",
    category: "Browser Security",
    summary:
      "Automatic OPTIONS check sent by browsers before cross-origin calls; handled directly by Stage 7 in Data Plane without hitting upstream.",
    example: "OPTIONS /v1/orders -> 204 Access-Control-Allow-Origin: *",
    relatedStage: "Stage 7",
  },
  {
    term: "RFC 7807",
    category: "Error Contract",
    summary:
      "Problem Details JSON standard (application/problem+json) with type, title, status, detail, and instance returned by Stage 8.",
    example: '{ "status": 429, "title": "Too Many Requests" }',
    relatedStage: "Stage 8",
  },
  {
    term: "Hot Reload",
    category: "Architecture",
    summary:
      "Zero-downtime config update via Redis Pub/Sub + SHA-256 checksum verification + lock-free ArcSwap store in <1 second.",
    example: "gateway:config:updated -> ArcSwap::store()",
    relatedStage: "Data Plane Sync",
  },
  {
    term: "Alias",
    category: "Portability",
    summary:
      "Environment-scoped placeholder (${alias.NAME}) encrypted with AES-256-GCM at rest and resolved per DEV/STAGING/PROD at compile time.",
    example: "${alias.PAYMENT_BACKEND_URL}",
    relatedStage: "Stage 5 / Compiler",
  },
  {
    term: "Token Bucket",
    category: "Traffic Control",
    summary:
      "Atomic Redis Lua rate-limiting algorithm that refills tokens smoothly and emits X-RateLimit-Remaining + Retry-After on HTTP 429.",
    example: "120 requests / 60s window",
    relatedStage: "Stage 6",
  },
  {
    term: "Scope Precedence",
    category: "Policy Compiler",
    summary:
      "Deterministic merge hierarchy resolving conflicting policies in strict order: GLOBAL > METHOD > RESOURCE > API.",
    example: "METHOD overrides API on a specific route",
    relatedStage: "Compiler",
  },
  {
    term: "Circuit Breaker",
    category: "Resilience",
    summary:
      "Passive health tracker that temporarily opens after N consecutive upstream 5xx/connect failures and probes recovery via half-open state.",
    example: "failure_threshold: 5, open_duration_ms: 15000",
    relatedStage: "Stage 5",
  },
  {
    term: "Parameter Validation",
    category: "Request Validation",
    summary:
      "Stage 4 edge contract check verifying required headers, query/path types, regexes, enums, Content-Types, and required JSON body fields (RFC 7807 400 on failure).",
    example: "required_headers: [X-Tenant-Id], body_required_fields: [amount]",
    relatedStage: "Stage 4",
  },
  {
    term: "Throttling",
    category: "Traffic Control",
    summary:
      "Progressive non-blocking traffic shaping that slows heavy callers down via Redis counters and X-Throttle-Delay-Ms before hard 429 rate limits trigger.",
    example: "soft_limit: 60, delay_ms: 100, max_delay_ms: 2000",
    relatedStage: "Stage 6",
  },
  {
    term: "Traffic Splitting",
    category: "Routing",
    summary:
      "Weighted multi-version routing (e.g. v1 80% / v2 20%) with optional deterministic sticky hashing by header, consumer, or IP and X-Traffic-Split response headers.",
    example: "v1 (80%) / v2 (20%) sticky_by: HEADER",
    relatedStage: "Stage 5",
  },
  {
    term: "Service Discovery",
    category: "Routing",
    summary:
      "Dynamic upstream resolution via DNS A/AAAA lookup or background active HTTP health checks updating a lock-free ArcSwap pool without blocking requests.",
    example: "mode: ACTIVE_HEALTH, health_check_path: /health",
    relatedStage: "Stage 5",
  },
  {
    term: "OAuth2 Client Credentials",
    category: "Authentication",
    summary:
      "Machine-to-machine token flow where a client exchanges client_id & client_secret at POST /api/v1/oauth/token for an RS256 JWT verified via /.well-known/jwks.json.",
    example: "POST /api/v1/oauth/token -> Bearer JWT",
    relatedStage: "Stage 3",
  },
];

export function filterGlossaryTerms(query: string): GlossaryEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return GATEWAY_GLOSSARY;
  return GATEWAY_GLOSSARY.filter(
    (entry) =>
      entry.term.toLowerCase().includes(q) ||
      entry.category.toLowerCase().includes(q) ||
      entry.summary.toLowerCase().includes(q) ||
      (entry.example?.toLowerCase().includes(q) ?? false)
  );
}
