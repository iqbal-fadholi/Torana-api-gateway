import crypto from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { ApiProtocol, ConfigSnapshot, HttpMethod, RouteSpec } from "./types";
import {
  aliases,
  apis,
  applications,
  configSnapshots,
  ensureDatabaseSchema,
  getDb,
  plans,
  policies,
  routes,
  subscriptions,
} from "@/db";
import { decryptAliasValue } from "@/lib/crypto";
import { recordAuditLog } from "@/lib/api-helpers";
import { publishConfigUpdated } from "@/lib/redis";

export type AliasEnv = "DEV" | "STAGING" | "PROD";

export interface CompilerApiInput {
  id: string;
  basePath: string;
  status: string;
  protocol?: string;
}

export interface CompilerRouteInput {
  id: string;
  apiId: string;
  method: string;
  pathPattern: string;
  mockEnabled: boolean;
  mockResponseJson: {
    status_code?: number;
    headers?: Record<string, string>;
    body?: unknown;
    rules?: RouteSpec["mock"]["rules"];
  } | null;
}

export interface CompilerPolicyInput {
  id: string;
  scopeType: "GLOBAL" | "API" | "RESOURCE" | "METHOD";
  scopeId: string | null;
  stage: number;
  policyType: string;
  configJson: Record<string, unknown>;
  enabled: boolean;
  priority: number;
}

export interface CompilerAliasInput {
  env: string;
  name: string;
  value: string;
}

export interface CompilerApplicationInput {
  id: string;
  apiKeyHash: string | null;
  apiKeyEntries?: Array<{
    id?: string;
    hash: string;
    expiresAt?: string | null;
  }>;
  status: string;
  planRateLimitRpm?: number;
  planMonthlyQuota?: number;
}

export class PolicyCompileError extends Error {
  public readonly errors: string[];

  constructor(errors: string[]) {
    super(errors.join("; "));
    this.name = "PolicyCompileError";
    this.errors = errors;
  }
}

const SCOPE_RANK: Record<CompilerPolicyInput["scopeType"], number> = {
  API: 1,
  RESOURCE: 2,
  METHOD: 3,
  GLOBAL: 4,
};

function isPolicyMatchingRoute(
  policy: CompilerPolicyInput,
  route: CompilerRouteInput
): boolean {
  if (!policy.enabled) return false;
  switch (policy.scopeType) {
    case "GLOBAL":
      return policy.scopeId === null || policy.scopeId === "";
    case "API":
      return policy.scopeId === route.apiId;
    case "RESOURCE":
      return (
        policy.scopeId === `${route.apiId}:${route.pathPattern}` ||
        policy.scopeId === route.pathPattern
      );
    case "METHOD":
      return (
        policy.scopeId === route.id ||
        policy.scopeId === `${route.method.toUpperCase()}:${route.pathPattern}`
      );
  }
}

function sortPoliciesLowToHigh(list: CompilerPolicyInput[]): CompilerPolicyInput[] {
  return [...list].sort((a, b) => {
    const scopeDiff = SCOPE_RANK[a.scopeType] - SCOPE_RANK[b.scopeType];
    if (scopeDiff !== 0) return scopeDiff;
    return a.priority - b.priority;
  });
}

export function extractReferencedAliasesInValue(
  value: unknown,
  out: Set<string> = new Set<string>()
): Set<string> {
  if (typeof value === "string") {
    const regex = /\$\{alias\.([A-Za-z0-9_]+)\}/g;
    let match: RegExpExecArray | null = regex.exec(value);
    while (match) {
      out.add(match[1]);
      match = regex.exec(value);
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      extractReferencedAliasesInValue(item, out);
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      extractReferencedAliasesInValue(v, out);
    }
  }
  return out;
}

function substituteAliasesInValue(
  value: unknown,
  aliasMap: Map<string, string>,
  env: string,
  errors: string[]
): unknown {
  if (typeof value === "string") {
    return value.replace(/\$\{alias\.([A-Za-z0-9_]+)\}/g, (_match, name: string) => {
      const resolved = aliasMap.get(name);
      if (resolved === undefined) {
        errors.push(`Missing alias '${name}' for environment '${env}'`);
        return "";
      }
      return resolved;
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => substituteAliasesInValue(item, aliasMap, env, errors));
  }
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      result[k] = substituteAliasesInValue(v, aliasMap, env, errors);
    }
    return result;
  }
  return value;
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson);
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const val = obj[key];
      if (val !== undefined) {
        sorted[key] = canonicalizeJson(val);
      }
    }
    return sorted;
  }
  return value;
}

export function computeSnapshotChecksum(snapshot: ConfigSnapshot): string {
  const withEmptyChecksum: Record<string, unknown> = {
    ...(snapshot as unknown as Record<string, unknown>),
    checksum: "",
  };
  const canonical = canonicalizeJson(withEmptyChecksum);
  const bytes = Buffer.from(JSON.stringify(canonical), "utf8");
  const hex = crypto.createHash("sha256").update(bytes).digest("hex");
  return `sha256:${hex}`;
}

export function compileSnapshotFromInputs(params: {
  version: number;
  env: AliasEnv;
  apis: CompilerApiInput[];
  routes: CompilerRouteInput[];
  policies: CompilerPolicyInput[];
  aliases: CompilerAliasInput[];
  applications: CompilerApplicationInput[];
}): ConfigSnapshot {
  const errors: string[] = [];
  const activeApiIds = new Set(
    params.apis.filter((a) => a.status !== "DEPRECATED").map((a) => a.id)
  );
  const apiProtocolMap = new Map<string, ApiProtocol>();
  for (const api of params.apis) {
    if (
      api.protocol === "REST" ||
      api.protocol === "WEBSOCKET" ||
      api.protocol === "GRAPHQL" ||
      api.protocol === "GRPC"
    ) {
      apiProtocolMap.set(api.id, api.protocol);
    }
  }

  const aliasMap = new Map<string, string>();
  for (const alias of params.aliases) {
    if (alias.env === params.env) {
      aliasMap.set(alias.name, alias.value);
    }
  }

  // Stage 1: Global Threat Protection from enabled GLOBAL stage=1 policies
  const globalThreatPolicies = sortPoliciesLowToHigh(
    params.policies.filter(
      (p) =>
        p.enabled &&
        p.scopeType === "GLOBAL" &&
        (p.stage === 1 || p.policyType === "THREAT_PROTECTION")
    )
  );

  let threatProtection: ConfigSnapshot["global_threat_protection"] = {
    trust_x_forwarded_for: false,
    max_body_bytes: 1048576,
    max_json_depth: 16,
    global_rps_limit: 5000,
    ip_denylist: [],
  };

  for (const tp of globalThreatPolicies) {
    const cfg = tp.configJson;
    if (typeof cfg.trust_x_forwarded_for === "boolean") {
      threatProtection.trust_x_forwarded_for = cfg.trust_x_forwarded_for;
    }
    if (typeof cfg.max_body_bytes === "number") {
      threatProtection.max_body_bytes = cfg.max_body_bytes;
    }
    if (typeof cfg.max_json_depth === "number") {
      threatProtection.max_json_depth = cfg.max_json_depth;
    }
    if (typeof cfg.global_rps_limit === "number") {
      threatProtection.global_rps_limit = cfg.global_rps_limit;
    }
    if (Array.isArray(cfg.ip_denylist)) {
      threatProtection.ip_denylist = cfg.ip_denylist.filter(
        (v): v is string => typeof v === "string"
      );
    }
  }

  threatProtection = substituteAliasesInValue(
    threatProtection,
    aliasMap,
    params.env,
    errors
  ) as ConfigSnapshot["global_threat_protection"];

  // Compile each active route
  const compiledRoutes: RouteSpec[] = [];
  for (const route of params.routes) {
    if (!activeApiIds.has(route.apiId)) continue;

    const matching = sortPoliciesLowToHigh(
      params.policies.filter((p) => isPolicyMatchingRoute(p, route))
    );

    const routingPolicies = matching.filter(
      (p) => p.stage === 5 || p.policyType === "ROUTING"
    );
    if (routingPolicies.length > 1) {
      errors.push(
        `Route '${route.id}' (${route.method} ${route.pathPattern}) has ${routingPolicies.length} active Routing policies; at most 1 is allowed`
      );
    }

    const authPolicies = matching.filter(
      (p) => p.stage === 3 || p.policyType === "IDENTIFY_AND_AUTHORIZE"
    );
    const hasAuth = authPolicies.length > 0;

    const trafficPolicies = matching.filter(
      (p) => p.stage === 6 || p.policyType.startsWith("TRAFFIC") || p.policyType === "MONITOR_SLA"
    );

    const requiresAuth = trafficPolicies.some((p) => {
      if (p.policyType === "TRAFFIC_OPTIMIZATION" || p.policyType === "MONITOR_SLA") {
        return true;
      }
      const cfg = p.configJson;
      return Array.isArray(cfg.rate_limits) && cfg.rate_limits.length > 0;
    });

    if (requiresAuth && !hasAuth) {
      errors.push(
        `Route '${route.id}' enables Traffic Optimization or Monitor SLA without an active Identify & Authorize policy`
      );
    }

    // Stage 2: Transport (GLOBAL > METHOD > RESOURCE > API)
    const transportPolicies = matching.filter(
      (p) => p.stage === 2 || p.policyType === "TRANSPORT"
    );
    const transport: RouteSpec["effective_policy"]["transport"] = {
      require_https: false,
    };
    for (const tp of transportPolicies) {
      if (typeof tp.configJson.require_https === "boolean") {
        transport.require_https = tp.configJson.require_https;
      }
      if (
        tp.configJson.on_plain_http === "REJECT_403" ||
        tp.configJson.on_plain_http === "REDIRECT_308"
      ) {
        transport.on_plain_http = tp.configJson.on_plain_http;
      }
    }

    // Stage 3: Identify & Authorize (highest precedence wins)
    let identifyAndAuthorize: RouteSpec["effective_policy"]["identify_and_authorize"];
    if (authPolicies.length > 0) {
      const winner = authPolicies[authPolicies.length - 1].configJson;
      const methods: NonNullable<
        RouteSpec["effective_policy"]["identify_and_authorize"]
      >["methods"] =
        Array.isArray(winner.methods) && winner.methods.length > 0
          ? (winner.methods as NonNullable<
              RouteSpec["effective_policy"]["identify_and_authorize"]
            >["methods"])
          : ["API_KEY"];

      const hasApiKey = methods.includes("API_KEY");
      const hasTokenAuth = methods.includes("JWT") || methods.includes("OAUTH2");
      const hasBasic = methods.includes("BASIC");
      const hasIp = methods.includes("IP");
      const isIpOnly = hasIp && !hasApiKey && !hasTokenAuth && !hasBasic;

      const nonEmptyString = (val: unknown): string | undefined =>
        typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;

      const apiKeyHeader = hasApiKey ? nonEmptyString(winner.api_key_header) : undefined;
      const jwksUri = hasTokenAuth ? nonEmptyString(winner.jwks_uri) : undefined;
      const jwtIssuer = hasTokenAuth ? nonEmptyString(winner.jwt_issuer) : undefined;
      const jwtAudience = hasTokenAuth ? nonEmptyString(winner.jwt_audience) : undefined;

      const basicUsersEntries =
        hasBasic &&
        winner.basic_users !== null &&
        typeof winner.basic_users === "object" &&
        !Array.isArray(winner.basic_users)
          ? Object.entries(winner.basic_users as Record<string, unknown>).filter(
              (entry): entry is [string, string] =>
                entry[0].trim().length > 0 &&
                typeof entry[1] === "string" &&
                entry[1].trim().length > 0
            )
          : [];

      const allowedIps = Array.isArray(winner.allowed_ips)
        ? winner.allowed_ips
            .filter((ip): ip is string => typeof ip === "string" && ip.trim().length > 0)
            .map((ip) => ip.trim())
        : [];

      const requiredScopes =
        hasTokenAuth && Array.isArray(winner.required_scopes)
          ? winner.required_scopes
              .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
              .map((s) => s.trim())
          : [];

      const requiredClaimsEntries =
        hasTokenAuth &&
        winner.required_claims !== null &&
        typeof winner.required_claims === "object" &&
        !Array.isArray(winner.required_claims)
          ? Object.entries(winner.required_claims as Record<string, unknown>).filter(
              ([k]) => k.trim().length > 0
            )
          : [];

      identifyAndAuthorize = {
        methods,
        lookup_mode: isIpOnly
          ? "DEFAULT_APP"
          : ((winner.lookup_mode as NonNullable<
              RouteSpec["effective_policy"]["identify_and_authorize"]
            >["lookup_mode"]) ?? "REGISTERED_APPS"),
        ...(apiKeyHeader ? { api_key_header: apiKeyHeader } : {}),
        ...(jwksUri ? { jwks_uri: jwksUri } : {}),
        ...(jwtIssuer ? { jwt_issuer: jwtIssuer } : {}),
        ...(jwtAudience ? { jwt_audience: jwtAudience } : {}),
        allowed_app_ids:
          !isIpOnly && Array.isArray(winner.allowed_app_ids)
            ? winner.allowed_app_ids.filter((id): id is string => typeof id === "string")
            : [],
        ...(basicUsersEntries.length > 0
          ? { basic_users: Object.fromEntries(basicUsersEntries) }
          : {}),
        ...(allowedIps.length > 0 ? { allowed_ips: allowedIps } : {}),
        ...(requiredScopes.length > 0 ? { required_scopes: requiredScopes } : {}),
        ...(requiredClaimsEntries.length > 0
          ? { required_claims: Object.fromEntries(requiredClaimsEntries) }
          : {}),
      };
    }

    // Stage 4: Request Processing (merge set_headers and strip_headers with GLOBAL > METHOD > RESOURCE > API)
    const reqProcPolicies = matching.filter(
      (p) => p.stage === 4 || p.policyType === "REQUEST_PROCESSING"
    );
    let requestProcessing: RouteSpec["effective_policy"]["request_processing"];
    if (reqProcPolicies.length > 0) {
      const mergedSetHeaders: Record<string, string> = {};
      const mergedStripHeaders = new Set<string>();
      const mergedSetQuery: Record<string, string> = {};
      const mergedStripQuery = new Set<string>();
      for (const rp of reqProcPolicies) {
        if (
          rp.configJson.set_headers !== null &&
          typeof rp.configJson.set_headers === "object"
        ) {
          for (const [k, v] of Object.entries(
            rp.configJson.set_headers as Record<string, unknown>
          )) {
            if (typeof v === "string") mergedSetHeaders[k] = v;
          }
        }
        if (Array.isArray(rp.configJson.strip_headers)) {
          for (const h of rp.configJson.strip_headers) {
            if (typeof h === "string") mergedStripHeaders.add(h);
          }
        }
        if (
          rp.configJson.set_query !== null &&
          typeof rp.configJson.set_query === "object"
        ) {
          for (const [k, v] of Object.entries(
            rp.configJson.set_query as Record<string, unknown>
          )) {
            if (typeof v === "string") mergedSetQuery[k] = v;
          }
        }
        if (Array.isArray(rp.configJson.strip_query)) {
          for (const q of rp.configJson.strip_query) {
            if (typeof q === "string") mergedStripQuery.add(q);
          }
        }
      }
      requestProcessing = {
        set_headers:
          Object.keys(mergedSetHeaders).length > 0 ? mergedSetHeaders : undefined,
        strip_headers:
          mergedStripHeaders.size > 0
            ? Array.from(mergedStripHeaders)
            : undefined,
        set_query:
          Object.keys(mergedSetQuery).length > 0 ? mergedSetQuery : undefined,
        strip_query:
          mergedStripQuery.size > 0 ? Array.from(mergedStripQuery) : undefined,
      };
    }

    // Stage 5: Routing (single active policy or safe straight-through fallback if mock enabled)
    let routing: RouteSpec["effective_policy"]["routing"] = {
      strategy: "STRAIGHT_THROUGH",
      connect_timeout_ms: 2000,
      read_timeout_ms: 5000,
      upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
    };
    if (routingPolicies.length === 1) {
      const rc = routingPolicies[0].configJson;
      const parseUpstreamsList = (raw: unknown): Array<{ url: string; weight: number }> =>
        Array.isArray(raw)
          ? raw
              .filter(
                (u): u is { url: string; weight?: number } =>
                  typeof u === "object" &&
                  u !== null &&
                  typeof (u as { url?: unknown }).url === "string"
              )
              .map((u) => ({
                url: u.url,
                weight: typeof u.weight === "number" && u.weight >= 1 ? u.weight : 1,
              }))
          : [];

      const upstreams = Array.isArray(rc.upstreams)
        ? parseUpstreamsList(rc.upstreams)
        : typeof rc.upstream_url === "string" && rc.upstream_url.trim().length > 0
          ? [{ url: rc.upstream_url.trim(), weight: 1 }]
          : [];

      let pathRewrite: RouteSpec["effective_policy"]["routing"]["path_rewrite"];
      if (rc.path_rewrite !== null && typeof rc.path_rewrite === "object") {
        const pr = rc.path_rewrite as Record<string, unknown>;
        if (typeof pr.pattern === "string" && pr.pattern.length > 0) {
          try {
            new RegExp(pr.pattern);
          } catch {
            errors.push(
              `Route '${route.id}' routing.path_rewrite.pattern is not a valid regex`
            );
          }
          pathRewrite = {
            pattern: pr.pattern,
            replacement: typeof pr.replacement === "string" ? pr.replacement : "",
          };
        }
      }

      let conditions: RouteSpec["effective_policy"]["routing"]["conditions"];
      if (Array.isArray(rc.conditions) && rc.conditions.length > 0) {
        const parsedConditions: NonNullable<
          RouteSpec["effective_policy"]["routing"]["conditions"]
        > = [];
        for (const rawCond of rc.conditions) {
          if (rawCond === null || typeof rawCond !== "object") continue;
          const cond = rawCond as Record<string, unknown>;
          const condUpstreams = parseUpstreamsList(cond.upstreams);
          if (condUpstreams.length === 0) {
            errors.push(
              `Route '${route.id}' routing.conditions[] entry must specify at least 1 upstream`
            );
            continue;
          }
          let matchSpec: NonNullable<
            RouteSpec["effective_policy"]["routing"]["conditions"]
          >[number]["match"];
          if (cond.match !== null && typeof cond.match === "object") {
            const m = cond.match as Record<string, unknown>;
            if (
              (m.source === "HEADER" || m.source === "QUERY" || m.source === "JWT_CLAIM") &&
              typeof m.key === "string" &&
              m.key.trim().length > 0
            ) {
              const operator =
                m.operator === "EQUALS" ||
                m.operator === "PREFIX" ||
                m.operator === "REGEX" ||
                m.operator === "EXISTS"
                  ? m.operator
                  : undefined;
              if (operator === "REGEX" && typeof m.value === "string") {
                try {
                  new RegExp(m.value);
                } catch {
                  errors.push(
                    `Route '${route.id}' routing.conditions[].match.value is not a valid regex`
                  );
                }
              }
              matchSpec = {
                source: m.source,
                key: m.key.trim(),
                ...(operator ? { operator } : {}),
                ...(typeof m.value === "string" ? { value: m.value } : {}),
              };
            }
          }
          const canaryPercent =
            typeof cond.canary_percent === "number" ? cond.canary_percent : undefined;
          if (
            canaryPercent !== undefined &&
            (!Number.isInteger(canaryPercent) || canaryPercent < 1 || canaryPercent > 100)
          ) {
            errors.push(
              `Route '${route.id}' routing.conditions[].canary_percent must be an integer in 1..100`
            );
          }
          parsedConditions.push({
            ...(matchSpec ? { match: matchSpec } : {}),
            ...(canaryPercent !== undefined ? { canary_percent: canaryPercent } : {}),
            upstreams: condUpstreams,
          });
        }
        if (parsedConditions.length > 0) {
          conditions = parsedConditions;
        }
      }

      let outboundAuth: RouteSpec["effective_policy"]["routing"]["outbound_auth"];
      if (rc.outbound_auth !== null && typeof rc.outbound_auth === "object") {
        const oa = rc.outbound_auth as Record<string, unknown>;
        const authType =
          oa.auth_type === "BEARER" ||
          oa.auth_type === "API_KEY" ||
          oa.auth_type === "BASIC" ||
          oa.auth_type === "HEADER"
            ? oa.auth_type
            : undefined;
        outboundAuth = {
          ...(authType ? { auth_type: authType } : {}),
          ...(typeof oa.header_name === "string" ? { header_name: oa.header_name } : {}),
          ...(typeof oa.value === "string" ? { value: oa.value } : {}),
          ...(typeof oa.username === "string" ? { username: oa.username } : {}),
          ...(typeof oa.password === "string" ? { password: oa.password } : {}),
        };
      }

      let retryPolicy: RouteSpec["effective_policy"]["routing"]["retry"];
      if (rc.retry !== null && typeof rc.retry === "object") {
        const rp = rc.retry as Record<string, unknown>;
        const maxRetries = typeof rp.max_retries === "number" ? rp.max_retries : undefined;
        if (
          maxRetries !== undefined &&
          (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 15)
        ) {
          errors.push(
            `Route '${route.id}' routing.retry.max_retries must be an integer in 0..15`
          );
        }
        const backoffMs = typeof rp.backoff_ms === "number" ? rp.backoff_ms : undefined;
        if (backoffMs !== undefined && (!Number.isInteger(backoffMs) || backoffMs < 1)) {
          errors.push(`Route '${route.id}' routing.retry.backoff_ms must be >= 1`);
        }
        const maxBackoffMs =
          typeof rp.max_backoff_ms === "number" ? rp.max_backoff_ms : undefined;
        if (
          maxBackoffMs !== undefined &&
          (!Number.isInteger(maxBackoffMs) || maxBackoffMs < 1)
        ) {
          errors.push(`Route '${route.id}' routing.retry.max_backoff_ms must be >= 1`);
        }
        retryPolicy = {
          ...(maxRetries !== undefined ? { max_retries: maxRetries } : {}),
          ...(backoffMs !== undefined ? { backoff_ms: backoffMs } : {}),
          ...(maxBackoffMs !== undefined ? { max_backoff_ms: maxBackoffMs } : {}),
          ...(Array.isArray(rp.retry_on_statuses)
            ? {
                retry_on_statuses: rp.retry_on_statuses.filter(
                  (s): s is number => typeof s === "number" && s >= 500 && s <= 599
                ),
              }
            : {}),
          ...(typeof rp.retry_non_idempotent_with_header === "string"
            ? {
                retry_non_idempotent_with_header: rp.retry_non_idempotent_with_header,
              }
            : {}),
        };
      }

      let circuitBreaker: RouteSpec["effective_policy"]["routing"]["circuit_breaker"];
      if (rc.circuit_breaker !== null && typeof rc.circuit_breaker === "object") {
        const cb = rc.circuit_breaker as Record<string, unknown>;
        const failureThreshold =
          typeof cb.failure_threshold === "number" ? cb.failure_threshold : 3;
        const openDurationMs =
          typeof cb.open_duration_ms === "number" ? cb.open_duration_ms : 5000;
        if (!Number.isInteger(failureThreshold) || failureThreshold < 1) {
          errors.push(
            `Route '${route.id}' routing.circuit_breaker.failure_threshold must be >= 1`
          );
        }
        if (!Number.isInteger(openDurationMs) || openDurationMs < 100) {
          errors.push(
            `Route '${route.id}' routing.circuit_breaker.open_duration_ms must be >= 100`
          );
        }
        const halfOpenMax =
          typeof cb.half_open_max_requests === "number"
            ? cb.half_open_max_requests
            : undefined;
        if (
          halfOpenMax !== undefined &&
          (!Number.isInteger(halfOpenMax) || halfOpenMax < 1)
        ) {
          errors.push(
            `Route '${route.id}' routing.circuit_breaker.half_open_max_requests must be >= 1`
          );
        }
        circuitBreaker = {
          failure_threshold: failureThreshold,
          open_duration_ms: openDurationMs,
          ...(halfOpenMax !== undefined ? { half_open_max_requests: halfOpenMax } : {}),
        };
      }

      routing = {
        strategy:
          (rc.strategy as RouteSpec["effective_policy"]["routing"]["strategy"]) ??
          "STRAIGHT_THROUGH",
        algorithm: rc.algorithm as RouteSpec["effective_policy"]["routing"]["algorithm"],
        connect_timeout_ms:
          typeof rc.connect_timeout_ms === "number" ? rc.connect_timeout_ms : 2000,
        read_timeout_ms:
          typeof rc.read_timeout_ms === "number"
            ? rc.read_timeout_ms
            : typeof rc.timeout_ms === "number"
              ? rc.timeout_ms
              : 5000,
        strip_prefix:
          typeof rc.strip_prefix === "string" ? rc.strip_prefix : undefined,
        ...(pathRewrite ? { path_rewrite: pathRewrite } : {}),
        ...(conditions ? { conditions } : {}),
        ...(outboundAuth ? { outbound_auth: outboundAuth } : {}),
        ...(retryPolicy ? { retry: retryPolicy } : {}),
        ...(circuitBreaker ? { circuit_breaker: circuitBreaker } : {}),
        upstreams:
          upstreams.length > 0
            ? upstreams
            : [{ url: "http://127.0.0.1:9000", weight: 1 }],
      };
    } else if (routingPolicies.length === 0 && !route.mockEnabled) {
      errors.push(
        `Route '${route.id}' (${route.method} ${route.pathPattern}) requires a Stage 5 Routing policy (or enable mock)`
      );
    }

    // Stage 6: Traffic Monitoring (highest precedence overrides per sub-feature)
    let trafficMonitoring: RouteSpec["effective_policy"]["traffic_monitoring"];
    if (trafficPolicies.length > 0) {
      const tm: NonNullable<RouteSpec["effective_policy"]["traffic_monitoring"]> = {};
      for (const tp of trafficPolicies) {
        const cfg = tp.configJson;
        if (Array.isArray(cfg.rate_limits)) {
          tm.rate_limits = cfg.rate_limits as NonNullable<typeof tm.rate_limits>;
        }
        if (cfg.cache !== undefined && cfg.cache !== null && typeof cfg.cache === "object") {
          tm.cache = cfg.cache as NonNullable<typeof tm.cache>;
        }
        if (
          cfg.log_invocation !== undefined &&
          cfg.log_invocation !== null &&
          typeof cfg.log_invocation === "object"
        ) {
          tm.log_invocation = cfg.log_invocation as NonNullable<typeof tm.log_invocation>;
        }
      }
      trafficMonitoring = tm;
    }

    // Stage 7: Response Processing
    const respProcPolicies = matching.filter(
      (p) => p.stage === 7 || p.policyType === "RESPONSE_PROCESSING"
    );
    let responseProcessing: RouteSpec["effective_policy"]["response_processing"];
    if (respProcPolicies.length > 0) {
      const rpOut: NonNullable<RouteSpec["effective_policy"]["response_processing"]> = {};
      const stripSet = new Set<string>(["Server", "X-Powered-By"]);
      const mergedSetHeaders: Record<string, string> = {};
      const maskFieldsSet = new Set<string>();
      for (const rp of respProcPolicies) {
        if (
          rp.configJson.cors !== undefined &&
          rp.configJson.cors !== null &&
          typeof rp.configJson.cors === "object"
        ) {
          rpOut.cors = rp.configJson.cors as NonNullable<typeof rpOut.cors>;
        }
        if (Array.isArray(rp.configJson.strip_headers)) {
          for (const h of rp.configJson.strip_headers) {
            if (typeof h === "string") stripSet.add(h);
          }
        }
        if (
          rp.configJson.set_headers !== null &&
          typeof rp.configJson.set_headers === "object"
        ) {
          for (const [k, v] of Object.entries(
            rp.configJson.set_headers as Record<string, unknown>
          )) {
            if (typeof v === "string") mergedSetHeaders[k] = v;
          }
        }
        if (typeof rp.configJson.mask_response_body === "boolean") {
          rpOut.mask_response_body = rp.configJson.mask_response_body;
        }
        if (Array.isArray(rp.configJson.mask_fields)) {
          for (const f of rp.configJson.mask_fields) {
            if (typeof f === "string") maskFieldsSet.add(f);
          }
        }
      }
      rpOut.strip_headers = Array.from(stripSet);
      if (Object.keys(mergedSetHeaders).length > 0) {
        rpOut.set_headers = mergedSetHeaders;
      }
      if (maskFieldsSet.size > 0) {
        rpOut.mask_fields = Array.from(maskFieldsSet);
      }
      responseProcessing = rpOut;
    } else {
      responseProcessing = {
        strip_headers: ["Server", "X-Powered-By"],
      };
    }

    // Stage 8: Error Handling
    const errorPolicies = matching.filter(
      (p) => p.stage === 8 || p.policyType === "ERROR_HANDLING"
    );
    let hideUpstreamDetails = true;
    const mergedCustomResponses: Record<
      string,
      { type?: string; title?: string; detail?: string }
    > = {};
    for (const ep of errorPolicies) {
      if (typeof ep.configJson.hide_upstream_details === "boolean") {
        hideUpstreamDetails = ep.configJson.hide_upstream_details;
      }
      if (
        ep.configJson.custom_responses !== null &&
        typeof ep.configJson.custom_responses === "object"
      ) {
        for (const [statusKey, rawTpl] of Object.entries(
          ep.configJson.custom_responses as Record<string, unknown>
        )) {
          if (rawTpl !== null && typeof rawTpl === "object") {
            const tplObj = rawTpl as Record<string, unknown>;
            const prev = mergedCustomResponses[statusKey] ?? {};
            const nextTpl = { ...prev };
            if (typeof tplObj.type === "string" && tplObj.type.trim().length > 0) {
              nextTpl.type = tplObj.type;
            }
            if (typeof tplObj.title === "string" && tplObj.title.trim().length > 0) {
              nextTpl.title = tplObj.title;
            }
            if (typeof tplObj.detail === "string" && tplObj.detail.trim().length > 0) {
              nextTpl.detail = tplObj.detail;
            }
            if (
              nextTpl.type !== undefined ||
              nextTpl.title !== undefined ||
              nextTpl.detail !== undefined
            ) {
              mergedCustomResponses[statusKey] = nextTpl;
            }
          }
        }
      }
    }

    const effectivePolicy = substituteAliasesInValue(
      {
        transport,
        ...(identifyAndAuthorize
          ? { identify_and_authorize: identifyAndAuthorize }
          : {}),
        ...(requestProcessing ? { request_processing: requestProcessing } : {}),
        routing,
        ...(trafficMonitoring ? { traffic_monitoring: trafficMonitoring } : {}),
        response_processing: responseProcessing,
        error_handling: {
          format: "RFC7807" as const,
          hide_upstream_details: hideUpstreamDetails,
          ...(Object.keys(mergedCustomResponses).length > 0
            ? { custom_responses: mergedCustomResponses }
            : {}),
        },
      },
      aliasMap,
      params.env,
      errors
    ) as RouteSpec["effective_policy"];

    const compiledProtocol = apiProtocolMap.get(route.apiId);
    compiledRoutes.push({
      route_id: route.id,
      api_id: route.apiId,
      ...(compiledProtocol ? { protocol: compiledProtocol } : {}),
      method: route.method.toUpperCase() as HttpMethod,
      path_pattern: route.pathPattern,
      mock: route.mockEnabled
        ? {
            enabled: true,
            status_code: route.mockResponseJson?.status_code ?? 200,
            headers: route.mockResponseJson?.headers,
            body: route.mockResponseJson?.body,
            ...(Array.isArray(route.mockResponseJson?.rules) &&
            route.mockResponseJson.rules.length > 0
              ? { rules: route.mockResponseJson.rules }
              : {}),
          }
        : { enabled: false },
      effective_policy: effectivePolicy,
    });
  }

  if (errors.length > 0) {
    throw new PolicyCompileError(errors);
  }

  const compiledApps: ConfigSnapshot["applications"] = {};
  const compileNowMs = Date.now();
  for (const app of params.applications) {
    if (app.status !== "ACTIVE") continue;
    const rawEntries = Array.isArray(app.apiKeyEntries) ? app.apiKeyEntries : [];
    const activeEntries = rawEntries.filter((entry) => {
      if (!entry.hash || entry.hash.trim().length === 0) return false;
      if (!entry.expiresAt) return true;
      const expMs = Date.parse(entry.expiresAt);
      return Number.isFinite(expMs) && expMs > compileNowMs;
    });
    const hashSet = new Set<string>(activeEntries.map((e) => e.hash));
    if (app.apiKeyHash && !rawEntries.some((e) => e.hash === app.apiKeyHash)) {
      hashSet.add(app.apiKeyHash);
    } else if (app.apiKeyHash && activeEntries.length === 0 && rawEntries.length === 0) {
      hashSet.add(app.apiKeyHash);
    }

    compiledApps[app.id] = {
      api_key_hashes: Array.from(hashSet),
      ...(activeEntries.length > 0
        ? {
            api_key_entries: activeEntries.map((e) => ({
              hash: e.hash,
              ...(e.expiresAt ? { expires_at: e.expiresAt } : {}),
            })),
          }
        : {}),
      ...(app.planRateLimitRpm !== undefined
        ? { plan_rate_limit_rpm: app.planRateLimitRpm }
        : {}),
      ...(app.planMonthlyQuota !== undefined
        ? { plan_monthly_quota: app.planMonthlyQuota }
        : {}),
    };
  }

  const snapshot: ConfigSnapshot = {
    version: params.version,
    checksum: `sha256:${"0".repeat(64)}`,
    generated_at: new Date().toISOString(),
    global_threat_protection: threatProtection,
    routes: compiledRoutes,
    applications: compiledApps,
  };
  snapshot.checksum = computeSnapshotChecksum(snapshot);
  return snapshot;
}

export async function compileFromDatabase(params: {
  env: AliasEnv;
  version?: number;
}): Promise<ConfigSnapshot> {
  await ensureDatabaseSchema();
  const db = getDb();

  const [apiRows, routeRows, policyRows, aliasRows, appRows, planRows, subRows, latestSnap] =
    await Promise.all([
      db.select().from(apis),
      db.select().from(routes),
      db.select().from(policies),
      db.select().from(aliases),
      db.select().from(applications),
      db.select().from(plans),
      db.select().from(subscriptions),
      db
        .select({ version: configSnapshots.version })
        .from(configSnapshots)
        .orderBy(desc(configSnapshots.version))
        .limit(1),
    ]);

  const activePlanMap = new Map(
    planRows.filter((pl) => pl.status === "ACTIVE").map((pl) => [pl.id, pl])
  );
  const appLimitsMap = new Map<
    string,
    { planRateLimitRpm: number; planMonthlyQuota: number }
  >();
  for (const sub of subRows) {
    if (sub.status !== "ACTIVE") continue;
    const plan = activePlanMap.get(sub.planId);
    if (!plan) continue;
    const existing = appLimitsMap.get(sub.applicationId);
    if (!existing) {
      appLimitsMap.set(sub.applicationId, {
        planRateLimitRpm: plan.rateLimitRpm,
        planMonthlyQuota: plan.monthlyQuota,
      });
    } else {
      appLimitsMap.set(sub.applicationId, {
        planRateLimitRpm: Math.max(existing.planRateLimitRpm, plan.rateLimitRpm),
        planMonthlyQuota: Math.max(existing.planMonthlyQuota, plan.monthlyQuota),
      });
    }
  }

  const nextVersion = params.version ?? (latestSnap[0]?.version ?? 0) + 1;

  return compileSnapshotFromInputs({
    version: nextVersion,
    env: params.env,
    apis: apiRows,
    routes: routeRows,
    policies: policyRows.map((p) => ({
      ...p,
      scopeType: p.scopeType as CompilerPolicyInput["scopeType"],
    })),
    aliases: aliasRows.map((a) => ({
      env: a.env,
      name: a.name,
      value: decryptAliasValue(a.valueEncrypted),
    })),
    applications: appRows.map((app) => {
      const limits = appLimitsMap.get(app.id);
      return limits
        ? {
            ...app,
            planRateLimitRpm: limits.planRateLimitRpm,
            planMonthlyQuota: limits.planMonthlyQuota,
          }
        : app;
    }),
  });
}

export async function publishSnapshotFromDatabase(params: {
  env: AliasEnv;
  publishedBy: string;
  actor?: string;
  teamId?: string | null;
  skipRedisPublish?: boolean;
  releaseNote?: string;
}): Promise<{ snapshot: ConfigSnapshot; subscribersNotified: number }> {
  await ensureDatabaseSchema();
  const db = getDb();

  const snapshot = await compileFromDatabase({ env: params.env });

  await db.insert(configSnapshots).values({
    version: snapshot.version,
    checksumSha256: snapshot.checksum,
    payloadJson: snapshot,
    publishedBy: params.publishedBy,
  });

  let subscribersNotified = 0;
  if (!params.skipRedisPublish) {
    subscribersNotified = await publishConfigUpdated(snapshot.version);
  }

  await recordAuditLog({
    actor: params.actor ?? params.publishedBy,
    teamId: params.teamId ?? null,
    action: "PUBLISH_CONFIG_SNAPSHOT",
    resourceType: "config_snapshot",
    resourceId: String(snapshot.version),
    details: {
      env: params.env,
      checksum: snapshot.checksum,
      routeCount: snapshot.routes.length,
      ...(params.releaseNote ? { releaseNote: params.releaseNote } : {}),
    },
  });

  return { snapshot, subscribersNotified };
}

export interface PromotePreflightResult {
  ready: boolean;
  sourceEnv: AliasEnv;
  targetEnv: AliasEnv;
  requiredAliases: string[];
  presentAliases: string[];
  missingAliases: Array<{ name: string; existsInSource: boolean }>;
  compilerErrors: string[];
}

export async function preflightPromoteEnvironment(params: {
  sourceEnv: AliasEnv;
  targetEnv: AliasEnv;
}): Promise<PromotePreflightResult> {
  await ensureDatabaseSchema();
  const db = getDb();

  const [apiRows, routeRows, policyRows, aliasRows] = await Promise.all([
    db.select().from(apis),
    db.select().from(routes),
    db.select().from(policies),
    db.select().from(aliases),
  ]);

  const activeApiIds = new Set(
    apiRows.filter((a) => a.status !== "DEPRECATED").map((a) => a.id)
  );
  const activeRoutes = routeRows.filter((r) => activeApiIds.has(r.apiId));

  const requiredAliasSet = new Set<string>();
  for (const pol of policyRows) {
    if (!pol.enabled) continue;
    const isGlobal = pol.scopeType === "GLOBAL";
    const matchesActiveRoute = activeRoutes.some((r) =>
      isPolicyMatchingRoute(
        { ...pol, scopeType: pol.scopeType as CompilerPolicyInput["scopeType"] },
        r
      )
    );
    if (isGlobal || matchesActiveRoute) {
      extractReferencedAliasesInValue(pol.configJson, requiredAliasSet);
    }
  }

  const sourceAliases = new Set(
    aliasRows.filter((a) => a.env === params.sourceEnv).map((a) => a.name)
  );
  const targetAliases = new Set(
    aliasRows.filter((a) => a.env === params.targetEnv).map((a) => a.name)
  );

  const requiredAliases = Array.from(requiredAliasSet).sort();
  const presentAliases = requiredAliases.filter((name) => targetAliases.has(name));
  const missingAliases = requiredAliases
    .filter((name) => !targetAliases.has(name))
    .map((name) => ({
      name,
      existsInSource: sourceAliases.has(name),
    }));

  let compilerErrors: string[] = [];
  try {
    await compileFromDatabase({ env: params.targetEnv });
  } catch (err) {
    if (err instanceof PolicyCompileError) {
      compilerErrors = err.errors;
    } else {
      throw err;
    }
  }

  return {
    ready: missingAliases.length === 0 && compilerErrors.length === 0,
    sourceEnv: params.sourceEnv,
    targetEnv: params.targetEnv,
    requiredAliases,
    presentAliases,
    missingAliases,
    compilerErrors,
  };
}

export async function rollbackSnapshotFromDatabase(params: {
  targetVersion: number;
  publishedBy: string;
  actor?: string;
  teamId?: string | null;
  skipRedisPublish?: boolean;
}): Promise<{
  snapshot: ConfigSnapshot;
  rolledBackFromVersion: number;
  subscribersNotified: number;
} | null> {
  await ensureDatabaseSchema();
  const db = getDb();

  const [targetRow, latestSnap] = await Promise.all([
    db
      .select()
      .from(configSnapshots)
      .where(eq(configSnapshots.version, params.targetVersion))
      .limit(1),
    db
      .select({ version: configSnapshots.version })
      .from(configSnapshots)
      .orderBy(desc(configSnapshots.version))
      .limit(1),
  ]);

  if (!targetRow[0]) {
    return null;
  }

  const nextVersion = (latestSnap[0]?.version ?? params.targetVersion) + 1;
  const restoredPayload = {
    ...(targetRow[0].payloadJson as unknown as ConfigSnapshot),
    version: nextVersion,
    generated_at: new Date().toISOString(),
  };
  restoredPayload.checksum = computeSnapshotChecksum(restoredPayload);

  await db.insert(configSnapshots).values({
    version: restoredPayload.version,
    checksumSha256: restoredPayload.checksum,
    payloadJson: restoredPayload,
    publishedBy: params.publishedBy,
  });

  let subscribersNotified = 0;
  if (!params.skipRedisPublish) {
    subscribersNotified = await publishConfigUpdated(restoredPayload.version);
  }

  await recordAuditLog({
    actor: params.actor ?? params.publishedBy,
    teamId: params.teamId ?? null,
    action: "ROLLBACK_CONFIG_SNAPSHOT",
    resourceType: "config_snapshot",
    resourceId: String(restoredPayload.version),
    details: {
      rolledBackFromVersion: params.targetVersion,
      checksum: restoredPayload.checksum,
      routeCount: restoredPayload.routes.length,
    },
  });

  return {
    snapshot: restoredPayload,
    rolledBackFromVersion: params.targetVersion,
    subscribersNotified,
  };
}
