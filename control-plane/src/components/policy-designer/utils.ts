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
    case "GLOBAL":
      return "Global";
    case "METHOD":
      return "Method Override";
    case "RESOURCE":
      return "Resource";
    case "API":
      return "API";
    default:
      return "Default";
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
  if (target.kind === "GLOBAL") {
    return policy.scopeType === "GLOBAL";
  }
  if (target.kind === "API") {
    if (policy.scopeType === "GLOBAL") return policy.scopeId === null || policy.scopeId === "";
    return policy.scopeType === "API" && policy.scopeId === target.apiId;
  }
  const route = routes.find((r) => r.id === target.routeId);
  if (!route) return policy.scopeType === "GLOBAL";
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

export function defaultScopeForTarget(
  stage: number,
  target: DesignerTarget
): {
  scopeType: PolicyScopeType;
  scopeId: string | null;
} {
  if (target.kind === "GLOBAL" || stage === 1) {
    return { scopeType: "GLOBAL", scopeId: null };
  }
  if (target.kind === "API") {
    return { scopeType: "API", scopeId: target.apiId };
  }
  const def = STAGE_DEFINITIONS.find((s) => s.stage === stage);
  if (def?.defaultScope === "GLOBAL") {
    return { scopeType: "GLOBAL", scopeId: null };
  }
  if (def?.defaultScope === "API") {
    return { scopeType: "API", scopeId: null };
  }
  return { scopeType: "METHOD", scopeId: target.routeId };
}

export function resolveScopeId(
  scopeType: PolicyScopeType,
  target: DesignerTarget,
  routes: RouteRecord[],
  apis: ApiRecord[]
): string | null {
  if (scopeType === "GLOBAL") return null;
  if (target.kind === "ROUTE") {
    const route = routes.find((r) => r.id === target.routeId);
    if (!route) return null;
    if (scopeType === "API") return route.apiId;
    if (scopeType === "RESOURCE") return `${route.apiId}:${route.pathPattern}`;
    return route.id;
  }
  if (target.kind === "API") {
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
  if (scopeType === "API" && apis[0]) return apis[0].id;
  if (scopeType === "METHOD" && routes[0]) return routes[0].id;
  if (scopeType === "RESOURCE" && routes[0]) {
    return `${routes[0].apiId}:${routes[0].pathPattern}`;
  }
  return null;
}

export type AuthPreset = "JWT_API_KEY" | "API_KEY" | "JWT" | "OAUTH2" | "BASIC" | "IP";

export function methodsToPreset(methods: unknown): AuthPreset {
  const arr = Array.isArray(methods) ? methods.map(String) : [];
  if (arr.includes("JWT") && arr.includes("API_KEY")) return "JWT_API_KEY";
  if (arr.includes("JWT")) return "JWT";
  if (arr.includes("OAUTH2")) return "OAUTH2";
  if (arr.includes("BASIC")) return "BASIC";
  if (arr.includes("IP")) return "IP";
  return "API_KEY";
}

export function presetToMethods(preset: AuthPreset): string[] {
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

function isGlobalPolicy(p: PolicyRecord): boolean {
  return p.scopeType === "GLOBAL" && (p.scopeId === null || p.scopeId === "");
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
 * Computes the bidirectional 3-level (Global -> API -> Route/Method) override status for a single stage:
 * - Upward: whether the current level defines an override on top of a higher level's setting
 * - Downward: whether inner level(s) inside the current target define overrides for this stage
 */
export function computeStageOverrideStatus(params: {
  stage: number;
  target: DesignerTarget;
  policies: PolicyRecord[];
  apis: ApiRecord[];
  routes: RouteRecord[];
}): StageOverrideStatus {
  const { stage, target, policies, apis, routes } = params;
  const enabledStagePolicies = policies.filter((p) => p.stage === stage && p.enabled);
  const globalPolicies = enabledStagePolicies.filter(isGlobalPolicy);
  const hasExplicitGlobal = globalPolicies.length > 0;
  const hasGlobalSetting = hasExplicitGlobal || stage === 7 || stage === 8;

  const higherLevelPolicies: OverrideReference[] = [];
  const childOverrides: OverrideReference[] = [];

  if (target.kind === "GLOBAL") {
    let apiCount = 0;
    let routeCount = 0;

    for (const p of enabledStagePolicies) {
      if (p.scopeType === "GLOBAL") continue;

      if (p.scopeType === "API" && p.scopeId) {
        const api = apis.find((a) => a.id === p.scopeId);
        apiCount += 1;
        childOverrides.push({
          policyId: p.id,
          scopeType: "API",
          label: api ? `API · ${api.name}` : `API · ${p.scopeId}`,
          target: { kind: "API", apiId: api?.id ?? p.scopeId },
        });
      } else if (p.scopeType === "METHOD" || p.scopeType === "RESOURCE") {
        const matchedRoute = routes.find((r) => matchesRouteScope(p, r));
        routeCount += 1;
        if (matchedRoute) {
          childOverrides.push({
            policyId: p.id,
            scopeType: p.scopeType,
            label:
              p.scopeType === "RESOURCE"
                ? `Resource · ${matchedRoute.pathPattern}`
                : `${matchedRoute.method} ${matchedRoute.pathPattern}`,
            target: { kind: "ROUTE", routeId: matchedRoute.id },
          });
        } else {
          childOverrides.push({
            policyId: p.id,
            scopeType: p.scopeType,
            label: `${p.scopeType} · ${p.scopeId ?? "route"}`,
            target: routes[0] ? { kind: "ROUTE", routeId: routes[0].id } : { kind: "GLOBAL" },
          });
        }
      }
    }

    const breakdown = formatChildBreakdown(apiCount, routeCount);
    const hasActiveSettingOverriddenByChildren = hasGlobalSetting && childOverrides.length > 0;
    const overriddenByChildrenLabel =
      childOverrides.length === 0
        ? null
        : hasGlobalSetting
          ? `Overridden (${breakdown})`
          : `Custom (${breakdown})`;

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

  if (target.kind === "API") {
    const apiPolicies = enabledStagePolicies.filter(
      (p) => p.scopeType === "API" && p.scopeId === target.apiId
    );
    const hasApiSetting = apiPolicies.length > 0;
    const apiRoutes = routes.filter((r) => r.apiId === target.apiId);

    for (const gp of globalPolicies) {
      higherLevelPolicies.push({
        policyId: gp.id,
        scopeType: "GLOBAL",
        label: "Global",
        target: { kind: "GLOBAL" },
      });
    }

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

    const overridesHigher = hasApiSetting && hasExplicitGlobal;
    const overridesHigherLabel = overridesHigher ? "Overrides Global" : null;
    const hasHigherOrSelfSetting = hasApiSetting || hasGlobalSetting;
    const hasActiveSettingOverriddenByChildren =
      hasHigherOrSelfSetting && childOverrides.length > 0;
    const routeBreakdown = formatChildBreakdown(0, childOverrides.length);
    const overriddenByChildrenLabel =
      childOverrides.length === 0
        ? null
        : hasHigherOrSelfSetting
          ? `Overridden by ${routeBreakdown}`
          : `Custom (${routeBreakdown})`;

    return {
      overridesHigher,
      overridesHigherLabel,
      globalTakesPrecedence: overridesHigher && hasExplicitGlobal,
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
        label: parentApi ? `API · ${parentApi.name}` : "API",
        target: { kind: "API", apiId: route.apiId },
      });
    }
    for (const gp of globalPolicies) {
      higherLevelPolicies.push({
        policyId: gp.id,
        scopeType: "GLOBAL",
        label: "Global",
        target: { kind: "GLOBAL" },
      });
    }
  }

  const overridesApi = hasRouteSetting && hasApiSetting;
  const overridesGlobal = hasRouteSetting && hasExplicitGlobal;
  const overridesHigher = overridesApi || overridesGlobal;
  const overridesHigherLabel =
    overridesApi && overridesGlobal
      ? "Overrides API & Global"
      : overridesApi
        ? "Overrides API"
        : overridesGlobal
          ? "Overrides Global"
          : null;

  return {
    overridesHigher,
    overridesHigherLabel,
    globalTakesPrecedence: overridesGlobal,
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
