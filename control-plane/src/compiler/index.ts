import crypto from "node:crypto";
import { desc, eq, inArray } from "drizzle-orm";
import type {
  ApiProtocol,
  ConfigSnapshot,
  DiscardDraftTarget,
  HttpMethod,
  RouteSpec,
} from "./types";
import {
  aliases,
  apis,
  applications,
  configSnapshots,
  ensureDatabaseSchema,
  getDb,
  packages,
  plans,
  policies,
  routes,
  subscriptions,
  type SnapshotSourceState,
} from "@/db";
import { decryptAliasValue } from "@/lib/crypto";
import { newId, recordAuditLog } from "@/lib/api-helpers";
import { isSecuritySensitivePolicy } from "@/lib/rbac";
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
    if (Array.isArray(cfg.ip_allowlist)) {
      const allowlist = cfg.ip_allowlist.filter(
        (v): v is string => typeof v === "string" && v.trim().length > 0
      );
      if (allowlist.length > 0) {
        threatProtection.ip_allowlist = allowlist;
      } else {
        delete threatProtection.ip_allowlist;
      }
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

    // Stage 1: Per-API / Route Threat Protection (inherits safe defaults; merges API -> RESOURCE -> METHOD -> GLOBAL)
    const routeThreatPolicies = matching.filter(
      (p) => p.stage === 1 || p.policyType === "THREAT_PROTECTION"
    );
    const hasRouteScopedThreatPolicy = routeThreatPolicies.some(
      (p) => p.scopeType !== "GLOBAL"
    );
    let routeThreatProtection: RouteSpec["effective_policy"]["threat_protection"];
    if (hasRouteScopedThreatPolicy) {
      const mergedTp: NonNullable<RouteSpec["effective_policy"]["threat_protection"]> = {
        trust_x_forwarded_for: threatProtection.trust_x_forwarded_for,
        max_body_bytes: threatProtection.max_body_bytes,
        max_json_depth: threatProtection.max_json_depth,
        global_rps_limit: threatProtection.global_rps_limit,
        ip_denylist: [...threatProtection.ip_denylist],
        ...(threatProtection.ip_allowlist && threatProtection.ip_allowlist.length > 0
          ? { ip_allowlist: [...threatProtection.ip_allowlist] }
          : {}),
      };
      for (const tp of routeThreatPolicies) {
        const cfg = tp.configJson;
        if (typeof cfg.trust_x_forwarded_for === "boolean") {
          mergedTp.trust_x_forwarded_for = cfg.trust_x_forwarded_for;
        }
        if (typeof cfg.max_body_bytes === "number") {
          mergedTp.max_body_bytes = cfg.max_body_bytes;
        }
        if (typeof cfg.max_json_depth === "number") {
          mergedTp.max_json_depth = cfg.max_json_depth;
        }
        if (typeof cfg.global_rps_limit === "number") {
          mergedTp.global_rps_limit = cfg.global_rps_limit;
        }
        if (Array.isArray(cfg.ip_denylist)) {
          mergedTp.ip_denylist = cfg.ip_denylist.filter(
            (v): v is string => typeof v === "string"
          );
        }
        if (Array.isArray(cfg.ip_allowlist)) {
          const allowlist = cfg.ip_allowlist.filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0
          );
          if (allowlist.length > 0) {
            mergedTp.ip_allowlist = allowlist;
          } else {
            delete mergedTp.ip_allowlist;
          }
        }
      }
      routeThreatProtection = mergedTp;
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
      const introspectionUri = hasTokenAuth
        ? nonEmptyString(winner.introspection_uri)
        : undefined;
      const introspectionAuthHeader = hasTokenAuth
        ? nonEmptyString(winner.introspection_auth_header)
        : undefined;
      const introspectionCacheTtlSecs =
        hasTokenAuth &&
        typeof winner.introspection_cache_ttl_secs === "number" &&
        winner.introspection_cache_ttl_secs >= 1
          ? Math.floor(winner.introspection_cache_ttl_secs)
          : undefined;
      const invalidTokenStatus =
        hasTokenAuth && (winner.invalid_token_status === 401 || winner.invalid_token_status === 403)
          ? winner.invalid_token_status
          : undefined;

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
        ...(introspectionUri ? { introspection_uri: introspectionUri } : {}),
        ...(introspectionAuthHeader
          ? { introspection_auth_header: introspectionAuthHeader }
          : {}),
        ...(introspectionCacheTtlSecs !== undefined
          ? { introspection_cache_ttl_secs: introspectionCacheTtlSecs }
          : {}),
        ...(invalidTokenStatus !== undefined
          ? { invalid_token_status: invalidTokenStatus }
          : {}),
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
      let mergedValidation: NonNullable<RouteSpec["effective_policy"]["request_processing"]>["validation"];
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
        if (
          rp.configJson.validation !== null &&
          typeof rp.configJson.validation === "object" &&
          !Array.isArray(rp.configJson.validation)
        ) {
          const rawVal = rp.configJson.validation as Record<string, unknown>;
          const nextVal: NonNullable<
            NonNullable<RouteSpec["effective_policy"]["request_processing"]>["validation"]
          > = { ...(mergedValidation ?? {}) };
          if (Array.isArray(rawVal.required_headers)) {
            const list = rawVal.required_headers.filter(
              (v): v is string => typeof v === "string" && v.trim().length > 0
            );
            if (list.length > 0) nextVal.required_headers = list;
            else delete nextVal.required_headers;
          }
          if (Array.isArray(rawVal.required_query)) {
            const list = rawVal.required_query.filter(
              (v): v is string => typeof v === "string" && v.trim().length > 0
            );
            if (list.length > 0) nextVal.required_query = list;
            else delete nextVal.required_query;
          }
          if (Array.isArray(rawVal.body_allowed_content_types)) {
            const list = rawVal.body_allowed_content_types.filter(
              (v): v is string => typeof v === "string" && v.trim().length > 0
            );
            if (list.length > 0) nextVal.body_allowed_content_types = list;
            else delete nextVal.body_allowed_content_types;
          }
          if (Array.isArray(rawVal.body_required_fields)) {
            const list = rawVal.body_required_fields.filter(
              (v): v is string => typeof v === "string" && v.trim().length > 0
            );
            if (list.length > 0) nextVal.body_required_fields = list;
            else delete nextVal.body_required_fields;
          }
          for (const paramKey of ["header_params", "query_params", "path_params"] as const) {
            const rawParams = rawVal[paramKey];
            if (rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)) {
              const parsedParams: Record<
                string,
                {
                  param_type?: "string" | "integer" | "number" | "boolean";
                  pattern?: string;
                  enum_values?: string[];
                  min?: number;
                  max?: number;
                }
              > = { ...(nextVal[paramKey] ?? {}) };
              for (const [pName, pRuleRaw] of Object.entries(
                rawParams as Record<string, unknown>
              )) {
                if (!pRuleRaw || typeof pRuleRaw !== "object" || Array.isArray(pRuleRaw)) {
                  continue;
                }
                const pr = pRuleRaw as Record<string, unknown>;
                const rule: {
                  param_type?: "string" | "integer" | "number" | "boolean";
                  pattern?: string;
                  enum_values?: string[];
                  min?: number;
                  max?: number;
                } = {};
                if (
                  pr.param_type === "string" ||
                  pr.param_type === "integer" ||
                  pr.param_type === "number" ||
                  pr.param_type === "boolean"
                ) {
                  rule.param_type = pr.param_type;
                }
                if (typeof pr.pattern === "string" && pr.pattern.trim()) {
                  try {
                    new RegExp(pr.pattern);
                    rule.pattern = pr.pattern;
                  } catch {
                    errors.push(
                      `Route '${route.id}' validation.${paramKey}.${pName} has invalid regex '${pr.pattern}'`
                    );
                  }
                }
                if (Array.isArray(pr.enum_values)) {
                  const vals = pr.enum_values.filter(
                    (v): v is string => typeof v === "string" && v.length > 0
                  );
                  if (vals.length > 0) rule.enum_values = vals;
                }
                if (typeof pr.min === "number" && Number.isFinite(pr.min)) {
                  rule.min = pr.min;
                }
                if (typeof pr.max === "number" && Number.isFinite(pr.max)) {
                  rule.max = pr.max;
                }
                if (
                  rule.min !== undefined &&
                  rule.max !== undefined &&
                  rule.min > rule.max
                ) {
                  errors.push(
                    `Route '${route.id}' validation.${paramKey}.${pName} has min (${rule.min}) > max (${rule.max})`
                  );
                }
                parsedParams[pName] = rule;
              }
              if (Object.keys(parsedParams).length > 0) {
                nextVal[paramKey] = parsedParams;
              }
            }
          }
          if (Object.keys(nextVal).length > 0) {
            mergedValidation = nextVal;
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
        ...(mergedValidation ? { validation: mergedValidation } : {}),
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

      let trafficSplit: RouteSpec["effective_policy"]["routing"]["traffic_split"];
      if (rc.traffic_split !== null && typeof rc.traffic_split === "object") {
        const ts = rc.traffic_split as Record<string, unknown>;
        const stickyBy =
          ts.sticky_by === "NONE" ||
          ts.sticky_by === "HEADER" ||
          ts.sticky_by === "CONSUMER" ||
          ts.sticky_by === "IP"
            ? ts.sticky_by
            : undefined;
        const rawSplits = Array.isArray(ts.splits) ? ts.splits : [];
        const parsedSplits: NonNullable<typeof trafficSplit>["splits"] = [];
        for (const item of rawSplits) {
          if (!item || typeof item !== "object") continue;
          const v = item as Record<string, unknown>;
          const name = typeof v.name === "string" ? v.name.trim() : "";
          const weight = typeof v.weight === "number" ? v.weight : 0;
          const vUpstreams = Array.isArray(v.upstreams)
            ? v.upstreams
                .filter(
                  (u): u is { url: string; weight?: number } =>
                    typeof u === "object" &&
                    u !== null &&
                    typeof (u as { url?: unknown }).url === "string" &&
                    (u as { url: string }).url.trim().length > 0
                )
                .map((u) => ({
                  url: u.url.trim(),
                  weight: typeof u.weight === "number" && u.weight >= 1 ? u.weight : 1,
                }))
            : [];
          if (!name || weight < 1 || vUpstreams.length === 0) {
            errors.push(
              `Route '${route.id}' routing.traffic_split.splits entry requires name, weight >= 1, and non-empty upstreams`
            );
            continue;
          }
          parsedSplits.push({ name, weight, upstreams: vUpstreams });
        }
        if (parsedSplits.length > 0) {
          trafficSplit = {
            ...(stickyBy ? { sticky_by: stickyBy } : {}),
            ...(typeof ts.sticky_header === "string" && ts.sticky_header.trim()
              ? { sticky_header: ts.sticky_header.trim() }
              : {}),
            splits: parsedSplits,
          };
        }
      }

      let serviceDiscovery: RouteSpec["effective_policy"]["routing"]["service_discovery"];
      if (rc.service_discovery !== null && typeof rc.service_discovery === "object") {
        const sd = rc.service_discovery as Record<string, unknown>;
        const mode =
          sd.mode === "DNS_A" || sd.mode === "ACTIVE_HEALTH" ? sd.mode : undefined;
        if (!mode) {
          errors.push(
            `Route '${route.id}' routing.service_discovery.mode must be DNS_A or ACTIVE_HEALTH`
          );
        } else {
          const serviceHost =
            typeof sd.service_host === "string" && sd.service_host.trim()
              ? sd.service_host.trim()
              : undefined;
          if (mode === "DNS_A" && !serviceHost) {
            errors.push(
              `Route '${route.id}' routing.service_discovery.service_host is required for DNS_A mode`
            );
          }
          serviceDiscovery = {
            mode,
            ...(serviceHost ? { service_host: serviceHost } : {}),
            ...(typeof sd.service_port === "number" && sd.service_port >= 1 && sd.service_port <= 65535
              ? { service_port: sd.service_port }
              : {}),
            ...(sd.scheme === "http" || sd.scheme === "https" ? { scheme: sd.scheme } : {}),
            ...(typeof sd.base_path === "string" && sd.base_path.trim()
              ? { base_path: sd.base_path.trim() }
              : {}),
            ...(typeof sd.health_check_path === "string" && sd.health_check_path.trim()
              ? { health_check_path: sd.health_check_path.trim() }
              : {}),
            ...(typeof sd.refresh_interval_secs === "number" && sd.refresh_interval_secs >= 1
              ? { refresh_interval_secs: sd.refresh_interval_secs }
              : {}),
            ...(typeof sd.health_timeout_ms === "number" && sd.health_timeout_ms >= 100
              ? { health_timeout_ms: sd.health_timeout_ms }
              : {}),
          };
        }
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
        ...(trafficSplit ? { traffic_split: trafficSplit } : {}),
        ...(serviceDiscovery ? { service_discovery: serviceDiscovery } : {}),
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
        if (
          cfg.throttling !== undefined &&
          cfg.throttling !== null &&
          typeof cfg.throttling === "object"
        ) {
          const th = cfg.throttling as Record<string, unknown>;
          const keyBy =
            th.key_by === "APPLICATION" || th.key_by === "IP" || th.key_by === "GLOBAL"
              ? th.key_by
              : "IP";
          const softLimit = typeof th.soft_limit === "number" ? th.soft_limit : 0;
          const windowSecs = typeof th.window_secs === "number" ? th.window_secs : 0;
          const delayMs = typeof th.delay_ms === "number" ? th.delay_ms : 0;
          const maxDelayMs =
            typeof th.max_delay_ms === "number" ? th.max_delay_ms : undefined;
          if (softLimit < 1 || windowSecs < 1 || delayMs < 1) {
            errors.push(
              `Route '${route.id}' traffic_monitoring.throttling requires soft_limit >= 1, window_secs >= 1, and delay_ms >= 1`
            );
          } else if (maxDelayMs !== undefined && maxDelayMs < delayMs) {
            errors.push(
              `Route '${route.id}' traffic_monitoring.throttling.max_delay_ms (${maxDelayMs}) must be >= delay_ms (${delayMs})`
            );
          } else {
            tm.throttling = {
              key_by: keyBy,
              soft_limit: softLimit,
              window_secs: windowSecs,
              delay_ms: delayMs,
              ...(maxDelayMs !== undefined ? { max_delay_ms: maxDelayMs } : {}),
            };
          }
        }
        if (cfg.cache !== undefined && cfg.cache !== null && typeof cfg.cache === "object") {
          const rawCache = cfg.cache as Record<string, unknown>;
          const varyHeaders = Array.isArray(rawCache.vary_headers)
            ? rawCache.vary_headers.filter(
                (v): v is string => typeof v === "string" && v.trim().length > 0
              )
            : undefined;
          tm.cache = {
            enabled: Boolean(rawCache.enabled),
            ttl_secs: typeof rawCache.ttl_secs === "number" ? rawCache.ttl_secs : 0,
            ...(varyHeaders && varyHeaders.length > 0 ? { vary_headers: varyHeaders } : {}),
            ...(typeof rawCache.respect_cache_control === "boolean"
              ? { respect_cache_control: rawCache.respect_cache_control }
              : {}),
          };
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
        ...(routeThreatProtection ? { threat_protection: routeThreatProtection } : {}),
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

async function loadDatabaseCompilerInputs() {
  await ensureDatabaseSchema();
  const db = getDb();

  const [
    apiRows,
    routeRows,
    policyRows,
    aliasRows,
    appRows,
    packageRows,
    planRows,
    subRows,
    latestSnap,
  ] = await Promise.all([
    db.select().from(apis),
    db.select().from(routes),
    db.select().from(policies),
    db.select().from(aliases),
    db.select().from(applications),
    db.select().from(packages),
    db.select().from(plans),
    db.select().from(subscriptions),
    db
      .select({ version: configSnapshots.version })
      .from(configSnapshots)
      .orderBy(desc(configSnapshots.version))
      .limit(1),
  ]);

  const sourceState: SnapshotSourceState = {
    version: 1,
    apis: apiRows.map((a) => ({
      id: a.id,
      name: a.name,
      slug: a.slug,
      version: a.version,
      protocol: a.protocol,
      basePath: a.basePath,
      status: a.status,
      openapiSpecJson: a.openapiSpecJson ?? null,
      tags: Array.isArray(a.tags) ? [...a.tags] : [],
    })),
    routes: routeRows.map((r) => ({
      id: r.id,
      apiId: r.apiId,
      method: r.method,
      pathPattern: r.pathPattern,
      mockEnabled: r.mockEnabled,
      mockResponseJson: r.mockResponseJson ?? null,
    })),
    policies: policyRows.map((p) => ({
      id: p.id,
      scopeType: p.scopeType,
      scopeId: p.scopeId ?? null,
      stage: p.stage,
      policyType: p.policyType,
      configJson: p.configJson,
      enabled: p.enabled,
      priority: p.priority,
    })),
    aliases: aliasRows.map((a) => ({
      id: a.id,
      env: a.env,
      name: a.name,
      valueEncrypted: a.valueEncrypted,
      isSecret: a.isSecret,
    })),
    applications: appRows.map((app) => ({
      id: app.id,
      name: app.name,
      ownerTeamId: app.ownerTeamId ?? null,
      apiKeyHash: app.apiKeyHash ?? null,
      apiKeyEntries: Array.isArray(app.apiKeyEntries) ? app.apiKeyEntries : [],
      oauthClientId: app.oauthClientId ?? null,
      allowedIps: Array.isArray(app.allowedIps) ? [...app.allowedIps] : [],
      status: app.status,
    })),
    packages: packageRows.map((pkg) => ({
      id: pkg.id,
      name: pkg.name,
      description: pkg.description,
      apiIds: Array.isArray(pkg.apiIds) ? [...pkg.apiIds] : [],
      status: pkg.status,
    })),
    plans: planRows.map((pl) => ({
      id: pl.id,
      packageId: pl.packageId,
      name: pl.name,
      rateLimitRpm: pl.rateLimitRpm,
      monthlyQuota: pl.monthlyQuota,
      priceMonthlyCents: pl.priceMonthlyCents,
      status: pl.status,
    })),
    subscriptions: subRows.map((sub) => ({
      id: sub.id,
      applicationId: sub.applicationId,
      planId: sub.planId,
      status: sub.status,
    })),
  };

  return {
    db,
    apiRows,
    routeRows,
    policyRows,
    aliasRows,
    appRows,
    planRows,
    subRows,
    latestVersion: latestSnap[0]?.version ?? 0,
    sourceState,
  };
}

export async function compileFromDatabase(params: {
  env: AliasEnv;
  version?: number;
}): Promise<ConfigSnapshot> {
  const {
    apiRows,
    routeRows,
    policyRows,
    aliasRows,
    appRows,
    planRows,
    subRows,
    latestVersion,
  } = await loadDatabaseCompilerInputs();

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

  const nextVersion = params.version ?? latestVersion + 1;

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
  const {
    db,
    apiRows,
    routeRows,
    policyRows,
    aliasRows,
    appRows,
    planRows,
    subRows,
    latestVersion,
    sourceState,
  } = await loadDatabaseCompilerInputs();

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

  const snapshot = compileSnapshotFromInputs({
    version: latestVersion + 1,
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

  await db.insert(configSnapshots).values({
    version: snapshot.version,
    checksumSha256: snapshot.checksum,
    payloadJson: snapshot,
    sourceStateJson: sourceState,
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
    sourceStateJson: targetRow[0].sourceStateJson ?? null,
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

export class DiscardPermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiscardPermissionError";
  }
}

function stableJson(value: unknown): string {
  return JSON.stringify(canonicalizeJson(value));
}

function deriveBasePathFromRoute(pathPattern: string): string {
  const parts = pathPattern.split("/").filter(Boolean);
  if (parts.length === 0) return "/";
  if (parts.length === 1) return `/${parts[0]}`;
  return `/${parts[0]}/${parts[1]}`;
}

export async function discardDraftChangesFromDatabase(params: {
  actor: string;
  teamId?: string | null;
  canManageSecurity?: boolean;
}): Promise<{
  restoredVersion: number;
  mode: "exact" | "reconstructed";
  counts: {
    apis: number;
    routes: number;
    policies: number;
    applications: number;
  };
} | null> {
  await ensureDatabaseSchema();
  const db = getDb();

  const [latestRow] = await db
    .select()
    .from(configSnapshots)
    .orderBy(desc(configSnapshots.version))
    .limit(1);

  if (!latestRow) {
    return null;
  }

  const canManageSecurity = params.canManageSecurity ?? true;
  const sourceState = latestRow.sourceStateJson ?? null;

  if (sourceState && sourceState.version === 1) {
    if (!canManageSecurity) {
      const [currentPolicies, currentAliases] = await Promise.all([
        db.select().from(policies),
        db.select().from(aliases),
      ]);
      const currSecPolicies = currentPolicies
        .filter((p) => isSecuritySensitivePolicy(p))
        .map((p) => ({
          id: p.id,
          scopeType: p.scopeType,
          scopeId: p.scopeId ?? null,
          stage: p.stage,
          policyType: p.policyType,
          configJson: p.configJson,
          enabled: p.enabled,
          priority: p.priority,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
      const targetSecPolicies = sourceState.policies
        .filter((p) => isSecuritySensitivePolicy(p))
        .sort((a, b) => a.id.localeCompare(b.id));

      const currAliasSig = currentAliases
        .map((a) => ({
          env: a.env,
          name: a.name,
          valueEncrypted: a.valueEncrypted,
          isSecret: a.isSecret,
        }))
        .sort((a, b) => `${a.env}:${a.name}`.localeCompare(`${b.env}:${b.name}`));
      const targetAliasSig = sourceState.aliases
        .map((a) => ({
          env: a.env,
          name: a.name,
          valueEncrypted: a.valueEncrypted,
          isSecret: a.isSecret,
        }))
        .sort((a, b) => `${a.env}:${a.name}`.localeCompare(`${b.env}:${b.name}`));

      if (
        stableJson(currSecPolicies) !== stableJson(targetSecPolicies) ||
        stableJson(currAliasSig) !== stableJson(targetAliasSig)
      ) {
        throw new DiscardPermissionError(
          "Forbidden: discarding Threat Protection or Alias changes requires MANAGE_SECURITY privilege"
        );
      }
    }

    await db.transaction(async (tx) => {
      await tx.delete(subscriptions);
      await tx.delete(plans);
      await tx.delete(packages);
      await tx.delete(policies);
      await tx.delete(routes);
      await tx.delete(apis);
      await tx.delete(aliases);
      await tx.delete(applications);

      if (sourceState.apis.length > 0) {
        await tx.insert(apis).values(
          sourceState.apis.map((a) => ({
            id: a.id,
            name: a.name,
            slug: a.slug,
            version: a.version,
            protocol: a.protocol,
            basePath: a.basePath,
            status: a.status,
            openapiSpecJson: a.openapiSpecJson,
            tags: a.tags,
          }))
        );
      }
      if (sourceState.routes.length > 0) {
        await tx.insert(routes).values(
          sourceState.routes.map((r) => ({
            id: r.id,
            apiId: r.apiId,
            method: r.method,
            pathPattern: r.pathPattern,
            mockEnabled: r.mockEnabled,
            mockResponseJson: r.mockResponseJson,
          }))
        );
      }
      if (sourceState.policies.length > 0) {
        await tx.insert(policies).values(
          sourceState.policies.map((p) => ({
            id: p.id,
            scopeType: p.scopeType,
            scopeId: p.scopeId,
            stage: p.stage,
            policyType: p.policyType,
            configJson: p.configJson,
            enabled: p.enabled,
            priority: p.priority,
          }))
        );
      }
      if (sourceState.aliases.length > 0) {
        await tx.insert(aliases).values(
          sourceState.aliases.map((a) => ({
            id: a.id,
            env: a.env,
            name: a.name,
            valueEncrypted: a.valueEncrypted,
            isSecret: a.isSecret,
          }))
        );
      }
      if (sourceState.applications.length > 0) {
        await tx.insert(applications).values(
          sourceState.applications.map((app) => ({
            id: app.id,
            name: app.name,
            ownerTeamId: app.ownerTeamId,
            apiKeyHash: app.apiKeyHash,
            apiKeyEntries: app.apiKeyEntries,
            oauthClientId: app.oauthClientId,
            allowedIps: app.allowedIps,
            status: app.status,
          }))
        );
      }
      if (sourceState.packages.length > 0) {
        await tx.insert(packages).values(
          sourceState.packages.map((pkg) => ({
            id: pkg.id,
            name: pkg.name,
            description: pkg.description,
            apiIds: pkg.apiIds,
            status: pkg.status,
          }))
        );
      }
      if (sourceState.plans.length > 0) {
        await tx.insert(plans).values(
          sourceState.plans.map((pl) => ({
            id: pl.id,
            packageId: pl.packageId,
            name: pl.name,
            rateLimitRpm: pl.rateLimitRpm,
            monthlyQuota: pl.monthlyQuota,
            priceMonthlyCents: pl.priceMonthlyCents,
            status: pl.status,
          }))
        );
      }
      if (sourceState.subscriptions.length > 0) {
        await tx.insert(subscriptions).values(
          sourceState.subscriptions.map((sub) => ({
            id: sub.id,
            applicationId: sub.applicationId,
            planId: sub.planId,
            status: sub.status,
          }))
        );
      }
    });

    await recordAuditLog({
      actor: params.actor,
      teamId: params.teamId ?? null,
      action: "DISCARD_DRAFT_CHANGES",
      resourceType: "config_snapshot",
      resourceId: String(latestRow.version),
      details: {
        restoredVersion: latestRow.version,
        mode: "exact",
        apis: sourceState.apis.length,
        routes: sourceState.routes.length,
        policies: sourceState.policies.length,
        applications: sourceState.applications.length,
      },
    });

    return {
      restoredVersion: latestRow.version,
      mode: "exact",
      counts: {
        apis: sourceState.apis.length,
        routes: sourceState.routes.length,
        policies: sourceState.policies.length,
        applications: sourceState.applications.length,
      },
    };
  }

  // Fallback for legacy snapshots without source_state_json: reconstruct from compiled payloadJson
  const snapshot = latestRow.payloadJson as unknown as ConfigSnapshot;

  const [existingApis, existingApps, existingPolicies, existingPlans, existingSubs] =
    await Promise.all([
      db.select().from(apis),
      db.select().from(applications),
      db.select().from(policies),
      db.select().from(plans),
      db.select().from(subscriptions),
    ]);

  if (!canManageSecurity) {
    const currThreat = existingPolicies
      .filter((p) => p.enabled && isSecuritySensitivePolicy(p))
      .map((p) => p.configJson);
    const matchesThreat =
      currThreat.length === 1 &&
      stableJson(currThreat[0]) === stableJson(snapshot.global_threat_protection);
    if (!matchesThreat) {
      throw new DiscardPermissionError(
        "Forbidden: discarding Threat Protection changes requires MANAGE_SECURITY privilege"
      );
    }
  }

  const existingApiMap = new Map(existingApis.map((a) => [a.id, a]));
  const existingAppMap = new Map(existingApps.map((a) => [a.id, a]));

  const routesByApiId = new Map<string, RouteSpec[]>();
  for (const r of snapshot.routes) {
    const list = routesByApiId.get(r.api_id) ?? [];
    list.push(r);
    routesByApiId.set(r.api_id, list);
  }

  const restoredApis = Array.from(routesByApiId.entries()).map(([apiId, apiRoutes]) => {
    const existing = existingApiMap.get(apiId);
    const protocol = apiRoutes[0]?.protocol ?? existing?.protocol ?? "REST";
    if (existing) {
      return {
        id: existing.id,
        name: existing.name,
        slug: existing.slug,
        version: existing.version,
        protocol,
        basePath: existing.basePath,
        status: existing.status === "DEPRECATED" ? "ACTIVE" : existing.status,
        openapiSpecJson: existing.openapiSpecJson ?? null,
        tags: Array.isArray(existing.tags) ? existing.tags : [],
      };
    }
    return {
      id: apiId,
      name: apiId,
      slug: apiId.toLowerCase().replace(/[^a-z0-9-]+/g, "-"),
      version: "v1",
      protocol,
      basePath: deriveBasePathFromRoute(apiRoutes[0]?.path_pattern ?? "/"),
      status: "ACTIVE",
      openapiSpecJson: null,
      tags: [] as string[],
    };
  });

  const restoredRoutes = snapshot.routes.map((r) => ({
    id: r.route_id,
    apiId: r.api_id,
    method: r.method,
    pathPattern: r.path_pattern,
    mockEnabled: Boolean(r.mock?.enabled),
    mockResponseJson: r.mock?.enabled
      ? {
          status_code: r.mock.status_code ?? 200,
          ...(r.mock.headers ? { headers: r.mock.headers } : {}),
          ...(r.mock.body !== undefined ? { body: r.mock.body } : {}),
          ...(r.mock.rules && r.mock.rules.length > 0 ? { rules: r.mock.rules } : {}),
        }
      : null,
  }));

  const restoredPolicies: Array<typeof policies.$inferInsert> = [
    {
      id: newId("pol"),
      scopeType: "GLOBAL",
      scopeId: null,
      stage: 1,
      policyType: "THREAT_PROTECTION",
      configJson: snapshot.global_threat_protection as unknown as Record<string, unknown>,
      enabled: true,
      priority: 0,
    },
  ];

  for (const r of snapshot.routes) {
    const ep = r.effective_policy;
    if (ep.transport && (ep.transport.require_https || ep.transport.on_plain_http)) {
      restoredPolicies.push({
        id: newId("pol"),
        scopeType: "METHOD",
        scopeId: r.route_id,
        stage: 2,
        policyType: "TRANSPORT",
        configJson: ep.transport as unknown as Record<string, unknown>,
        enabled: true,
        priority: 0,
      });
    }
    if (ep.identify_and_authorize) {
      restoredPolicies.push({
        id: newId("pol"),
        scopeType: "METHOD",
        scopeId: r.route_id,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: ep.identify_and_authorize as unknown as Record<string, unknown>,
        enabled: true,
        priority: 0,
      });
    }
    if (ep.request_processing) {
      restoredPolicies.push({
        id: newId("pol"),
        scopeType: "METHOD",
        scopeId: r.route_id,
        stage: 4,
        policyType: "REQUEST_PROCESSING",
        configJson: ep.request_processing as unknown as Record<string, unknown>,
        enabled: true,
        priority: 0,
      });
    }
    if (ep.routing) {
      restoredPolicies.push({
        id: newId("pol"),
        scopeType: "METHOD",
        scopeId: r.route_id,
        stage: 5,
        policyType: "ROUTING",
        configJson: ep.routing as unknown as Record<string, unknown>,
        enabled: true,
        priority: 0,
      });
    }
    if (ep.traffic_monitoring) {
      restoredPolicies.push({
        id: newId("pol"),
        scopeType: "METHOD",
        scopeId: r.route_id,
        stage: 6,
        policyType: "TRAFFIC_MONITORING",
        configJson: ep.traffic_monitoring as unknown as Record<string, unknown>,
        enabled: true,
        priority: 0,
      });
    }
    if (ep.response_processing) {
      restoredPolicies.push({
        id: newId("pol"),
        scopeType: "METHOD",
        scopeId: r.route_id,
        stage: 7,
        policyType: "RESPONSE_PROCESSING",
        configJson: ep.response_processing as unknown as Record<string, unknown>,
        enabled: true,
        priority: 0,
      });
    }
    if (ep.error_handling) {
      restoredPolicies.push({
        id: newId("pol"),
        scopeType: "METHOD",
        scopeId: r.route_id,
        stage: 8,
        policyType: "ERROR_HANDLING",
        configJson: ep.error_handling as unknown as Record<string, unknown>,
        enabled: true,
        priority: 0,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const restoredApps = Object.entries(snapshot.applications ?? {}).map(([appId, snapApp]) => {
    const existing = existingAppMap.get(appId);
    const entries =
      Array.isArray(snapApp.api_key_entries) && snapApp.api_key_entries.length > 0
        ? snapApp.api_key_entries.map((entry, idx) => ({
            id: `key_${idx + 1}`,
            hash: entry.hash,
            createdAt: nowIso,
            expiresAt: entry.expires_at ?? null,
          }))
        : (snapApp.api_key_hashes ?? []).map((hash, idx) => ({
            id: `key_${idx + 1}`,
            hash,
            createdAt: nowIso,
            expiresAt: null,
          }));
    return {
      id: appId,
      name: existing?.name ?? appId,
      ownerTeamId: existing?.ownerTeamId ?? null,
      apiKeyHash: entries[0]?.hash ?? snapApp.api_key_hashes?.[0] ?? null,
      apiKeyEntries: entries,
      oauthClientId: existing?.oauthClientId ?? null,
      allowedIps: Array.isArray(existing?.allowedIps) ? existing.allowedIps : [],
      status: "ACTIVE",
    };
  });

  // Check if any restored app has different quota limits than existing active subscriptions
  const activePlanMap = new Map(
    existingPlans.filter((pl) => pl.status === "ACTIVE").map((pl) => [pl.id, pl])
  );
  const currentAppLimits = new Map<string, { rpm: number; monthly: number }>();
  for (const sub of existingSubs) {
    if (sub.status !== "ACTIVE") continue;
    const pl = activePlanMap.get(sub.planId);
    if (!pl) continue;
    const prev = currentAppLimits.get(sub.applicationId);
    if (!prev) {
      currentAppLimits.set(sub.applicationId, {
        rpm: pl.rateLimitRpm,
        monthly: pl.monthlyQuota,
      });
    } else {
      currentAppLimits.set(sub.applicationId, {
        rpm: Math.max(prev.rpm, pl.rateLimitRpm),
        monthly: Math.max(prev.monthly, pl.monthlyQuota),
      });
    }
  }

  const appsNeedingQuotaSync: Array<{
    appId: string;
    rpm: number | undefined;
    monthly: number | undefined;
  }> = [];
  for (const [appId, snapApp] of Object.entries(snapshot.applications ?? {})) {
    const curr = currentAppLimits.get(appId);
    const targetRpm = snapApp.plan_rate_limit_rpm;
    const targetMonthly = snapApp.plan_monthly_quota;
    if ((curr?.rpm ?? undefined) !== targetRpm || (curr?.monthly ?? undefined) !== targetMonthly) {
      appsNeedingQuotaSync.push({ appId, rpm: targetRpm, monthly: targetMonthly });
    }
  }

  const restoredAppIds = new Set(restoredApps.map((a) => a.id));

  await db.transaction(async (tx) => {
    await tx.delete(policies);
    await tx.delete(routes);
    await tx.delete(apis);

    // Preserve subscriptions for apps whose quotas still match; clear only mismatches/removed apps
    const preservedSubs = existingSubs.filter(
      (s) =>
        restoredAppIds.has(s.applicationId) &&
        !appsNeedingQuotaSync.some((m) => m.appId === s.applicationId)
    );
    await tx.delete(subscriptions);
    await tx.delete(applications);

    if (restoredApis.length > 0) {
      await tx.insert(apis).values(restoredApis);
    }
    if (restoredRoutes.length > 0) {
      await tx.insert(routes).values(restoredRoutes);
    }
    if (restoredPolicies.length > 0) {
      await tx.insert(policies).values(restoredPolicies);
    }
    if (restoredApps.length > 0) {
      await tx.insert(applications).values(restoredApps);
    }
    if (preservedSubs.length > 0) {
      await tx.insert(subscriptions).values(
        preservedSubs.map((s) => ({
          id: s.id,
          applicationId: s.applicationId,
          planId: s.planId,
          status: s.status,
        }))
      );
    }

    const appsWithLimitsToCreate = appsNeedingQuotaSync.filter(
      (item) => item.rpm !== undefined || item.monthly !== undefined
    );
    if (appsWithLimitsToCreate.length > 0) {
      const pkgId = newId("pkg");
      await tx.insert(packages).values({
        id: pkgId,
        name: `Restored Snapshot v${latestRow.version} (${pkgId.slice(-6)})`,
        description: `Automatically reconstructed plan limits from snapshot v${latestRow.version}`,
        apiIds: restoredApis.map((a) => a.id),
        status: "ACTIVE",
      });
      for (const item of appsWithLimitsToCreate) {
        const planId = newId("pln");
        await tx.insert(plans).values({
          id: planId,
          packageId: pkgId,
          name: `Restored Plan (${item.rpm ?? 60} RPM)`,
          rateLimitRpm: item.rpm ?? 60,
          monthlyQuota: item.monthly ?? 100000,
          priceMonthlyCents: 0,
          status: "ACTIVE",
        });
        await tx.insert(subscriptions).values({
          id: newId("sub"),
          applicationId: item.appId,
          planId,
          status: "ACTIVE",
        });
      }
    }
  });

  await recordAuditLog({
    actor: params.actor,
    teamId: params.teamId ?? null,
    action: "DISCARD_DRAFT_CHANGES",
    resourceType: "config_snapshot",
    resourceId: String(latestRow.version),
    details: {
      restoredVersion: latestRow.version,
      mode: "reconstructed",
      apis: restoredApis.length,
      routes: restoredRoutes.length,
      policies: restoredPolicies.length,
      applications: restoredApps.length,
    },
  });

  return {
    restoredVersion: latestRow.version,
    mode: "reconstructed",
    counts: {
      apis: restoredApis.length,
      routes: restoredRoutes.length,
      policies: restoredPolicies.length,
      applications: restoredApps.length,
    },
  };
}

export type { DiscardDraftTarget };

function isMethodPolicyForRoute(
  pol: { scopeType: string; scopeId: string | null },
  route: { id: string; method: string; pathPattern: string }
): boolean {
  if (pol.scopeType !== "METHOD") return false;
  return (
    pol.scopeId === route.id ||
    pol.scopeId === `${route.method.toUpperCase()}:${route.pathPattern}`
  );
}

function isResourcePolicyForRoute(
  pol: { scopeType: string; scopeId: string | null },
  route: { apiId: string; pathPattern: string }
): boolean {
  if (pol.scopeType !== "RESOURCE") return false;
  return (
    pol.scopeId === `${route.apiId}:${route.pathPattern}` ||
    pol.scopeId === route.pathPattern
  );
}

function buildReconstructedRoutePolicies(
  routeSpec: RouteSpec
): Array<typeof policies.$inferInsert> {
  const result: Array<typeof policies.$inferInsert> = [];
  const ep = routeSpec.effective_policy;
  if (ep.transport && (ep.transport.require_https || ep.transport.on_plain_http)) {
    result.push({
      id: newId("pol"),
      scopeType: "METHOD",
      scopeId: routeSpec.route_id,
      stage: 2,
      policyType: "TRANSPORT",
      configJson: ep.transport as unknown as Record<string, unknown>,
      enabled: true,
      priority: 0,
    });
  }
  if (ep.identify_and_authorize) {
    result.push({
      id: newId("pol"),
      scopeType: "METHOD",
      scopeId: routeSpec.route_id,
      stage: 3,
      policyType: "IDENTIFY_AND_AUTHORIZE",
      configJson: ep.identify_and_authorize as unknown as Record<string, unknown>,
      enabled: true,
      priority: 0,
    });
  }
  if (ep.request_processing) {
    result.push({
      id: newId("pol"),
      scopeType: "METHOD",
      scopeId: routeSpec.route_id,
      stage: 4,
      policyType: "REQUEST_PROCESSING",
      configJson: ep.request_processing as unknown as Record<string, unknown>,
      enabled: true,
      priority: 0,
    });
  }
  if (ep.routing) {
    result.push({
      id: newId("pol"),
      scopeType: "METHOD",
      scopeId: routeSpec.route_id,
      stage: 5,
      policyType: "ROUTING",
      configJson: ep.routing as unknown as Record<string, unknown>,
      enabled: true,
      priority: 0,
    });
  }
  if (ep.traffic_monitoring) {
    result.push({
      id: newId("pol"),
      scopeType: "METHOD",
      scopeId: routeSpec.route_id,
      stage: 6,
      policyType: "TRAFFIC_MONITORING",
      configJson: ep.traffic_monitoring as unknown as Record<string, unknown>,
      enabled: true,
      priority: 0,
    });
  }
  if (ep.response_processing) {
    result.push({
      id: newId("pol"),
      scopeType: "METHOD",
      scopeId: routeSpec.route_id,
      stage: 7,
      policyType: "RESPONSE_PROCESSING",
      configJson: ep.response_processing as unknown as Record<string, unknown>,
      enabled: true,
      priority: 0,
    });
  }
  if (ep.error_handling) {
    result.push({
      id: newId("pol"),
      scopeType: "METHOD",
      scopeId: routeSpec.route_id,
      stage: 8,
      policyType: "ERROR_HANDLING",
      configJson: ep.error_handling as unknown as Record<string, unknown>,
      enabled: true,
      priority: 0,
    });
  }
  return result;
}

async function doesCompiledRouteMatchPublished(
  env: AliasEnv,
  routeId: string,
  publishedRoute: RouteSpec
): Promise<boolean> {
  try {
    const compiled = await compileFromDatabase({ env });
    const currRoute = compiled.routes.find((r) => r.route_id === routeId);
    if (!currRoute) return false;
    return stableJson(currRoute) === stableJson(publishedRoute);
  } catch {
    return false;
  }
}

export async function discardDraftItemFromDatabase(params: {
  target: DiscardDraftTarget;
  env?: AliasEnv;
  actor: string;
  teamId?: string | null;
  canManageSecurity?: boolean;
}): Promise<{
  restoredVersion: number | null;
  mode: "exact" | "reconstructed" | "initial";
  target: DiscardDraftTarget;
  action: "reverted" | "removed" | "restored";
  revertedScopes?: string[];
}> {
  await ensureDatabaseSchema();
  const db = getDb();
  const env: AliasEnv = params.env ?? "DEV";
  const canManageSecurity = params.canManageSecurity ?? true;

  const [latestRow] = await db
    .select()
    .from(configSnapshots)
    .orderBy(desc(configSnapshots.version))
    .limit(1);

  const sourceState = latestRow?.sourceStateJson ?? null;
  const publishedSnapshot =
    (latestRow?.payloadJson as unknown as ConfigSnapshot | undefined) ?? null;

  // 1. GLOBAL_SECURITY
  if (params.target.kind === "GLOBAL_SECURITY") {
    if (!canManageSecurity) {
      throw new DiscardPermissionError(
        "Forbidden: discarding Global Security (Threat Protection) changes requires MANAGE_SECURITY privilege"
      );
    }

    const currentPolicies = await db.select().from(policies);
    const secPolicyIds = currentPolicies
      .filter((p) => isSecuritySensitivePolicy(p))
      .map((p) => p.id);

    if (!latestRow || !publishedSnapshot) {
      if (secPolicyIds.length > 0) {
        await db.delete(policies).where(inArray(policies.id, secPolicyIds));
      }
      await recordAuditLog({
        actor: params.actor,
        teamId: params.teamId ?? null,
        action: "DISCARD_DRAFT_ITEM",
        resourceType: "global_security",
        resourceId: "global",
        details: { restoredVersion: null, mode: "initial", action: "removed" },
      });
      return {
        restoredVersion: null,
        mode: "initial",
        target: params.target,
        action: "removed",
      };
    }

    if (sourceState && sourceState.version === 1) {
      const targetSecPolicies = sourceState.policies.filter((p) =>
        isSecuritySensitivePolicy(p)
      );
      await db.transaction(async (tx) => {
        if (secPolicyIds.length > 0) {
          await tx.delete(policies).where(inArray(policies.id, secPolicyIds));
        }
        if (targetSecPolicies.length > 0) {
          await tx.insert(policies).values(
            targetSecPolicies.map((p) => ({
              id: p.id,
              scopeType: p.scopeType,
              scopeId: p.scopeId,
              stage: p.stage,
              policyType: p.policyType,
              configJson: p.configJson,
              enabled: p.enabled,
              priority: p.priority,
            }))
          );
        }
      });

      await recordAuditLog({
        actor: params.actor,
        teamId: params.teamId ?? null,
        action: "DISCARD_DRAFT_ITEM",
        resourceType: "global_security",
        resourceId: "global",
        details: {
          restoredVersion: latestRow.version,
          mode: "exact",
          action: "reverted",
        },
      });
      return {
        restoredVersion: latestRow.version,
        mode: "exact",
        target: params.target,
        action: "reverted",
      };
    }

    // Legacy fallback reconstruction
    await db.transaction(async (tx) => {
      if (secPolicyIds.length > 0) {
        await tx.delete(policies).where(inArray(policies.id, secPolicyIds));
      }
      await tx.insert(policies).values({
        id: newId("pol"),
        scopeType: "GLOBAL",
        scopeId: null,
        stage: 1,
        policyType: "THREAT_PROTECTION",
        configJson: publishedSnapshot.global_threat_protection as unknown as Record<
          string,
          unknown
        >,
        enabled: true,
        priority: 0,
      });
    });

    await recordAuditLog({
      actor: params.actor,
      teamId: params.teamId ?? null,
      action: "DISCARD_DRAFT_ITEM",
      resourceType: "global_security",
      resourceId: "global",
      details: {
        restoredVersion: latestRow.version,
        mode: "reconstructed",
        action: "reverted",
      },
    });
    return {
      restoredVersion: latestRow.version,
      mode: "reconstructed",
      target: params.target,
      action: "reverted",
    };
  }

  // 2. ROUTE
  if (params.target.kind === "ROUTE") {
    const { routeId } = params.target;
    const publishedRoute =
      publishedSnapshot?.routes.find((r) => r.route_id === routeId) ?? null;

    // 2A. Route was ADDED in draft (not in published snapshot) -> delete draft route & its METHOD policies
    if (!publishedRoute) {
      const [existingRoute] = await db
        .select()
        .from(routes)
        .where(eq(routes.id, routeId))
        .limit(1);

      await db.transaction(async (tx) => {
        const allPolicies = await tx.select().from(policies);
        const methodPolicyIds = allPolicies
          .filter((p) =>
            existingRoute
              ? isMethodPolicyForRoute(p, existingRoute)
              : p.scopeType === "METHOD" && p.scopeId === routeId
          )
          .map((p) => p.id);
        if (methodPolicyIds.length > 0) {
          await tx.delete(policies).where(inArray(policies.id, methodPolicyIds));
        }
        await tx.delete(routes).where(eq(routes.id, routeId));
      });

      const mode: "exact" | "reconstructed" | "initial" = !latestRow
        ? "initial"
        : sourceState && sourceState.version === 1
          ? "exact"
          : "reconstructed";

      await recordAuditLog({
        actor: params.actor,
        teamId: params.teamId ?? null,
        action: "DISCARD_DRAFT_ITEM",
        resourceType: "route",
        resourceId: routeId,
        details: {
          restoredVersion: latestRow?.version ?? null,
          mode,
          action: "removed",
        },
      });
      return {
        restoredVersion: latestRow?.version ?? null,
        mode,
        target: params.target,
        action: "removed",
      };
    }

    // 2B. Route existed in published snapshot (MODIFIED or REMOVED)
    const [existingRoute] = await db
      .select()
      .from(routes)
      .where(eq(routes.id, routeId))
      .limit(1);
    const itemAction: "reverted" | "restored" = existingRoute ? "reverted" : "restored";
    const revertedScopes: string[] = ["METHOD"];

    if (sourceState && sourceState.version === 1) {
      const srcRoute = sourceState.routes.find((r) => r.id === routeId);
      const srcApi = srcRoute
        ? sourceState.apis.find((a) => a.id === srcRoute.apiId) ?? null
        : null;

      if (srcRoute) {
        const srcMethodPolicies = sourceState.policies.filter((p) =>
          isMethodPolicyForRoute(p, srcRoute)
        );

        await db.transaction(async (tx) => {
          if (srcApi) {
            await tx
              .insert(apis)
              .values({
                id: srcApi.id,
                name: srcApi.name,
                slug: srcApi.slug,
                version: srcApi.version,
                protocol: srcApi.protocol,
                basePath: srcApi.basePath,
                status: srcApi.status,
                openapiSpecJson: srcApi.openapiSpecJson,
                tags: srcApi.tags,
              })
              .onConflictDoUpdate({
                target: apis.id,
                set: {
                  protocol: srcApi.protocol,
                  status: srcApi.status,
                  updatedAt: new Date(),
                },
              });
          }

          await tx
            .insert(routes)
            .values({
              id: srcRoute.id,
              apiId: srcRoute.apiId,
              method: srcRoute.method,
              pathPattern: srcRoute.pathPattern,
              mockEnabled: srcRoute.mockEnabled,
              mockResponseJson: srcRoute.mockResponseJson,
            })
            .onConflictDoUpdate({
              target: routes.id,
              set: {
                apiId: srcRoute.apiId,
                method: srcRoute.method,
                pathPattern: srcRoute.pathPattern,
                mockEnabled: srcRoute.mockEnabled,
                mockResponseJson: srcRoute.mockResponseJson,
                updatedAt: new Date(),
              },
            });

          const currPolicies = await tx.select().from(policies);
          const toDeleteIds = currPolicies
            .filter(
              (p) =>
                isMethodPolicyForRoute(p, srcRoute) ||
                (existingRoute ? isMethodPolicyForRoute(p, existingRoute) : false)
            )
            .map((p) => p.id);
          if (toDeleteIds.length > 0) {
            await tx.delete(policies).where(inArray(policies.id, toDeleteIds));
          }
          if (srcMethodPolicies.length > 0) {
            const srcIds = srcMethodPolicies.map((p) => p.id);
            await tx.delete(policies).where(inArray(policies.id, srcIds));
            await tx.insert(policies).values(
              srcMethodPolicies.map((p) => ({
                id: p.id,
                scopeType: p.scopeType,
                scopeId: p.scopeId,
                stage: p.stage,
                policyType: p.policyType,
                configJson: p.configJson,
                enabled: p.enabled,
                priority: p.priority,
              }))
            );
          }
        });

        // If the compiled route still differs due to inherited RESOURCE, API, or GLOBAL (stage 2-8) policies,
        // escalate scope restoration step by step until this route matches the published baseline.
        let matched = await doesCompiledRouteMatchPublished(env, routeId, publishedRoute);

        if (!matched) {
          const srcResourcePolicies = sourceState.policies.filter((p) =>
            isResourcePolicyForRoute(p, srcRoute)
          );
          await db.transaction(async (tx) => {
            const currPolicies = await tx.select().from(policies);
            const currResourceIds = currPolicies
              .filter((p) => isResourcePolicyForRoute(p, srcRoute))
              .map((p) => p.id);
            if (currResourceIds.length > 0) {
              await tx.delete(policies).where(inArray(policies.id, currResourceIds));
            }
            if (srcResourcePolicies.length > 0) {
              await tx
                .delete(policies)
                .where(inArray(policies.id, srcResourcePolicies.map((p) => p.id)));
              await tx.insert(policies).values(
                srcResourcePolicies.map((p) => ({
                  id: p.id,
                  scopeType: p.scopeType,
                  scopeId: p.scopeId,
                  stage: p.stage,
                  policyType: p.policyType,
                  configJson: p.configJson,
                  enabled: p.enabled,
                  priority: p.priority,
                }))
              );
            }
          });
          revertedScopes.push("RESOURCE");
          matched = await doesCompiledRouteMatchPublished(env, routeId, publishedRoute);
        }

        if (!matched) {
          const srcApiPolicies = sourceState.policies.filter(
            (p) => p.scopeType === "API" && p.scopeId === srcRoute.apiId
          );
          await db.transaction(async (tx) => {
            const currPolicies = await tx.select().from(policies);
            const currApiIds = currPolicies
              .filter((p) => p.scopeType === "API" && p.scopeId === srcRoute.apiId)
              .map((p) => p.id);
            if (currApiIds.length > 0) {
              await tx.delete(policies).where(inArray(policies.id, currApiIds));
            }
            if (srcApiPolicies.length > 0) {
              await tx
                .delete(policies)
                .where(inArray(policies.id, srcApiPolicies.map((p) => p.id)));
              await tx.insert(policies).values(
                srcApiPolicies.map((p) => ({
                  id: p.id,
                  scopeType: p.scopeType,
                  scopeId: p.scopeId,
                  stage: p.stage,
                  policyType: p.policyType,
                  configJson: p.configJson,
                  enabled: p.enabled,
                  priority: p.priority,
                }))
              );
            }
          });
          revertedScopes.push("API");
          matched = await doesCompiledRouteMatchPublished(env, routeId, publishedRoute);
        }

        if (!matched) {
          const srcGlobalNonThreat = sourceState.policies.filter(
            (p) => p.scopeType === "GLOBAL" && !isSecuritySensitivePolicy(p)
          );
          await db.transaction(async (tx) => {
            const currPolicies = await tx.select().from(policies);
            const currGlobalIds = currPolicies
              .filter((p) => p.scopeType === "GLOBAL" && !isSecuritySensitivePolicy(p))
              .map((p) => p.id);
            if (currGlobalIds.length > 0) {
              await tx.delete(policies).where(inArray(policies.id, currGlobalIds));
            }
            if (srcGlobalNonThreat.length > 0) {
              await tx
                .delete(policies)
                .where(inArray(policies.id, srcGlobalNonThreat.map((p) => p.id)));
              await tx.insert(policies).values(
                srcGlobalNonThreat.map((p) => ({
                  id: p.id,
                  scopeType: p.scopeType,
                  scopeId: p.scopeId,
                  stage: p.stage,
                  policyType: p.policyType,
                  configJson: p.configJson,
                  enabled: p.enabled,
                  priority: p.priority,
                }))
              );
            }
          });
          revertedScopes.push("GLOBAL");
        }

        await recordAuditLog({
          actor: params.actor,
          teamId: params.teamId ?? null,
          action: "DISCARD_DRAFT_ITEM",
          resourceType: "route",
          resourceId: routeId,
          details: {
            restoredVersion: latestRow.version,
            mode: "exact",
            action: itemAction,
            revertedScopes,
          },
        });
        return {
          restoredVersion: latestRow.version,
          mode: "exact",
          target: params.target,
          action: itemAction,
          revertedScopes,
        };
      }
    }

    // Legacy fallback reconstruction for single route
    const [existingApi] = await db
      .select()
      .from(apis)
      .where(eq(apis.id, publishedRoute.api_id))
      .limit(1);

    await db.transaction(async (tx) => {
      if (!existingApi) {
        await tx.insert(apis).values({
          id: publishedRoute.api_id,
          name: publishedRoute.api_id,
          slug: publishedRoute.api_id.toLowerCase().replace(/[^a-z0-9-]+/g, "-"),
          version: "v1",
          protocol: publishedRoute.protocol ?? "REST",
          basePath: deriveBasePathFromRoute(publishedRoute.path_pattern),
          status: "ACTIVE",
          tags: [],
        });
      } else if (
        existingApi.status === "DEPRECATED" ||
        (publishedRoute.protocol && existingApi.protocol !== publishedRoute.protocol)
      ) {
        await tx
          .update(apis)
          .set({
            status: existingApi.status === "DEPRECATED" ? "ACTIVE" : existingApi.status,
            protocol: publishedRoute.protocol ?? existingApi.protocol,
            updatedAt: new Date(),
          })
          .where(eq(apis.id, existingApi.id));
      }

      const mockResponseJson = publishedRoute.mock?.enabled
        ? {
            status_code: publishedRoute.mock.status_code ?? 200,
            ...(publishedRoute.mock.headers ? { headers: publishedRoute.mock.headers } : {}),
            ...(publishedRoute.mock.body !== undefined
              ? { body: publishedRoute.mock.body }
              : {}),
            ...(publishedRoute.mock.rules && publishedRoute.mock.rules.length > 0
              ? { rules: publishedRoute.mock.rules }
              : {}),
          }
        : null;

      await tx
        .insert(routes)
        .values({
          id: publishedRoute.route_id,
          apiId: publishedRoute.api_id,
          method: publishedRoute.method,
          pathPattern: publishedRoute.path_pattern,
          mockEnabled: Boolean(publishedRoute.mock?.enabled),
          mockResponseJson,
        })
        .onConflictDoUpdate({
          target: routes.id,
          set: {
            apiId: publishedRoute.api_id,
            method: publishedRoute.method,
            pathPattern: publishedRoute.path_pattern,
            mockEnabled: Boolean(publishedRoute.mock?.enabled),
            mockResponseJson,
            updatedAt: new Date(),
          },
        });

      const currPolicies = await tx.select().from(policies);
      const pubRouteLike = {
        id: publishedRoute.route_id,
        apiId: publishedRoute.api_id,
        method: publishedRoute.method,
        pathPattern: publishedRoute.path_pattern,
      };
      const toDeleteIds = currPolicies
        .filter(
          (p) =>
            isMethodPolicyForRoute(p, pubRouteLike) ||
            (existingRoute ? isMethodPolicyForRoute(p, existingRoute) : false)
        )
        .map((p) => p.id);
      if (toDeleteIds.length > 0) {
        await tx.delete(policies).where(inArray(policies.id, toDeleteIds));
      }

      const reconstructed = buildReconstructedRoutePolicies(publishedRoute);
      if (reconstructed.length > 0) {
        await tx.insert(policies).values(reconstructed);
      }
    });

    await recordAuditLog({
      actor: params.actor,
      teamId: params.teamId ?? null,
      action: "DISCARD_DRAFT_ITEM",
      resourceType: "route",
      resourceId: routeId,
      details: {
        restoredVersion: latestRow?.version ?? null,
        mode: "reconstructed",
        action: itemAction,
        revertedScopes,
      },
    });
    return {
      restoredVersion: latestRow?.version ?? null,
      mode: "reconstructed",
      target: params.target,
      action: itemAction,
      revertedScopes,
    };
  }

  // 3. APPLICATION
  const { appId } = params.target;
  const publishedApp = publishedSnapshot?.applications?.[appId] ?? null;

  // 3A. Application was ADDED in draft -> delete draft app & its subscriptions
  if (!publishedApp) {
    await db.transaction(async (tx) => {
      await tx.delete(subscriptions).where(eq(subscriptions.applicationId, appId));
      await tx.delete(applications).where(eq(applications.id, appId));
    });

    const mode: "exact" | "reconstructed" | "initial" = !latestRow
      ? "initial"
      : sourceState && sourceState.version === 1
        ? "exact"
        : "reconstructed";

    await recordAuditLog({
      actor: params.actor,
      teamId: params.teamId ?? null,
      action: "DISCARD_DRAFT_ITEM",
      resourceType: "application",
      resourceId: appId,
      details: {
        restoredVersion: latestRow?.version ?? null,
        mode,
        action: "removed",
      },
    });
    return {
      restoredVersion: latestRow?.version ?? null,
      mode,
      target: params.target,
      action: "removed",
    };
  }

  // 3B. Application existed in published snapshot (MODIFIED or REMOVED)
  const [existingApp] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, appId))
    .limit(1);
  const appAction: "reverted" | "restored" =
    existingApp && existingApp.status === "ACTIVE" ? "reverted" : "restored";

  if (sourceState && sourceState.version === 1) {
    const srcApp = sourceState.applications.find((a) => a.id === appId);
    if (srcApp) {
      const srcAppSubs = sourceState.subscriptions.filter((s) => s.applicationId === appId);
      const srcPlanIds = new Set(srcAppSubs.map((s) => s.planId));
      const srcPlans = sourceState.plans.filter((pl) => srcPlanIds.has(pl.id));
      const srcPkgIds = new Set(srcPlans.map((pl) => pl.packageId));
      const srcPkgs = sourceState.packages.filter((pkg) => srcPkgIds.has(pkg.id));

      await db.transaction(async (tx) => {
        await tx
          .insert(applications)
          .values({
            id: srcApp.id,
            name: srcApp.name,
            ownerTeamId: srcApp.ownerTeamId,
            apiKeyHash: srcApp.apiKeyHash,
            apiKeyEntries: srcApp.apiKeyEntries,
            oauthClientId: srcApp.oauthClientId,
            allowedIps: srcApp.allowedIps,
            status: srcApp.status,
          })
          .onConflictDoUpdate({
            target: applications.id,
            set: {
              name: srcApp.name,
              ownerTeamId: srcApp.ownerTeamId,
              apiKeyHash: srcApp.apiKeyHash,
              apiKeyEntries: srcApp.apiKeyEntries,
              oauthClientId: srcApp.oauthClientId,
              allowedIps: srcApp.allowedIps,
              status: srcApp.status,
              updatedAt: new Date(),
            },
          });

        for (const pkg of srcPkgs) {
          await tx
            .insert(packages)
            .values({
              id: pkg.id,
              name: pkg.name,
              description: pkg.description,
              apiIds: pkg.apiIds,
              status: pkg.status,
            })
            .onConflictDoUpdate({
              target: packages.id,
              set: {
                name: pkg.name,
                description: pkg.description,
                apiIds: pkg.apiIds,
                status: pkg.status,
                updatedAt: new Date(),
              },
            });
        }

        for (const pl of srcPlans) {
          await tx
            .insert(plans)
            .values({
              id: pl.id,
              packageId: pl.packageId,
              name: pl.name,
              rateLimitRpm: pl.rateLimitRpm,
              monthlyQuota: pl.monthlyQuota,
              priceMonthlyCents: pl.priceMonthlyCents,
              status: pl.status,
            })
            .onConflictDoUpdate({
              target: plans.id,
              set: {
                packageId: pl.packageId,
                name: pl.name,
                rateLimitRpm: pl.rateLimitRpm,
                monthlyQuota: pl.monthlyQuota,
                priceMonthlyCents: pl.priceMonthlyCents,
                status: pl.status,
                updatedAt: new Date(),
              },
            });
        }

        await tx.delete(subscriptions).where(eq(subscriptions.applicationId, appId));
        if (srcAppSubs.length > 0) {
          await tx.insert(subscriptions).values(
            srcAppSubs.map((sub) => ({
              id: sub.id,
              applicationId: sub.applicationId,
              planId: sub.planId,
              status: sub.status,
            }))
          );
        }
      });

      await recordAuditLog({
        actor: params.actor,
        teamId: params.teamId ?? null,
        action: "DISCARD_DRAFT_ITEM",
        resourceType: "application",
        resourceId: appId,
        details: {
          restoredVersion: latestRow.version,
          mode: "exact",
          action: appAction,
        },
      });
      return {
        restoredVersion: latestRow.version,
        mode: "exact",
        target: params.target,
        action: appAction,
      };
    }
  }

  // Legacy fallback reconstruction for single application
  const nowIso = new Date().toISOString();
  const entries =
    Array.isArray(publishedApp.api_key_entries) && publishedApp.api_key_entries.length > 0
      ? publishedApp.api_key_entries.map((entry, idx) => ({
          id: `key_${idx + 1}`,
          hash: entry.hash,
          createdAt: nowIso,
          expiresAt: entry.expires_at ?? null,
        }))
      : (publishedApp.api_key_hashes ?? []).map((hash, idx) => ({
          id: `key_${idx + 1}`,
          hash,
          createdAt: nowIso,
          expiresAt: null,
        }));

  const [existingPlans, existingAppSubs] = await Promise.all([
    db.select().from(plans),
    db.select().from(subscriptions).where(eq(subscriptions.applicationId, appId)),
  ]);
  const activePlanMap = new Map(
    existingPlans.filter((pl) => pl.status === "ACTIVE").map((pl) => [pl.id, pl])
  );
  let currRpm: number | undefined;
  let currMonthly: number | undefined;
  for (const sub of existingAppSubs) {
    if (sub.status !== "ACTIVE") continue;
    const pl = activePlanMap.get(sub.planId);
    if (!pl) continue;
    currRpm = currRpm === undefined ? pl.rateLimitRpm : Math.max(currRpm, pl.rateLimitRpm);
    currMonthly =
      currMonthly === undefined ? pl.monthlyQuota : Math.max(currMonthly, pl.monthlyQuota);
  }
  const needsQuotaSync =
    currRpm !== publishedApp.plan_rate_limit_rpm ||
    currMonthly !== publishedApp.plan_monthly_quota;

  await db.transaction(async (tx) => {
    await tx
      .insert(applications)
      .values({
        id: appId,
        name: existingApp?.name ?? appId,
        ownerTeamId: existingApp?.ownerTeamId ?? null,
        apiKeyHash: entries[0]?.hash ?? publishedApp.api_key_hashes?.[0] ?? null,
        apiKeyEntries: entries,
        oauthClientId: existingApp?.oauthClientId ?? null,
        allowedIps: Array.isArray(existingApp?.allowedIps) ? existingApp.allowedIps : [],
        status: "ACTIVE",
      })
      .onConflictDoUpdate({
        target: applications.id,
        set: {
          apiKeyHash: entries[0]?.hash ?? publishedApp.api_key_hashes?.[0] ?? null,
          apiKeyEntries: entries,
          status: "ACTIVE",
          updatedAt: new Date(),
        },
      });

    if (needsQuotaSync) {
      await tx.delete(subscriptions).where(eq(subscriptions.applicationId, appId));
      if (
        publishedApp.plan_rate_limit_rpm !== undefined ||
        publishedApp.plan_monthly_quota !== undefined
      ) {
        const pkgId = newId("pkg");
        const planId = newId("pln");
        await tx.insert(packages).values({
          id: pkgId,
          name: `Restored Snapshot v${latestRow?.version ?? 0} (${pkgId.slice(-6)})`,
          description: `Reconstructed plan quota for application ${appId}`,
          apiIds: [],
          status: "ACTIVE",
        });
        await tx.insert(plans).values({
          id: planId,
          packageId: pkgId,
          name: `Restored Plan (${publishedApp.plan_rate_limit_rpm ?? 60} RPM)`,
          rateLimitRpm: publishedApp.plan_rate_limit_rpm ?? 60,
          monthlyQuota: publishedApp.plan_monthly_quota ?? 100000,
          priceMonthlyCents: 0,
          status: "ACTIVE",
        });
        await tx.insert(subscriptions).values({
          id: newId("sub"),
          applicationId: appId,
          planId,
          status: "ACTIVE",
        });
      }
    }
  });

  await recordAuditLog({
    actor: params.actor,
    teamId: params.teamId ?? null,
    action: "DISCARD_DRAFT_ITEM",
    resourceType: "application",
    resourceId: appId,
    details: {
      restoredVersion: latestRow?.version ?? null,
      mode: "reconstructed",
      action: appAction,
    },
  });
  return {
    restoredVersion: latestRow?.version ?? null,
    mode: "reconstructed",
    target: params.target,
    action: appAction,
  };
}
