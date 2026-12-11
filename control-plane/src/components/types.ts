import type { ConfigSnapshot } from "@/compiler/types";

export type EnvName = "DEV" | "STAGING" | "PROD";

export const DEFAULT_UPSTREAM_URL = (
  process.env.NEXT_PUBLIC_DEFAULT_UPSTREAM_URL?.trim() || "http://127.0.0.1:9000"
).replace(/\/$/, "");

export type NavSection =
  | "dashboard"
  | "apis"
  | "policies"
  | "playbooks"
  | "templates"
  | "aliases"
  | "consumers"
  | "analytics"
  | "settings";

export type PolicyScopeType = "GLOBAL" | "API" | "RESOURCE" | "METHOD";

export interface ApiRecord {
  id: string;
  name: string;
  slug: string;
  version: string;
  protocol: string;
  basePath: string;
  status: string;
}

export interface RouteRecord {
  id: string;
  apiId: string;
  method: string;
  pathPattern: string;
  mockEnabled: boolean;
  mockResponseJson?: {
    status_code?: number;
    headers?: Record<string, string>;
    body?: unknown;
    rules?: Array<{
      match?: {
        source: "HEADER" | "QUERY" | "JWT_CLAIM";
        key: string;
        operator?: "EQUALS" | "PREFIX" | "REGEX" | "EXISTS";
        value?: string;
      };
      status_code?: number;
      headers?: Record<string, string>;
      body?: unknown;
    }>;
  } | null;
}

export interface PolicyRecord {
  id: string;
  scopeType: PolicyScopeType;
  scopeId: string | null;
  stage: number;
  policyType: string;
  configJson: Record<string, unknown>;
  enabled: boolean;
  priority: number;
}

export interface PolicyTemplateRecord {
  id: string;
  name: string;
  description: string;
  policiesJson: Array<{
    stage: number;
    policy_type: string;
    config_json: Record<string, unknown>;
    enabled?: boolean;
  }>;
  createdAt?: string;
}

export interface ApiKeyEntryRecord {
  id: string;
  hash: string;
  createdAt: string;
  expiresAt: string | null;
}

export interface ApplicationRecord {
  id: string;
  name: string;
  status: string;
  apiKeyHash: string;
  apiKeyEntries?: ApiKeyEntryRecord[];
}

export interface UserProfileRecord {
  id: string;
  username: string;
  email: string;
  displayName: string;
  status: string;
  mustChangePassword: boolean;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ManagedUserRecord extends UserProfileRecord {
  teamIds: string[];
  teams: Array<{ id: string; name: string; privileges: string[] }>;
}

export interface SessionInfoState {
  authenticated: boolean;
  mode: string;
  actor: string | null;
  user?: UserProfileRecord | null;
  teamId?: string | null;
  privileges: string[];
  mustChangePassword?: boolean;
  setupRequired?: boolean;
  devActorSwitcherEnabled: boolean;
}

export interface AliasRecord {
  id: string;
  env: EnvName;
  name: string;
  value: string;
  isSecret: boolean;
}

export interface PackageRecord {
  id: string;
  name: string;
  description: string;
  apiIds: string[];
  status: string;
}

export interface PlanRecord {
  id: string;
  packageId: string;
  name: string;
  rateLimitRpm: number;
  monthlyQuota: number;
  priceMonthlyCents: number;
  status: string;
}

export interface SubscriptionRecord {
  id: string;
  applicationId: string;
  planId: string;
  status: string;
}

export interface TeamRecord {
  id: string;
  name: string;
  privileges: string[];
  members: string[];
}

export interface AnalyticsSummaryState {
  totalRequests: number;
  count4xx: number;
  count5xx: number;
  errorRate4xxPct: number;
  errorRate5xxPct: number;
  latencyPercentiles: { p50Ms: number; p95Ms: number; p99Ms: number; avgMs: number };
  topApis: Array<{
    apiId: string;
    apiName: string;
    requestCount: number;
    count4xx: number;
    count5xx: number;
    errorRatePct: number;
    avgLatencyMs: number;
  }>;
  consumerQuotas: Array<{
    applicationId: string;
    applicationName: string;
    usedMonthlyQuota: number;
    planMonthlyQuota: number | null;
    utilizationPct: number | null;
  }>;
  recentTraces?: Array<{
    api_id: string;
    route_id: string;
    consumer_id: string;
    method: string;
    path: string;
    status: number;
    latency_ms: number;
    timestamp_ms: number;
  }>;
  timeSeries?: Array<{
    bucketStartMs: number;
    label: string;
    requestCount: number;
    count4xx: number;
    count5xx: number;
    errorRatePct: number;
    p95LatencyMs: number;
  }>;
  availableConsumers?: string[];
  filteredBy?: {
    apiId: string | null;
    consumerId: string | null;
  };
}

export interface SnapshotRecord {
  version: number;
  checksumSha256: string;
  publishedBy: string;
  createdAt: string;
  payloadJson: Record<string, unknown>;
}

export interface AuditLogRecord {
  id: string;
  actor: string;
  action: string;
  resourceType: string;
  resourceId: string;
  createdAt: string;
}

export interface SystemHealthState {
  checkedAt: string;
  dataPlane: {
    status: "ONLINE" | "OFFLINE";
    adminUrl: string;
    configVersion: number | null;
    routesLoaded: number | null;
    uptimeSecs: number | null;
    rssMb: number | null;
    cpuUsagePct?: number | null;
    memoryUsedMb?: number | null;
    memoryTotalMb?: number | null;
    redisConnected?: boolean | null;
    upstreamHealthy?: number | null;
    upstreamTotal?: number | null;
    requestsTotal: number;
    upstreamErrorsTotal: number;
    cacheHitsTotal: number;
  };
  redis: {
    status: "CONNECTED" | "DISCONNECTED";
    latencyMs: number | null;
    error?: string;
  };
  postgres: {
    status: "CONNECTED" | "DISCONNECTED";
    latencyMs: number | null;
    error?: string;
  };
  snapshotSync?: {
    status: "IN_SYNC" | "OUT_OF_SYNC" | "NO_SNAPSHOT" | "UNKNOWN";
    latestPublishedVersion: number | null;
    dataPlaneVersion: number | null;
  };
  resources: {
    cpuUsagePct: number;
    ramUsedGb: number;
    ramTotalGb: number;
    ramUsagePct: number;
    processRssMb?: number | null;
    activeRoutes: number;
    upstreamHealthyCount: number;
    upstreamTotalCount: number;
  };
  trafficSummary?: {
    totalRequests: number;
    p95LatencyMs: number;
    errorRatePct: number;
  };
  recentActivities?: AuditLogRecord[];
}

export type DesignerTarget =
  | { kind: "GLOBAL" }
  | { kind: "API"; apiId: string }
  | { kind: "ROUTE"; routeId: string };

export interface PreviewResult {
  valid: boolean;
  snapshot?: ConfigSnapshot;
  errors: string[];
}

export interface StageDefinition {
  stage: number;
  name: string;
  description: string;
  policyType: string;
  defaultScope: PolicyScopeType;
  defaultConfig: Record<string, unknown>;
}

export const STAGE_DEFINITIONS: StageDefinition[] = [
  {
    stage: 1,
    name: "Threat Protection",
    description: "Protect incoming traffic against oversized payloads, deep JSON, and denied IPs.",
    policyType: "THREAT_PROTECTION",
    defaultScope: "GLOBAL",
    defaultConfig: {
      trust_x_forwarded_for: true,
      max_body_bytes: 1048576,
      max_json_depth: 16,
      global_rps_limit: 5000,
      ip_denylist: [],
    },
  },
  {
    stage: 2,
    name: "Transport",
    description: "Enforce TLS transport security requirements for incoming client requests.",
    policyType: "TRANSPORT",
    defaultScope: "GLOBAL",
    defaultConfig: {
      require_https: false,
      on_plain_http: "REJECT_403",
    },
  },
  {
    stage: 3,
    name: "Identify & Authorize",
    description: "Define execution stages and middleware for incoming consumer authentication.",
    policyType: "IDENTIFY_AND_AUTHORIZE",
    defaultScope: "METHOD",
    defaultConfig: {
      methods: ["JWT", "API_KEY"],
      lookup_mode: "REGISTERED_APPS",
      api_key_header: "x-api-key",
      jwks_uri: "https://auth.api.v1/keys",
      jwt_issuer: "",
      jwt_audience: "",
      allowed_app_ids: [],
      enforce_rate_limits_on_failure: false,
      cache_verified_tokens: true,
    },
  },
  {
    stage: 4,
    name: "Request Processing",
    description: "Inject or strip upstream request headers using variable expressions.",
    policyType: "REQUEST_PROCESSING",
    defaultScope: "API",
    defaultConfig: {
      set_headers: { "X-Gateway-Request-Id": "${system.request_id}" },
      strip_headers: [],
    },
  },
  {
    stage: 5,
    name: "Routing",
    description: "Configure upstream targets, load balancing algorithm, and timeouts.",
    policyType: "ROUTING",
    defaultScope: "METHOD",
    defaultConfig: {
      strategy: "STRAIGHT_THROUGH",
      algorithm: "WEIGHTED_ROUND_ROBIN",
      connect_timeout_ms: 2000,
      read_timeout_ms: 5000,
      strip_prefix: "",
      upstreams: [{ url: DEFAULT_UPSTREAM_URL, weight: 1 }],
    },
  },
  {
    stage: 6,
    name: "Traffic Monitoring",
    description: "Configure distributed Redis rate limits, response caching, and invocation logs.",
    policyType: "TRAFFIC_MONITORING",
    defaultScope: "API",
    defaultConfig: {
      rate_limits: [{ key_by: "APPLICATION", limit: 120, window_secs: 60 }],
      cache: { enabled: false, ttl_secs: 30 },
      log_invocation: { enabled: true, mask_fields: ["authorization", "password"] },
    },
  },
  {
    stage: 7,
    name: "Response Processing",
    description: "Apply CORS policies and strip sensitive internal upstream headers.",
    policyType: "RESPONSE_PROCESSING",
    defaultScope: "GLOBAL",
    defaultConfig: {
      cors: { allow_origins: ["*"], allow_methods: ["GET", "POST", "PUT", "DELETE"] },
      strip_headers: ["Server", "X-Powered-By"],
    },
  },
  {
    stage: 8,
    name: "Error Handling",
    description: "Normalize gateway errors into RFC 7807 Problem Details without leaking internals.",
    policyType: "ERROR_HANDLING",
    defaultScope: "GLOBAL",
    defaultConfig: {
      format: "RFC7807",
      hide_upstream_details: true,
    },
  },
];
