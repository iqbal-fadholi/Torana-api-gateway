import {
  STAGE_DEFINITIONS,
  type ApiRecord,
  type DesignerTarget,
  type PolicyRecord,
  type PolicyScopeType,
  type RouteRecord,
} from "../types";

export const SCOPE_RANK: Record<PolicyScopeType, number> = {
  API: 1,
  RESOURCE: 2,
  METHOD: 3,
  GLOBAL: 4,
};

export const STAGE_ICON_TONES: Record<number, string> = {
  1: "bg-red-50 text-red-700 border-red-200/70",
  2: "bg-sky-50 text-sky-700 border-sky-200/70",
  3: "bg-indigo-50 text-indigo-700 border-indigo-200/70",
  4: "bg-emerald-50 text-emerald-700 border-emerald-200/70",
  5: "bg-purple-50 text-purple-700 border-purple-200/70",
  6: "bg-amber-50 text-amber-800 border-amber-200/70",
  7: "bg-teal-50 text-teal-700 border-teal-200/70",
  8: "bg-rose-50 text-rose-700 border-rose-200/70",
};

export function scopeLabel(scopeType: PolicyScopeType | null): string {
  switch (scopeType) {
    case "METHOD":
      return "Route Override";
    case "RESOURCE":
      return "Resource";
    case "API":
      return "API Default";
    case "GLOBAL":
      return "Legacy Global";
    default:
      return "Best Practice";
  }
}

export function scopeBadgeVariant(
  scopeType: PolicyScopeType | null
): "secondary" | "warning" | "outline" {
  switch (scopeType) {
    case "RESOURCE":
      return "warning";
    case "METHOD":
      return "outline";
    default:
      return "secondary";
  }
}

export function matchesTarget(
  policy: PolicyRecord,
  target: DesignerTarget,
  routes: RouteRecord[]
): boolean {
  if (policy.scopeType === "GLOBAL") {
    return false;
  }
  if (target.kind === "API") {
    return policy.scopeType === "API" && policy.scopeId === target.apiId;
  }
  const route = routes.find((r) => r.id === target.routeId);
  if (!route) return false;
  switch (policy.scopeType) {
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

export function defaultScopeForTarget(
  _stage: number,
  target: DesignerTarget
): {
  scopeType: PolicyScopeType;
  scopeId: string | null;
} {
  if (target.kind === "API") {
    return { scopeType: "API", scopeId: target.apiId };
  }
  return { scopeType: "METHOD", scopeId: target.routeId };
}

export function resolveScopeId(
  scopeType: PolicyScopeType,
  target: DesignerTarget,
  routes: RouteRecord[]
): string | null {
  if (scopeType === "GLOBAL") return null;
  if (target.kind === "ROUTE") {
    const route = routes.find((r) => r.id === target.routeId);
    if (!route) return null;
    if (scopeType === "API") return route.apiId;
    if (scopeType === "RESOURCE") return `${route.apiId}:${route.pathPattern}`;
    return route.id;
  }
  if (scopeType === "API") return target.apiId;
  const firstRoute = routes.find((r) => r.apiId === target.apiId);
  if (scopeType === "RESOURCE" && firstRoute) {
    return `${target.apiId}:${firstRoute.pathPattern}`;
  }
  if (scopeType === "METHOD" && firstRoute) {
    return firstRoute.id;
  }
  return target.apiId;
}

export type AuthPreset = "JWT_API_KEY" | "API_KEY" | "JWT" | "OAUTH2" | "BASIC" | "IP";
export type AuthMethodName = "API_KEY" | "JWT" | "OAUTH2" | "BASIC" | "IP";

const VALID_AUTH_METHODS = new Set<AuthMethodName>([
  "API_KEY",
  "JWT",
  "OAUTH2",
  "BASIC",
  "IP",
]);

const VALID_LOOKUP_MODES = new Set(["REGISTERED_APPS", "GLOBAL_APPS", "DEFAULT_APP"]);

export interface AuthMethodCapabilities {
  methods: AuthMethodName[];
  preset: AuthPreset;
  hasApiKey: boolean;
  hasJwt: boolean;
  hasOauth2: boolean;
  hasTokenAuth: boolean;
  hasBasic: boolean;
  hasIp: boolean;
  isIpOnly: boolean;
  usesLookupMode: boolean;
}

export function normalizeAuthMethods(methods: unknown): AuthMethodName[] {
  if (!Array.isArray(methods)) return ["API_KEY"];
  const seen = new Set<AuthMethodName>();
  const normalized: AuthMethodName[] = [];
  for (const item of methods) {
    const val = String(item).trim().toUpperCase() as AuthMethodName;
    if (VALID_AUTH_METHODS.has(val) && !seen.has(val)) {
      seen.add(val);
      normalized.push(val);
    }
  }
  return normalized.length > 0 ? normalized : ["API_KEY"];
}

export function methodsToPreset(methods: unknown): AuthPreset {
  const arr = normalizeAuthMethods(methods);
  if (arr.includes("JWT") && arr.includes("API_KEY")) return "JWT_API_KEY";
  if (arr.includes("JWT")) return "JWT";
  if (arr.includes("OAUTH2")) return "OAUTH2";
  if (arr.includes("BASIC")) return "BASIC";
  if (arr.includes("IP")) return "IP";
  return "API_KEY";
}

export function presetToMethods(preset: AuthPreset): AuthMethodName[] {
  switch (preset) {
    case "JWT_API_KEY":
      return ["JWT", "API_KEY"];
    case "JWT":
      return ["JWT"];
    case "OAUTH2":
      return ["OAUTH2"];
    case "BASIC":
      return ["BASIC"];
    case "IP":
      return ["IP"];
    case "API_KEY":
    default:
      return ["API_KEY"];
  }
}

export function getAuthMethodCapabilities(methods: unknown): AuthMethodCapabilities {
  const normalized = normalizeAuthMethods(methods);
  const hasApiKey = normalized.includes("API_KEY");
  const hasJwt = normalized.includes("JWT");
  const hasOauth2 = normalized.includes("OAUTH2");
  const hasTokenAuth = hasJwt || hasOauth2;
  const hasBasic = normalized.includes("BASIC");
  const hasIp = normalized.includes("IP");
  const isIpOnly = hasIp && !hasApiKey && !hasTokenAuth && !hasBasic;

  return {
    methods: normalized,
    preset: methodsToPreset(normalized),
    hasApiKey,
    hasJwt,
    hasOauth2,
    hasTokenAuth,
    hasBasic,
    hasIp,
    isIpOnly,
    usesLookupMode: !isIpOnly,
  };
}

/**
 * Normalizes a Stage 3 (Identify & Authorize) config object so it only retains
 * parameters applicable to the active auth methods (optionally switching to `nextPreset`).
 */
export function normalizeStage3Config(
  rawConfig: Record<string, unknown>,
  nextPreset?: AuthPreset
): Record<string, unknown> {
  const prevCaps = getAuthMethodCapabilities(rawConfig.methods);
  const nextMethods = nextPreset
    ? presetToMethods(nextPreset)
    : normalizeAuthMethods(rawConfig.methods);
  const caps = getAuthMethodCapabilities(nextMethods);

  const next: Record<string, unknown> = {
    methods: caps.methods,
  };

  if (caps.usesLookupMode) {
    const rawLookup = typeof rawConfig.lookup_mode === "string" ? rawConfig.lookup_mode : "";
    const lookupMode = VALID_LOOKUP_MODES.has(rawLookup) ? rawLookup : "REGISTERED_APPS";
    next.lookup_mode = lookupMode;

    if (lookupMode === "REGISTERED_APPS") {
      next.allowed_app_ids = Array.isArray(rawConfig.allowed_app_ids)
        ? rawConfig.allowed_app_ids.map(String).filter((s) => s.trim().length > 0)
        : [];
    }
  }

  if (caps.hasApiKey) {
    const header =
      typeof rawConfig.api_key_header === "string" && rawConfig.api_key_header.trim().length > 0
        ? rawConfig.api_key_header
        : "X-API-Key";
    next.api_key_header = header;
  }

  if (caps.hasTokenAuth) {
    next.jwks_uri = typeof rawConfig.jwks_uri === "string" ? rawConfig.jwks_uri : "";
    if (typeof rawConfig.jwt_issuer === "string" && rawConfig.jwt_issuer.trim().length > 0) {
      next.jwt_issuer = rawConfig.jwt_issuer;
    }
    if (typeof rawConfig.jwt_audience === "string" && rawConfig.jwt_audience.trim().length > 0) {
      next.jwt_audience = rawConfig.jwt_audience;
    }
    if (Array.isArray(rawConfig.required_scopes)) {
      const scopes = rawConfig.required_scopes.map(String).filter((s) => s.trim().length > 0);
      if (scopes.length > 0) {
        next.required_scopes = scopes;
      }
    }
    if (
      rawConfig.required_claims !== null &&
      typeof rawConfig.required_claims === "object" &&
      !Array.isArray(rawConfig.required_claims)
    ) {
      const entries = Object.entries(rawConfig.required_claims as Record<string, unknown>);
      if (entries.length > 0) {
        next.required_claims = Object.fromEntries(entries);
      }
    }
  }

  if (caps.hasBasic) {
    if (
      rawConfig.basic_users !== null &&
      typeof rawConfig.basic_users === "object" &&
      !Array.isArray(rawConfig.basic_users)
    ) {
      const cleanedUsers = Object.fromEntries(
        Object.entries(rawConfig.basic_users as Record<string, unknown>).filter(
          ([, v]) => typeof v === "string"
        )
      );
      next.basic_users = cleanedUsers;
    } else {
      next.basic_users = {};
    }
  }

  const rawIps = Array.isArray(rawConfig.allowed_ips)
    ? rawConfig.allowed_ips.map(String).filter((s) => s.trim().length > 0)
    : [];
  if (caps.hasIp) {
    next.allowed_ips = rawIps;
  } else if (!(nextPreset && prevCaps.isIpOnly) && rawIps.length > 0) {
    // Preserve optional per-route IP allowlist restriction when switching among non-IP methods
    next.allowed_ips = rawIps;
  }

  return next;
}

/**
 * Cleans empty/blank optional fields from Stage 3 config before saving from Form View.
 */
export function cleanStage3ConfigForSave(
  rawConfig: Record<string, unknown>
): Record<string, unknown> {
  const normalized = normalizeStage3Config(rawConfig);
  const cleaned: Record<string, unknown> = { ...normalized };

  if (typeof cleaned.api_key_header === "string") {
    cleaned.api_key_header = cleaned.api_key_header.trim() || "X-API-Key";
  }
  if (typeof cleaned.jwks_uri === "string") {
    const trimmed = cleaned.jwks_uri.trim();
    if (trimmed.length > 0) {
      cleaned.jwks_uri = trimmed;
    } else {
      delete cleaned.jwks_uri;
    }
  }
  if (typeof cleaned.jwt_issuer === "string") {
    const trimmed = cleaned.jwt_issuer.trim();
    if (trimmed.length > 0) cleaned.jwt_issuer = trimmed;
    else delete cleaned.jwt_issuer;
  }
  if (typeof cleaned.jwt_audience === "string") {
    const trimmed = cleaned.jwt_audience.trim();
    if (trimmed.length > 0) cleaned.jwt_audience = trimmed;
    else delete cleaned.jwt_audience;
  }
  if (
    cleaned.basic_users !== null &&
    typeof cleaned.basic_users === "object" &&
    !Array.isArray(cleaned.basic_users)
  ) {
    cleaned.basic_users = Object.fromEntries(
      Object.entries(cleaned.basic_users as Record<string, unknown>)
        .map(([k, v]) => [k.trim(), typeof v === "string" ? v.trim() : ""] as const)
        .filter(([k, v]) => k.length > 0 && v.length > 0)
    );
  }
  if (
    cleaned.required_claims !== null &&
    typeof cleaned.required_claims === "object" &&
    !Array.isArray(cleaned.required_claims)
  ) {
    const validClaims = Object.entries(cleaned.required_claims as Record<string, unknown>).filter(
      ([k]) => k.trim().length > 0
    );
    if (validClaims.length > 0) {
      cleaned.required_claims = Object.fromEntries(
        validClaims.map(([k, v]) => [k.trim(), v])
      );
    } else {
      delete cleaned.required_claims;
    }
  }

  return cleaned;
}

/**
 * Hydrates a stage's draft config without polluting Stage 3 with unrelated default fields
 * from other auth methods.
 */
export function hydrateStageDraftConfig(
  stage: number,
  defaultConfig: Record<string, unknown>,
  existingConfig?: Record<string, unknown> | null
): Record<string, unknown> {
  if (stage === 3) {
    return normalizeStage3Config(existingConfig ?? defaultConfig);
  }
  return existingConfig ? { ...defaultConfig, ...existingConfig } : { ...defaultConfig };
}

export interface OverrideReference {
  policyId: string;
  scopeType: PolicyScopeType;
  label: string;
  target: DesignerTarget;
}

export interface StageOverrideStatus {
  /** True when the current level defines an enabled policy that overrides a higher level's setting */
  overridesHigher: boolean;
  /** Badge label shown when current level overrides higher level(s), e.g. "Overrides API", "Overrides Global" */
  overridesHigherLabel: string | null;
  /** True when an enabled Global policy is also active alongside a lower-level policy (Global > Method > Resource > API) */
  globalTakesPrecedence: boolean;
  /** Higher-level enabled policies present on this stage */
  higherLevelPolicies: OverrideReference[];
  /** Inner / child-level enabled policies configured inside the current target */
  childOverrides: OverrideReference[];
  /** True when current level (or its inherited parent) has an active setting AND inner levels define overrides */
  hasActiveSettingOverriddenByChildren: boolean;
  /** Badge label shown when inner levels define overrides or custom rules, e.g. "Overridden by 2 routes", "Overridden (1 API, 2 routes)", "Custom (1 route)" */
  overriddenByChildrenLabel: string | null;
}

function matchesRouteScope(policy: PolicyRecord, route: RouteRecord): boolean {
  if (policy.scopeType === "METHOD") {
    return (
      policy.scopeId === route.id ||
      policy.scopeId === `${route.method.toUpperCase()}:${route.pathPattern}`
    );
  }
  if (policy.scopeType === "RESOURCE") {
    return (
      policy.scopeId === `${route.apiId}:${route.pathPattern}` ||
      policy.scopeId === route.pathPattern
    );
  }
  return false;
}

function formatChildBreakdown(apiCount: number, routeCount: number): string {
  const parts: string[] = [];
  if (apiCount > 0) {
    parts.push(`${apiCount} ${apiCount === 1 ? "API" : "APIs"}`);
  }
  if (routeCount > 0) {
    parts.push(`${routeCount} ${routeCount === 1 ? "route" : "routes"}`);
  }
  return parts.join(", ");
}

/**
 * Computes the bidirectional 2-level (API Default -> Route/Method Override) override status for a single stage:
 * - Upward: whether the current Route target defines an override on top of the parent API's setting
 * - Downward: whether Route(s) inside the current API define overrides for this stage
 */
export function computeStageOverrideStatus(params: {
  stage: number;
  target: DesignerTarget;
  policies: PolicyRecord[];
  apis: ApiRecord[];
  routes: RouteRecord[];
}): StageOverrideStatus {
  const { stage, target, policies, apis, routes } = params;
  const enabledStagePolicies = policies.filter(
    (p) => p.stage === stage && p.enabled && p.scopeType !== "GLOBAL"
  );

  const higherLevelPolicies: OverrideReference[] = [];
  const childOverrides: OverrideReference[] = [];

  if (target.kind === "API") {
    const apiPolicies = enabledStagePolicies.filter(
      (p) => p.scopeType === "API" && p.scopeId === target.apiId
    );
    const hasApiSetting = apiPolicies.length > 0;
    const hasDefaultSetting = hasApiSetting || stage === 1 || stage === 7 || stage === 8;
    const apiRoutes = routes.filter((r) => r.apiId === target.apiId);

    const seenPolicyIds = new Set<string>();
    for (const p of enabledStagePolicies) {
      if (p.scopeType !== "METHOD" && p.scopeType !== "RESOURCE") continue;
      if (seenPolicyIds.has(p.id)) continue;
      const matchedRoute = apiRoutes.find((r) => matchesRouteScope(p, r));
      if (!matchedRoute) continue;
      seenPolicyIds.add(p.id);
      childOverrides.push({
        policyId: p.id,
        scopeType: p.scopeType,
        label:
          p.scopeType === "RESOURCE"
            ? `Resource · ${matchedRoute.pathPattern}`
            : `${matchedRoute.method} ${matchedRoute.pathPattern}`,
        target: { kind: "ROUTE", routeId: matchedRoute.id },
      });
    }

    const hasActiveSettingOverriddenByChildren =
      hasDefaultSetting && childOverrides.length > 0;
    const routeBreakdown = formatChildBreakdown(0, childOverrides.length);
    const overriddenByChildrenLabel =
      childOverrides.length === 0
        ? null
        : hasDefaultSetting
          ? `Overridden by ${routeBreakdown}`
          : `Custom (${routeBreakdown})`;

    return {
      overridesHigher: false,
      overridesHigherLabel: null,
      globalTakesPrecedence: false,
      higherLevelPolicies,
      childOverrides,
      hasActiveSettingOverriddenByChildren,
      overriddenByChildrenLabel,
    };
  }

  // target.kind === "ROUTE"
  const route = routes.find((r) => r.id === target.routeId);
  if (!route) {
    return {
      overridesHigher: false,
      overridesHigherLabel: null,
      globalTakesPrecedence: false,
      higherLevelPolicies,
      childOverrides,
      hasActiveSettingOverriddenByChildren: false,
      overriddenByChildrenLabel: null,
    };
  }

  const parentApi = apis.find((a) => a.id === route.apiId);
  const apiPolicies = enabledStagePolicies.filter(
    (p) => p.scopeType === "API" && p.scopeId === route.apiId
  );
  const routeLevelPolicies = enabledStagePolicies.filter((p) => matchesRouteScope(p, route));

  const hasApiSetting = apiPolicies.length > 0;
  const hasRouteSetting = routeLevelPolicies.length > 0;

  if (hasRouteSetting) {
    for (const ap of apiPolicies) {
      higherLevelPolicies.push({
        policyId: ap.id,
        scopeType: "API",
        label: parentApi ? `API · ${parentApi.name}` : "API Default",
        target: { kind: "API", apiId: route.apiId },
      });
    }
  }

  const overridesApi = hasRouteSetting && hasApiSetting;

  return {
    overridesHigher: overridesApi,
    overridesHigherLabel: overridesApi ? "Overrides API" : null,
    globalTakesPrecedence: false,
    higherLevelPolicies,
    childOverrides,
    hasActiveSettingOverriddenByChildren: false,
    overriddenByChildrenLabel: null,
  };
}

export interface TargetOverrideSummary {
  overriddenByChildrenStages: number;
  overridesHigherStages: number;
  customChildrenOnlyStages: number;
}

export function summarizeOverridesForTarget(params: {
  target: DesignerTarget;
  policies: PolicyRecord[];
  apis: ApiRecord[];
  routes: RouteRecord[];
}): TargetOverrideSummary {
  let overriddenByChildrenStages = 0;
  let overridesHigherStages = 0;
  let customChildrenOnlyStages = 0;

  for (const def of STAGE_DEFINITIONS) {
    const status = computeStageOverrideStatus({
      stage: def.stage,
      ...params,
    });
    if (status.hasActiveSettingOverriddenByChildren) {
      overriddenByChildrenStages += 1;
    } else if (status.childOverrides.length > 0) {
      customChildrenOnlyStages += 1;
    }
    if (status.overridesHigher) {
      overridesHigherStages += 1;
    }
  }

  return {
    overriddenByChildrenStages,
    overridesHigherStages,
    customChildrenOnlyStages,
  };
}

export function describePolicyOrigin(
  target: DesignerTarget,
  activeRec: PolicyRecord | null,
  anyRec: PolicyRecord | null,
  stage: number,
  apis: ApiRecord[],
  routes: RouteRecord[]
): string {
  const rec = activeRec ?? anyRec;
  if (!rec) {
    if (stage === 1 || stage === 7 || stage === 8) {
      return "Best-practice default active — edit to customize";
    }
    return "Not configured — edit or apply a preset";
  }

  const statePrefix = rec.enabled ? "" : "Disabled · ";

  if (rec.scopeType === "API") {
    const api = apis.find((a) => a.id === rec.scopeId);
    const apiName = api?.name ?? "API";
    if (target.kind === "API") {
      const count = routes.filter((r) => r.apiId === target.apiId).length;
      return `${statePrefix}Defined on this API (${count} ${count === 1 ? "route" : "routes"})`;
    }
    return `${statePrefix}Inherited from API · ${apiName}`;
  }

  if (rec.scopeType === "RESOURCE") {
    return `${statePrefix}Defined on path resource`;
  }

  return `${statePrefix}Defined on this Route`;
}

export function describeSaveScopePreview(
  scopeType: PolicyScopeType,
  target: DesignerTarget,
  apis: ApiRecord[],
  routes: RouteRecord[]
): string {
  if (scopeType === "API") {
    const apiId =
      target.kind === "API"
        ? target.apiId
        : routes.find((r) => r.id === target.routeId)?.apiId;
    const api = apis.find((a) => a.id === apiId);
    const count = api ? routes.filter((r) => r.apiId === api.id).length : 0;
    return api
      ? `Entire API: ${api.name} (${count} ${count === 1 ? "route" : "routes"})`
      : "Entire API";
  }
  const route =
    target.kind === "ROUTE"
      ? routes.find((r) => r.id === target.routeId)
      : routes.find((r) => r.apiId === target.apiId);
  return route ? `Route Override: ${route.method} ${route.pathPattern}` : "Route Override";
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

function formatTimeoutShort(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms";
  if (ms >= 1000 && ms % 1000 === 0) return `${ms / 1000}s`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${ms}ms`;
}

/**
 * Generates a compact, human-readable metric summary chip for a pipeline node box.
 */
export function formatStageMetricSummary(
  stage: number,
  config: Record<string, unknown> | null | undefined,
  isOn: boolean
): string {
  if (!isOn) {
    return stage === 5 ? "No upstream" : "Bypassed";
  }
  const c = config ?? {};

  switch (stage) {
    case 1: {
      const maxBytes = typeof c.max_body_bytes === "number" ? c.max_body_bytes : 1048576;
      const rps = typeof c.global_rps_limit === "number" ? c.global_rps_limit : null;
      const denied = Array.isArray(c.ip_denylist) ? c.ip_denylist.length : 0;
      const parts = [formatByteSize(maxBytes)];
      if (rps && rps > 0) parts.push(`${rps} rps`);
      else if (denied > 0) parts.push(`${denied} denied IP`);
      return parts.join(" · ");
    }
    case 2: {
      const reqHttps = Boolean(c.require_https);
      if (!reqHttps) return "HTTP allowed";
      const action = String(c.on_plain_http ?? "REJECT_403");
      return action.includes("REDIRECT") ? "HTTPS · 308" : "HTTPS · 403";
    }
    case 3: {
      const methods = normalizeAuthMethods(c.methods);
      const labels = methods.map((m) => {
        switch (m) {
          case "API_KEY":
            return "API Key";
          case "OAUTH2":
            return "OAuth2";
          case "BASIC":
            return "Basic";
          case "IP":
            return "IP";
          default:
            return "JWT";
        }
      });
      return labels.join(" + ");
    }
    case 4: {
      const setCount =
        c.set_headers && typeof c.set_headers === "object" && !Array.isArray(c.set_headers)
          ? Object.keys(c.set_headers as Record<string, unknown>).length
          : 0;
      const stripCount = Array.isArray(c.strip_headers) ? c.strip_headers.length : 0;
      const validate = Boolean(c.validate_openapi);
      const parts: string[] = [];
      if (validate) parts.push("OpenAPI");
      if (setCount > 0) parts.push(`+${setCount} hdr`);
      if (stripCount > 0) parts.push(`-${stripCount} hdr`);
      return parts.length > 0 ? parts.join(" · ") : "Pass-through";
    }
    case 5: {
      const strategy = String(c.strategy ?? "STRAIGHT_THROUGH").toUpperCase();
      const upstreams = Array.isArray(c.upstreams) ? c.upstreams.length : 1;
      const readMs = typeof c.read_timeout_ms === "number" ? c.read_timeout_ms : 5000;
      const stratLabel =
        strategy === "LOAD_BALANCER"
          ? `LB (${Math.max(1, upstreams)})`
          : strategy === "CONDITIONAL"
            ? "Conditional"
            : "Direct";
      return `${stratLabel} · ${formatTimeoutShort(readMs)}`;
    }
    case 6: {
      const rateLimits = Array.isArray(c.rate_limits)
        ? (c.rate_limits as Array<Record<string, unknown>>)
        : [];
      const firstRl = rateLimits[0];
      const cache =
        c.cache && typeof c.cache === "object" ? (c.cache as Record<string, unknown>) : null;
      const parts: string[] = [];
      if (firstRl && typeof firstRl.limit === "number") {
        const win = typeof firstRl.window_secs === "number" ? firstRl.window_secs : 60;
        parts.push(`${firstRl.limit}/${win}s`);
      }
      if (cache?.enabled) {
        const ttl = typeof cache.ttl_secs === "number" ? cache.ttl_secs : 30;
        parts.push(`Cache ${ttl}s`);
      }
      if (parts.length === 0) {
        const log =
          c.log_invocation && typeof c.log_invocation === "object"
            ? (c.log_invocation as Record<string, unknown>)
            : null;
        return log?.enabled === false ? "Configured" : "Access Log";
      }
      return parts.join(" · ");
    }
    case 7: {
      const cors =
        c.cors && typeof c.cors === "object" ? (c.cors as Record<string, unknown>) : null;
      const stripCount = Array.isArray(c.strip_headers) ? c.strip_headers.length : 2;
      const maskFields =
        Array.isArray(c.mask_fields) && c.mask_fields.length > 0 ? c.mask_fields.length : 0;
      const parts: string[] = [];
      if (cors) parts.push("CORS");
      if (maskFields > 0) parts.push(`Mask ${maskFields}`);
      else if (stripCount > 0) parts.push(`Strip ${stripCount}`);
      return parts.length > 0 ? parts.join(" · ") : "CORS · Sanitize";
    }
    case 8: {
      const fmt = String(c.format ?? "RFC7807");
      const safe = c.hide_upstream_details !== false;
      return `${fmt === "RFC7807" ? "RFC 7807" : fmt}${safe ? " · Safe" : ""}`;
    }
    default:
      return "Active";
  }
}
