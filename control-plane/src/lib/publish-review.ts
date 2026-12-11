import type { ConfigSnapshot, RouteSpec } from "@/compiler/types";
import type { ApiRecord, ApplicationRecord } from "@/components/types";
import { computeJsonLineDiff, type JsonDiffSummary } from "./policy-designer-helpers";

export type ChangeStatus = "ADDED" | "MODIFIED" | "REMOVED" | "UNCHANGED";

export interface FieldChange {
  section: string;
  label: string;
  before: string;
  after: string;
}

export interface GlobalSecurityReview {
  status: ChangeStatus;
  fields: FieldChange[];
  summaryText: string;
  current: ConfigSnapshot["global_threat_protection"] | null;
  previous: ConfigSnapshot["global_threat_protection"] | null;
}

export interface RouteReviewItem {
  routeId: string;
  apiId: string;
  method: string;
  pathPattern: string;
  protocol: string;
  mockEnabled: boolean;
  status: ChangeStatus;
  summaryText: string;
  changedStages: string[];
  fieldChanges: FieldChange[];
}

export interface RouteApiGroup {
  apiId: string;
  apiName: string;
  basePath: string;
  items: RouteReviewItem[];
}

export interface ApplicationReviewItem {
  appId: string;
  appName: string;
  status: ChangeStatus;
  keyCountBefore: number;
  keyCountAfter: number;
  rateLimitRpm: number | null;
  monthlyQuota: number | null;
  summaryText: string;
  fieldChanges: FieldChange[];
}

export interface PublishReviewCounts {
  added: number;
  modified: number;
  removed: number;
  unchanged: number;
  totalChanged: number;
  totalItems: number;
}

export interface PublishReviewSummary {
  hasBaseline: boolean;
  baselineVersion: number | null;
  counts: PublishReviewCounts;
  globalSecurity: GlobalSecurityReview;
  routesByApi: RouteApiGroup[];
  applications: ApplicationReviewItem[];
  jsonDiff: JsonDiffSummary;
}

function stableStringify(val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  try {
    return JSON.stringify(sortKeysDeep(val));
  } catch {
    return String(val);
  }
}

function sortKeysDeep(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(sortKeysDeep);
  if (val && typeof val === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(val as Record<string, unknown>).sort()) {
      sorted[key] = sortKeysDeep((val as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return val;
}

function formatCompact(val: unknown): string {
  if (val === undefined || val === null) return "—";
  if (typeof val === "string") return val || '""';
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    if (val.length === 0) return "[]";
    return JSON.stringify(val);
  }
  return JSON.stringify(sortKeysDeep(val));
}

function sanitizeSnapshotForDiff(snapshot: ConfigSnapshot | null): unknown {
  if (!snapshot) return null;
  const clone: Record<string, unknown> = { ...snapshot };
  delete clone.generated_at;
  delete clone.checksum;
  delete clone.version;
  return clone;
}

function summarizeRouteTarget(route: RouteSpec): string {
  if (route.mock?.enabled) {
    return `Mock ${route.mock.status_code ?? 200}`;
  }
  const routing = route.effective_policy?.routing;
  const upstreams = routing?.upstreams ?? [];
  if (upstreams.length === 0) return routing?.strategy ?? "STRAIGHT_THROUGH";
  if (upstreams.length === 1) return `Upstream ${upstreams[0].url}`;
  return `${routing.strategy} (${upstreams.length} upstreams)`;
}

function diffGlobalSecurity(
  prev: ConfigSnapshot["global_threat_protection"] | null,
  curr: ConfigSnapshot["global_threat_protection"] | null
): GlobalSecurityReview {
  if (!prev && !curr) {
    return {
      status: "UNCHANGED",
      fields: [],
      summaryText: "Not configured",
      current: null,
      previous: null,
    };
  }
  if (!prev && curr) {
    const fields: FieldChange[] = [
      {
        section: "Stage 1 · Threat Protection",
        label: "global_rps_limit",
        before: "—",
        after: String(curr.global_rps_limit),
      },
      {
        section: "Stage 1 · Threat Protection",
        label: "max_body_bytes",
        before: "—",
        after: String(curr.max_body_bytes),
      },
      {
        section: "Stage 1 · Threat Protection",
        label: "max_json_depth",
        before: "—",
        after: String(curr.max_json_depth),
      },
      {
        section: "Stage 1 · Threat Protection",
        label: "trust_x_forwarded_for",
        before: "—",
        after: String(curr.trust_x_forwarded_for),
      },
      {
        section: "Stage 1 · Threat Protection",
        label: "ip_denylist",
        before: "—",
        after: formatCompact(curr.ip_denylist),
      },
    ];
    return {
      status: "ADDED",
      fields,
      summaryText: `RPS ${curr.global_rps_limit}, max body ${curr.max_body_bytes}B`,
      current: curr,
      previous: null,
    };
  }
  if (prev && !curr) {
    return {
      status: "REMOVED",
      fields: [
        {
          section: "Stage 1 · Threat Protection",
          label: "global_threat_protection",
          before: formatCompact(prev),
          after: "—",
        },
      ],
      summaryText: "Removed",
      current: null,
      previous: prev,
    };
  }

  const p = prev!;
  const c = curr!;
  const fields: FieldChange[] = [];
  const keys: Array<keyof ConfigSnapshot["global_threat_protection"]> = [
    "global_rps_limit",
    "max_body_bytes",
    "max_json_depth",
    "trust_x_forwarded_for",
    "ip_denylist",
  ];

  for (const key of keys) {
    if (stableStringify(p[key]) !== stableStringify(c[key])) {
      fields.push({
        section: "Stage 1 · Threat Protection",
        label: key,
        before: formatCompact(p[key]),
        after: formatCompact(c[key]),
      });
    }
  }

  const status: ChangeStatus = fields.length > 0 ? "MODIFIED" : "UNCHANGED";
  return {
    status,
    fields,
    summaryText:
      fields.length > 0
        ? `${fields.length} field${fields.length > 1 ? "s" : ""} changed`
        : `RPS ${c.global_rps_limit}, max body ${c.max_body_bytes}B`,
    current: c,
    previous: p,
  };
}

function diffRoute(prev: RouteSpec | undefined, curr: RouteSpec | undefined): RouteReviewItem {
  const ref = curr ?? prev!;
  const base = {
    routeId: ref.route_id,
    apiId: ref.api_id,
    method: ref.method,
    pathPattern: ref.path_pattern,
    protocol: ref.protocol ?? "REST",
    mockEnabled: Boolean(ref.mock?.enabled),
  };

  if (!prev && curr) {
    const fieldChanges: FieldChange[] = [
      {
        section: "Route",
        label: "Endpoint",
        before: "—",
        after: `${curr.method} ${curr.path_pattern} (${curr.protocol ?? "REST"})`,
      },
      {
        section: "Stage 5 · Routing",
        label: "Target",
        before: "—",
        after: summarizeRouteTarget(curr),
      },
    ];
    if (curr.effective_policy.identify_and_authorize) {
      fieldChanges.push({
        section: "Stage 3 · Auth",
        label: "Methods",
        before: "—",
        after: curr.effective_policy.identify_and_authorize.methods.join(", "),
      });
    }
    if (curr.effective_policy.traffic_monitoring?.rate_limits?.length) {
      fieldChanges.push({
        section: "Stage 6 · Traffic",
        label: "Rate Limits",
        before: "—",
        after: formatCompact(curr.effective_policy.traffic_monitoring.rate_limits),
      });
    }
    return {
      ...base,
      status: "ADDED",
      summaryText: `New route · ${summarizeRouteTarget(curr)}`,
      changedStages: ["New Route"],
      fieldChanges,
    };
  }

  if (prev && !curr) {
    return {
      ...base,
      status: "REMOVED",
      summaryText: `Removed from snapshot (was ${summarizeRouteTarget(prev)})`,
      changedStages: ["Removed"],
      fieldChanges: [
        {
          section: "Route",
          label: "Endpoint",
          before: `${prev.method} ${prev.path_pattern}`,
          after: "— (removed)",
        },
      ],
    };
  }

  const p = prev!;
  const c = curr!;
  const changedStages: string[] = [];
  const fieldChanges: FieldChange[] = [];

  if ((p.protocol ?? "REST") !== (c.protocol ?? "REST")) {
    changedStages.push("Protocol");
    fieldChanges.push({
      section: "Route",
      label: "protocol",
      before: p.protocol ?? "REST",
      after: c.protocol ?? "REST",
    });
  }

  if (stableStringify(p.mock) !== stableStringify(c.mock)) {
    changedStages.push("Mock");
    fieldChanges.push({
      section: "Stage 4 · Mock",
      label: "mock",
      before: p.mock?.enabled ? `Enabled (${p.mock.status_code ?? 200})` : "Disabled",
      after: c.mock?.enabled ? `Enabled (${c.mock.status_code ?? 200})` : "Disabled",
    });
  }

  const stageChecks: Array<{
    key: keyof RouteSpec["effective_policy"];
    label: string;
  }> = [
    { key: "transport", label: "Stage 2 · Transport" },
    { key: "identify_and_authorize", label: "Stage 3 · Auth" },
    { key: "request_processing", label: "Stage 4 · Request" },
    { key: "routing", label: "Stage 5 · Routing" },
    { key: "traffic_monitoring", label: "Stage 6 · Traffic" },
    { key: "response_processing", label: "Stage 7 · Response" },
    { key: "error_handling", label: "Stage 8 · Error" },
  ];

  for (const check of stageChecks) {
    const beforeVal = p.effective_policy?.[check.key];
    const afterVal = c.effective_policy?.[check.key];
    if (stableStringify(beforeVal) !== stableStringify(afterVal)) {
      changedStages.push(check.label);
      fieldChanges.push({
        section: check.label,
        label: check.key,
        before: formatCompact(beforeVal),
        after: formatCompact(afterVal),
      });
    }
  }

  const status: ChangeStatus = fieldChanges.length > 0 ? "MODIFIED" : "UNCHANGED";
  return {
    ...base,
    status,
    summaryText:
      changedStages.length > 0
        ? `${changedStages.join(", ")} changed`
        : summarizeRouteTarget(c),
    changedStages,
    fieldChanges,
  };
}

type SnapshotAppEntry = ConfigSnapshot["applications"][string];

function getAppKeyCount(app: SnapshotAppEntry | undefined): number {
  if (!app) return 0;
  if (Array.isArray(app.api_key_entries) && app.api_key_entries.length > 0) {
    return app.api_key_entries.length;
  }
  return Array.isArray(app.api_key_hashes) ? app.api_key_hashes.length : 0;
}

function diffApplication(
  appId: string,
  appName: string,
  prev: SnapshotAppEntry | undefined,
  curr: SnapshotAppEntry | undefined
): ApplicationReviewItem {
  const keyCountBefore = getAppKeyCount(prev);
  const keyCountAfter = getAppKeyCount(curr);

  if (!prev && curr) {
    return {
      appId,
      appName,
      status: "ADDED",
      keyCountBefore: 0,
      keyCountAfter,
      rateLimitRpm: curr.plan_rate_limit_rpm ?? null,
      monthlyQuota: curr.plan_monthly_quota ?? null,
      summaryText: `${keyCountAfter} active key(s)${
        curr.plan_rate_limit_rpm ? ` · ${curr.plan_rate_limit_rpm} RPM` : ""
      }`,
      fieldChanges: [
        {
          section: "Consumer Application",
          label: "api_keys",
          before: "—",
          after: `${keyCountAfter} key(s)`,
        },
        {
          section: "Consumer Plan",
          label: "limits",
          before: "—",
          after: `RPM: ${curr.plan_rate_limit_rpm ?? "unlimited"}, Monthly: ${
            curr.plan_monthly_quota ?? "unlimited"
          }`,
        },
      ],
    };
  }

  if (prev && !curr) {
    return {
      appId,
      appName,
      status: "REMOVED",
      keyCountBefore,
      keyCountAfter: 0,
      rateLimitRpm: prev.plan_rate_limit_rpm ?? null,
      monthlyQuota: prev.plan_monthly_quota ?? null,
      summaryText: "Removed or deactivated",
      fieldChanges: [
        {
          section: "Consumer Application",
          label: "status",
          before: "ACTIVE",
          after: "REMOVED / INACTIVE",
        },
      ],
    };
  }

  const p = prev!;
  const c = curr!;
  const fieldChanges: FieldChange[] = [];

  if (
    stableStringify(p.api_key_hashes) !== stableStringify(c.api_key_hashes) ||
    stableStringify(p.api_key_entries) !== stableStringify(c.api_key_entries)
  ) {
    fieldChanges.push({
      section: "Credentials",
      label: "api_keys",
      before: `${keyCountBefore} key(s)`,
      after: `${keyCountAfter} key(s)`,
    });
  }

  if ((p.plan_rate_limit_rpm ?? null) !== (c.plan_rate_limit_rpm ?? null)) {
    fieldChanges.push({
      section: "Plan Quota",
      label: "plan_rate_limit_rpm",
      before: p.plan_rate_limit_rpm !== undefined ? `${p.plan_rate_limit_rpm} RPM` : "unlimited",
      after: c.plan_rate_limit_rpm !== undefined ? `${c.plan_rate_limit_rpm} RPM` : "unlimited",
    });
  }

  if ((p.plan_monthly_quota ?? null) !== (c.plan_monthly_quota ?? null)) {
    fieldChanges.push({
      section: "Plan Quota",
      label: "plan_monthly_quota",
      before: p.plan_monthly_quota !== undefined ? String(p.plan_monthly_quota) : "unlimited",
      after: c.plan_monthly_quota !== undefined ? String(c.plan_monthly_quota) : "unlimited",
    });
  }

  const status: ChangeStatus = fieldChanges.length > 0 ? "MODIFIED" : "UNCHANGED";
  return {
    appId,
    appName,
    status,
    keyCountBefore,
    keyCountAfter,
    rateLimitRpm: c.plan_rate_limit_rpm ?? null,
    monthlyQuota: c.plan_monthly_quota ?? null,
    summaryText:
      fieldChanges.length > 0
        ? `${fieldChanges.map((f) => f.label).join(", ")} updated`
        : `${keyCountAfter} key(s)${c.plan_rate_limit_rpm ? ` · ${c.plan_rate_limit_rpm} RPM` : ""}`,
    fieldChanges,
  };
}

export function buildPublishReviewSummary(params: {
  publishedSnapshot: ConfigSnapshot | null;
  draftSnapshot: ConfigSnapshot | null;
  apis?: ApiRecord[];
  apps?: ApplicationRecord[];
}): PublishReviewSummary {
  const { publishedSnapshot, draftSnapshot, apis = [], apps = [] } = params;
  const apiMap = new Map(apis.map((a) => [a.id, a]));
  const appMap = new Map(apps.map((a) => [a.id, a]));

  const globalSecurity = diffGlobalSecurity(
    publishedSnapshot?.global_threat_protection ?? null,
    draftSnapshot?.global_threat_protection ?? null
  );

  // Compare routes
  const prevRoutes = new Map((publishedSnapshot?.routes ?? []).map((r) => [r.route_id, r]));
  const currRoutes = new Map((draftSnapshot?.routes ?? []).map((r) => [r.route_id, r]));
  const allRouteIds = Array.from(new Set([...prevRoutes.keys(), ...currRoutes.keys()]));

  const groupMap = new Map<string, RouteApiGroup>();
  const routeItems: RouteReviewItem[] = [];

  for (const routeId of allRouteIds) {
    const item = diffRoute(prevRoutes.get(routeId), currRoutes.get(routeId));
    routeItems.push(item);
    const apiMeta = apiMap.get(item.apiId);
    const existingGroup = groupMap.get(item.apiId);
    if (existingGroup) {
      existingGroup.items.push(item);
    } else {
      groupMap.set(item.apiId, {
        apiId: item.apiId,
        apiName: apiMeta?.name ?? item.apiId,
        basePath: apiMeta?.basePath ?? "",
        items: [item],
      });
    }
  }

  const routesByApi = Array.from(groupMap.values())
    .map((group) => ({
      ...group,
      items: [...group.items].sort((a, b) =>
        `${a.pathPattern}:${a.method}`.localeCompare(`${b.pathPattern}:${b.method}`)
      ),
    }))
    .sort((a, b) => a.apiName.localeCompare(b.apiName));

  // Compare applications
  const prevApps = publishedSnapshot?.applications ?? {};
  const currApps = draftSnapshot?.applications ?? {};
  const allAppIds = Array.from(new Set([...Object.keys(prevApps), ...Object.keys(currApps)])).sort();

  const applications: ApplicationReviewItem[] = allAppIds.map((appId) =>
    diffApplication(appId, appMap.get(appId)?.name ?? appId, prevApps[appId], currApps[appId])
  );

  // Compute counts across all items
  const allStatuses: ChangeStatus[] = [
    globalSecurity.status,
    ...routeItems.map((r) => r.status),
    ...applications.map((a) => a.status),
  ];

  const added = allStatuses.filter((s) => s === "ADDED").length;
  const modified = allStatuses.filter((s) => s === "MODIFIED").length;
  const removed = allStatuses.filter((s) => s === "REMOVED").length;
  const unchanged = allStatuses.filter((s) => s === "UNCHANGED").length;

  const jsonDiff = computeJsonLineDiff(
    sanitizeSnapshotForDiff(publishedSnapshot),
    sanitizeSnapshotForDiff(draftSnapshot)
  );

  return {
    hasBaseline: publishedSnapshot !== null,
    baselineVersion: publishedSnapshot?.version ?? null,
    counts: {
      added,
      modified,
      removed,
      unchanged,
      totalChanged: added + modified + removed,
      totalItems: allStatuses.length,
    },
    globalSecurity,
    routesByApi,
    applications,
    jsonDiff,
  };
}
