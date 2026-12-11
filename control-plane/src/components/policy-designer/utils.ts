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
