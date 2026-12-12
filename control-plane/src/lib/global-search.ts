import {
  STAGE_DEFINITIONS,
  type AliasRecord,
  type ApiRecord,
  type ApplicationRecord,
  type DesignerTarget,
  type EnvName,
  type NavSection,
  type PackageRecord,
  type PlanRecord,
  type PolicyRecord,
  type PolicyTemplateRecord,
  type RouteRecord,
} from "@/components/types";
import { RECIPE_PLAYBOOKS } from "@/lib/onboarding-and-recipes";

export type SearchCategory =
  | "pages"
  | "apis"
  | "routes"
  | "policies"
  | "consumers"
  | "aliases"
  | "templates"
  | "playbooks";

export type SearchCategoryFilter = "all" | SearchCategory;

export type SearchNavigationAction =
  | { kind: "page"; nav: NavSection }
  | { kind: "api"; apiId: string }
  | { kind: "route"; routeId: string }
  | { kind: "policy"; target: DesignerTarget; stage: number }
  | { kind: "consumer"; subTab: "apps" | "monetization"; entityId: string }
  | { kind: "alias"; env: EnvName; aliasId: string }
  | { kind: "template"; templateId: string }
  | { kind: "playbook"; playbookId: string };

export interface SearchIndexItem {
  id: string;
  category: SearchCategory;
  title: string;
  subtitle: string;
  /** Optional HTTP method badge for route items */
  method?: string;
  /** Compact metadata badges shown on the right side of the result row */
  badges: string[];
  /** Non-sensitive searchable keywords (never includes secret alias values or API key hashes) */
  keywords: string[];
  action: SearchNavigationAction;
}

export interface SearchInputData {
  apis: ApiRecord[];
  routes: RouteRecord[];
  policies: PolicyRecord[];
  apps: ApplicationRecord[];
  packages: PackageRecord[];
  plans: PlanRecord[];
  aliases: AliasRecord[];
  templates: PolicyTemplateRecord[];
}

export interface SearchCategoryMeta {
  id: SearchCategoryFilter;
  label: string;
}

export const SEARCH_CATEGORIES: SearchCategoryMeta[] = [
  { id: "all", label: "All" },
  { id: "pages", label: "Pages" },
  { id: "apis", label: "APIs" },
  { id: "routes", label: "Routes" },
  { id: "policies", label: "Policies" },
  { id: "consumers", label: "Consumers" },
  { id: "aliases", label: "Aliases" },
  { id: "templates", label: "Templates" },
  { id: "playbooks", label: "Playbooks" },
];

export const RECENT_SEARCH_STORAGE_KEY = "gw_global_search_recent";
export const MAX_RECENT_SEARCH_ITEMS = 6;

const CONSOLE_PAGES: Array<{
  nav: NavSection;
  title: string;
  subtitle: string;
  keywords: string[];
}> = [
  {
    nav: "dashboard",
    title: "Dashboard",
    subtitle: "Live Data Plane health, server CPU/RAM, snapshot sync, and traffic overview",
    keywords: ["system", "health", "overview", "status", "metrics", "home"],
  },
  {
    nav: "apis",
    title: "APIs",
    subtitle: "API registry, routes, OpenAPI 3.0 import/re-sync, and GitOps bundles",
    keywords: ["api", "registry", "openapi", "swagger", "routes", "endpoints", "gitops"],
  },
  {
    nav: "policies",
    title: "Policies",
    subtitle: "Visual 8-stage Policy Designer, scope precedence, presets, and Effective JSON",
    keywords: ["policy", "designer", "pipeline", "stages", "security", "routing", "rate limit", "cors"],
  },
  {
    nav: "playbooks",
    title: "Playbooks & Recipes",
    subtitle: "Ready-to-apply gateway recipes for mobile, B2B, mocking, and canary rollouts",
    keywords: ["recipes", "guides", "canary", "sandbox", "b2b", "mobile"],
  },
  {
    nav: "templates",
    title: "Templates",
    subtitle: "Reusable multi-stage policy templates applied across multiple APIs",
    keywords: ["policy template", "reusable", "bundle", "preset"],
  },
  {
    nav: "aliases",
    title: "Aliases",
    subtitle: "Environment-portable variables (${alias.NAME}) for DEV, STAGING, and PROD",
    keywords: ["env", "variables", "secrets", "config", "dev", "staging", "prod"],
  },
  {
    nav: "consumers",
    title: "Consumers",
    subtitle: "Consumer applications, API key rotation, monetization packages, plans, and subscriptions",
    keywords: ["applications", "api keys", "monetization", "packages", "plans", "subscriptions", "quota"],
  },
  {
    nav: "analytics",
    title: "Analytics",
    subtitle: "Request throughput, p50/p95/p99 latency charts, error rates, and traces",
    keywords: ["observability", "logs", "traces", "latency", "errors", "charts", "traffic"],
  },
  {
    nav: "settings",
    title: "User Settings",
    subtitle: "Account profile, password, RBAC users & teams, snapshots, and audit logs",
    keywords: ["account", "profile", "rbac", "users", "teams", "snapshots", "audit", "password"],
  },
];

function resolvePolicyTarget(
  policy: PolicyRecord,
  apisById: Map<string, ApiRecord>,
  routesById: Map<string, RouteRecord>
): { target: DesignerTarget; targetLabel: string; extraKeywords: string[] } {
  if (policy.scopeType === "GLOBAL") {
    return {
      target: { kind: "GLOBAL" },
      targetLabel: "Global Gateway Defaults",
      extraKeywords: ["global", "default"],
    };
  }

  if (policy.scopeType === "API" && policy.scopeId) {
    const api = apisById.get(policy.scopeId);
    if (api) {
      return {
        target: { kind: "API", apiId: api.id },
        targetLabel: `API · ${api.name} (${api.basePath})`,
        extraKeywords: [api.name, api.slug, api.basePath],
      };
    }
    return {
      target: { kind: "API", apiId: policy.scopeId },
      targetLabel: `API · ${policy.scopeId}`,
      extraKeywords: [policy.scopeId],
    };
  }

  if ((policy.scopeType === "METHOD" || policy.scopeType === "RESOURCE") && policy.scopeId) {
    const route = routesById.get(policy.scopeId);
    if (route) {
      const parentApi = apisById.get(route.apiId);
      return {
        target: { kind: "ROUTE", routeId: route.id },
        targetLabel: parentApi
          ? `${route.method} ${route.pathPattern} · ${parentApi.name}`
          : `${route.method} ${route.pathPattern}`,
        extraKeywords: [
          route.method,
          route.pathPattern,
          ...(parentApi ? [parentApi.name, parentApi.slug] : []),
        ],
      };
    }
    const api = apisById.get(policy.scopeId);
    if (api) {
      return {
        target: { kind: "API", apiId: api.id },
        targetLabel: `API · ${api.name}`,
        extraKeywords: [api.name, api.slug],
      };
    }
  }

  return {
    target: { kind: "GLOBAL" },
    targetLabel: policy.scopeId ? `${policy.scopeType} · ${policy.scopeId}` : "Global",
    extraKeywords: policy.scopeId ? [policy.scopeId] : [],
  };
}

/**
 * Builds a flat, security-safe client-side search index for core gateway assets and navigation.
 * Secret alias values and API key hashes are intentionally excluded from both display and keywords.
 */
export function buildGlobalSearchIndex(data: SearchInputData): SearchIndexItem[] {
  const items: SearchIndexItem[] = [];
  const apisById = new Map(data.apis.map((api) => [api.id, api]));
  const routesById = new Map(data.routes.map((route) => [route.id, route]));
  const packagesById = new Map(data.packages.map((pkg) => [pkg.id, pkg]));
  const stagesByNum = new Map(STAGE_DEFINITIONS.map((def) => [def.stage, def]));

  // 1. Pages
  for (const page of CONSOLE_PAGES) {
    items.push({
      id: `page:${page.nav}`,
      category: "pages",
      title: page.title,
      subtitle: page.subtitle,
      badges: ["Page"],
      keywords: [page.nav, ...page.keywords],
      action: { kind: "page", nav: page.nav },
    });
  }

  // 2. APIs
  for (const api of data.apis) {
    const routeCount = data.routes.filter((r) => r.apiId === api.id).length;
    items.push({
      id: `api:${api.id}`,
      category: "apis",
      title: api.name,
      subtitle: `${api.basePath} · ${api.slug} · ${routeCount} route${routeCount === 1 ? "" : "s"}`,
      badges: [api.protocol, api.version, api.status],
      keywords: [api.slug, api.basePath, api.version, api.protocol, api.status, "api"],
      action: { kind: "api", apiId: api.id },
    });
  }

  // 3. Routes
  for (const route of data.routes) {
    const parentApi = apisById.get(route.apiId);
    const badges = [
      ...(route.mockEnabled ? ["Mock"] : []),
      ...(parentApi ? [parentApi.version] : []),
    ];
    items.push({
      id: `route:${route.id}`,
      category: "routes",
      title: route.pathPattern,
      subtitle: parentApi
        ? `${parentApi.name} (${parentApi.basePath}) · Open in Policy Designer`
        : "Open in Policy Designer",
      method: route.method,
      badges,
      keywords: [
        route.method,
        `${route.method} ${route.pathPattern}`,
        route.pathPattern,
        route.mockEnabled ? "mock" : "live",
        ...(parentApi ? [parentApi.name, parentApi.slug, parentApi.basePath] : []),
        "route",
        "endpoint",
      ],
      action: { kind: "route", routeId: route.id },
    });
  }

  // 4. Policies
  for (const policy of data.policies) {
    const stageDef = stagesByNum.get(policy.stage);
    const stageName = stageDef?.name ?? `Stage ${policy.stage}`;
    const resolved = resolvePolicyTarget(policy, apisById, routesById);
    items.push({
      id: `policy:${policy.id}`,
      category: "policies",
      title: `Stage ${policy.stage}: ${stageName}`,
      subtitle: `${policy.policyType} · ${resolved.targetLabel}`,
      badges: [policy.scopeType, policy.enabled ? "Enabled" : "Disabled"],
      keywords: [
        `stage ${policy.stage}`,
        stageName,
        policy.policyType,
        policy.scopeType,
        policy.enabled ? "enabled" : "disabled",
        ...resolved.extraKeywords,
        "policy",
      ],
      action: { kind: "policy", target: resolved.target, stage: policy.stage },
    });
  }

  // 5. Consumers (Applications, Packages, Plans)
  for (const app of data.apps) {
    const activeKeys = app.apiKeyEntries?.length ?? 1;
    items.push({
      id: `consumer:app:${app.id}`,
      category: "consumers",
      title: app.name,
      subtitle: `Consumer Application · ${activeKeys} key${activeKeys === 1 ? "" : "s"}`,
      badges: ["App", app.status],
      keywords: [app.name, app.status, "consumer", "application", "app", "api key"],
      action: { kind: "consumer", subTab: "apps", entityId: app.id },
    });
  }

  for (const pkg of data.packages) {
    items.push({
      id: `consumer:pkg:${pkg.id}`,
      category: "consumers",
      title: pkg.name,
      subtitle:
        pkg.description ||
        `Monetization Package · ${pkg.apiIds.length} API${pkg.apiIds.length === 1 ? "" : "s"}`,
      badges: ["Package", pkg.status],
      keywords: [pkg.name, pkg.description, pkg.status, "package", "monetization", "consumer"],
      action: { kind: "consumer", subTab: "monetization", entityId: pkg.id },
    });
  }

  for (const plan of data.plans) {
    const pkg = packagesById.get(plan.packageId);
    items.push({
      id: `consumer:plan:${plan.id}`,
      category: "consumers",
      title: plan.name,
      subtitle: `${pkg ? `${pkg.name} · ` : ""}${plan.rateLimitRpm} RPM · ${plan.monthlyQuota.toLocaleString()} monthly quota`,
      badges: ["Plan", plan.status],
      keywords: [
        plan.name,
        plan.status,
        ...(pkg ? [pkg.name] : []),
        `${plan.rateLimitRpm} rpm`,
        "plan",
        "quota",
        "monetization",
        "consumer",
      ],
      action: { kind: "consumer", subTab: "monetization", entityId: plan.id },
    });
  }

  // 6. Aliases (NEVER expose or index secret values!)
  for (const alias of data.aliases) {
    items.push({
      id: `alias:${alias.id}`,
      category: "aliases",
      title: alias.name,
      subtitle: alias.isSecret
        ? `\${alias.${alias.name}} · Secret value encrypted`
        : `\${alias.${alias.name}} -> ${alias.value}`,
      badges: [alias.env, ...(alias.isSecret ? ["Secret"] : ["Plain"])],
      keywords: [
        alias.name,
        `\${alias.${alias.name}}`,
        alias.env,
        alias.isSecret ? "secret" : alias.value,
        "alias",
        "variable",
      ],
      action: { kind: "alias", env: alias.env, aliasId: alias.id },
    });
  }

  // 7. Templates
  for (const tpl of data.templates) {
    const stageCount = tpl.policiesJson.length;
    items.push({
      id: `template:${tpl.id}`,
      category: "templates",
      title: tpl.name,
      subtitle:
        tpl.description ||
        `Policy template with ${stageCount} stage${stageCount === 1 ? "" : "s"}`,
      badges: [`${stageCount} stage${stageCount === 1 ? "" : "s"}`],
      keywords: [
        tpl.name,
        tpl.description,
        ...tpl.policiesJson.map((p) => p.policy_type),
        "template",
      ],
      action: { kind: "template", templateId: tpl.id },
    });
  }

  // 8. Playbooks
  for (const recipe of RECIPE_PLAYBOOKS) {
    items.push({
      id: `playbook:${recipe.id}`,
      category: "playbooks",
      title: recipe.title,
      subtitle: recipe.summary,
      badges: [recipe.audience],
      keywords: [
        recipe.id,
        recipe.title,
        recipe.audience,
        recipe.summary,
        ...recipe.flowSteps,
        "playbook",
        "recipe",
      ],
      action: { kind: "playbook", playbookId: recipe.id },
    });
  }

  return items;
}

/**
 * Scores a single item against normalized whitespace-separated query tokens.
 * Returns 0 when any token fails to match (AND semantics), or a positive relevance score.
 */
export function scoreSearchItem(item: SearchIndexItem, rawQuery: string): number {
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return 1;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 1;

  const title = item.title.toLowerCase();
  const subtitle = item.subtitle.toLowerCase();
  const method = (item.method ?? "").toLowerCase();
  const badgesText = item.badges.join(" ").toLowerCase();
  const keywordsText = item.keywords.join(" ").toLowerCase();
  const combined = `${method} ${title} ${subtitle} ${badgesText} ${keywordsText}`;

  let totalScore = 0;

  // Full-phrase bonus
  if (title === trimmed || (method && `${method} ${title}` === trimmed)) {
    totalScore += 120;
  } else if (title.startsWith(trimmed)) {
    totalScore += 60;
  } else if (title.includes(trimmed)) {
    totalScore += 35;
  }

  for (const token of tokens) {
    if (!combined.includes(token)) {
      return 0;
    }

    if (title === token || method === token) {
      totalScore += 45;
    } else if (title.startsWith(token)) {
      totalScore += 32;
    } else if (title.includes(token)) {
      totalScore += 22;
    } else if (subtitle.includes(token)) {
      totalScore += 12;
    } else if (badgesText.includes(token)) {
      totalScore += 10;
    } else {
      totalScore += 6;
    }
  }

  return totalScore;
}

export interface SearchFilterResult {
  items: SearchIndexItem[];
  countsByCategory: Record<SearchCategoryFilter, number>;
}

/**
 * Filters and ranks index items by query and active category filter, while returning
 * per-category match counts for the filter chips.
 */
export function filterAndRankSearchItems(
  allItems: SearchIndexItem[],
  query: string,
  category: SearchCategoryFilter = "all"
): SearchFilterResult {
  const countsByCategory: Record<SearchCategoryFilter, number> = {
    all: 0,
    pages: 0,
    apis: 0,
    routes: 0,
    policies: 0,
    consumers: 0,
    aliases: 0,
    templates: 0,
    playbooks: 0,
  };

  const scored: Array<{ item: SearchIndexItem; score: number; order: number }> = [];

  allItems.forEach((item, order) => {
    const score = scoreSearchItem(item, query);
    if (score > 0) {
      countsByCategory.all += 1;
      countsByCategory[item.category] += 1;
      if (category === "all" || item.category === category) {
        scored.push({ item, score, order });
      }
    }
  });

  if (query.trim().length > 0) {
    scored.sort((a, b) => b.score - a.score || a.order - b.order);
  }

  return {
    items: scored.map((entry) => entry.item),
    countsByCategory,
  };
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

/**
 * Splits text into matched/unmatched segments for safe React highlighting without dangerouslySetInnerHTML.
 */
export function splitHighlightSegments(text: string, rawQuery: string): HighlightSegment[] {
  const trimmed = rawQuery.trim();
  if (!trimmed || !text) {
    return [{ text, matched: false }];
  }

  const tokens = Array.from(
    new Set(
      trimmed
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
    )
  ).sort((a, b) => b.length - a.length);

  if (tokens.length === 0) {
    return [{ text, matched: false }];
  }

  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const lowerTokens = new Set(tokens.map((t) => t.toLowerCase()));

  const parts = text.split(regex).filter((part) => part.length > 0);
  if (parts.length === 0) {
    return [{ text, matched: false }];
  }

  return parts.map((part) => ({
    text: part,
    matched: lowerTokens.has(part.toLowerCase()),
  }));
}

export function loadRecentSearchIds(storage: Pick<Storage, "getItem"> | null | undefined): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_SEARCH_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
      .slice(0, MAX_RECENT_SEARCH_ITEMS);
  } catch {
    return [];
  }
}

export function pushRecentSearchId(
  currentIds: string[],
  nextId: string,
  storage?: Pick<Storage, "setItem"> | null
): string[] {
  const updated = [nextId, ...currentIds.filter((id) => id !== nextId)].slice(
    0,
    MAX_RECENT_SEARCH_ITEMS
  );
  if (storage) {
    try {
      storage.setItem(RECENT_SEARCH_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage quota/access errors
    }
  }
  return updated;
}

export function clearRecentSearchIds(storage?: Pick<Storage, "removeItem"> | null): string[] {
  if (storage) {
    try {
      storage.removeItem(RECENT_SEARCH_STORAGE_KEY);
    } catch {
      // Ignore storage access errors
    }
  }
  return [];
}
