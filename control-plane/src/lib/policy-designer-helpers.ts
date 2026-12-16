import type {
  DesignerTarget,
  PolicyRecord,
  PolicyScopeType,
  RouteRecord,
} from "@/components/types";

export interface PresetPolicyEntry {
  stage: number;
  policyType: string;
  configJson: Record<string, unknown>;
}

export interface PolicyPreset {
  id: string;
  name: string;
  summary: string;
  preferredScope: "API" | "METHOD";
  policies: PresetPolicyEntry[];
}

export const POLICY_PRESETS: PolicyPreset[] = [
  {
    id: "public-external-rest",
    name: "Public External REST",
    summary: "Edge threat limits, HTTPS enforcement, API Key + JWT auth, IP rate limiting, CORS & security headers",
    preferredScope: "API",
    policies: [
      {
        stage: 1,
        policyType: "THREAT_PROTECTION",
        configJson: {
          trust_x_forwarded_for: true,
          max_body_bytes: 1048576,
          max_json_depth: 16,
          global_rps_limit: 5000,
          ip_denylist: [],
        },
      },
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
          api_key_header: "X-API-Key",
          allowed_app_ids: [],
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
          cors: {
            allow_origins: ["*"],
            allow_methods: ["GET", "POST", "OPTIONS"],
          },
          strip_headers: ["Server", "X-Powered-By"],
          set_headers: {
            "X-Content-Type-Options": "nosniff",
            "Strict-Transport-Security": "max-age=31536000",
          },
        },
      },
      {
        stage: 8,
        policyType: "ERROR_HANDLING",
        configJson: { format: "RFC7807", hide_upstream_details: true },
      },
    ],
  },
  {
    id: "internal-microservice",
    name: "Internal Microservice",
    summary: "Service-to-service HTTP, request correlation header, retries + circuit breaker",
    preferredScope: "API",
    policies: [
      {
        stage: 2,
        policyType: "TRANSPORT",
        configJson: { require_https: false, on_plain_http: "REJECT_403" },
      },
      {
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: {
          methods: ["API_KEY"],
          lookup_mode: "DEFAULT_APP",
          api_key_header: "X-Internal-Service-Key",
          allowed_app_ids: [],
        },
      },
      {
        stage: 4,
        policyType: "REQUEST_PROCESSING",
        configJson: {
          set_headers: {
            "X-Correlation-ID": "${system.request_id}",
            "X-Forwarded-App": "${auth.application_id}",
          },
          strip_headers: ["X-Internal-Debug"],
        },
      },
      {
        stage: 5,
        policyType: "ROUTING",
        configJson: {
          strategy: "LOAD_BALANCER",
          algorithm: "ROUND_ROBIN",
          connect_timeout_ms: 1500,
          read_timeout_ms: 4000,
          upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
          retry: { max_retries: 2, backoff_ms: 50, max_backoff_ms: 1000 },
          circuit_breaker: {
            failure_threshold: 5,
            open_duration_ms: 15000,
            half_open_max_requests: 1,
          },
        },
      },
      {
        stage: 8,
        policyType: "ERROR_HANDLING",
        configJson: { format: "RFC7807", hide_upstream_details: true },
      },
    ],
  },
  {
    id: "partner-b2b-high-security",
    name: "Partner B2B High-Security",
    summary: "Strict HTTPS, JWT scopes, IP allowlist, quota & response PII masking",
    preferredScope: "API",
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
          api_key_header: "X-API-Key",
          required_scopes: ["partner:read"],
          allowed_app_ids: [],
        },
      },
      {
        stage: 6,
        policyType: "MONITOR_SLA",
        configJson: {
          rate_limits: [{ key_by: "APPLICATION", limit: 60, window_secs: 60 }],
          log_invocation: {
            enabled: true,
            mask_fields: ["card_number", "ssn", "password"],
          },
        },
      },
      {
        stage: 7,
        policyType: "RESPONSE_PROCESSING",
        configJson: {
          strip_headers: ["Server", "X-Powered-By"],
          set_headers: {
            "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
          mask_response_body: true,
          mask_fields: ["card_number", "ssn", "password"],
        },
      },
      {
        stage: 8,
        policyType: "ERROR_HANDLING",
        configJson: {
          format: "RFC7807",
          hide_upstream_details: true,
          custom_responses: {
            "401": {
              title: "Partner Credentials Required",
              detail: "Valid Partner API Key or scoped JWT is required",
            },
            "403": {
              title: "Partner Access Denied",
              detail: "Application is not authorized for this B2B endpoint",
            },
          },
        },
      },
    ],
  },
];

export type QuickFixKind = "ENABLE_AUTH" | "ADD_ROUTING" | "RESOLVE_ROUTING_CONFLICT";

export interface QuickFixSuggestion {
  id: string;
  kind: QuickFixKind;
  routeId: string;
  stage: number;
  label: string;
  errorMessage: string;
}

/**
 * Inspects compiler diagnostic errors and returns 1-click Quick Fix actions
 * for known conflicts such as Traffic Optimization without Auth, missing
 * Stage 5 Routing, or duplicate active Routing policies.
 */
export function detectQuickFixes(errors: string[]): QuickFixSuggestion[] {
  const suggestions: QuickFixSuggestion[] = [];
  const seen = new Set<string>();

  for (const err of errors) {
    const routeMatch = /Route '([^']+)'/.exec(err);
    const routeId = routeMatch?.[1] ?? "";
    if (!routeId) continue;

    if (err.includes("without an active Identify & Authorize policy")) {
      const id = `ENABLE_AUTH:${routeId}`;
      if (!seen.has(id)) {
        seen.add(id);
        suggestions.push({
          id,
          kind: "ENABLE_AUTH",
          routeId,
          stage: 3,
          label: `Enable Stage 3 Auth on ${routeId}`,
          errorMessage: err,
        });
      }
    } else if (err.includes("requires a Stage 5 Routing policy")) {
      const id = `ADD_ROUTING:${routeId}`;
      if (!seen.has(id)) {
        seen.add(id);
        suggestions.push({
          id,
          kind: "ADD_ROUTING",
          routeId,
          stage: 5,
          label: `Add Stage 5 Routing on ${routeId}`,
          errorMessage: err,
        });
      }
    } else if (err.includes("active Routing policies; at most 1 is allowed")) {
      const id = `RESOLVE_ROUTING_CONFLICT:${routeId}`;
      if (!seen.has(id)) {
        seen.add(id);
        suggestions.push({
          id,
          kind: "RESOLVE_ROUTING_CONFLICT",
          routeId,
          stage: 5,
          label: `Disable Duplicate Routing on ${routeId}`,
          errorMessage: err,
        });
      }
    }
  }

  return suggestions;
}

const SCOPE_ORDER: Record<PolicyScopeType, number> = {
  API: 1,
  RESOURCE: 2,
  METHOD: 3,
  GLOBAL: 4,
};

/**
 * Finds lower-precedence duplicate active Stage 5 Routing policies matching
 * `route` so only the highest-precedence Routing policy stays enabled.
 */
export function findDuplicateRoutingPolicies(
  route: RouteRecord,
  policies: PolicyRecord[]
): PolicyRecord[] {
  const activeRouting = policies
    .filter((p) => {
      if (!p.enabled) return false;
      if (p.stage !== 5 && p.policyType !== "ROUTING") return false;
      switch (p.scopeType) {
        case "GLOBAL":
          return p.scopeId === null || p.scopeId === "";
        case "API":
          return p.scopeId === route.apiId;
        case "RESOURCE":
          return (
            p.scopeId === `${route.apiId}:${route.pathPattern}` ||
            p.scopeId === route.pathPattern
          );
        case "METHOD":
          return (
            p.scopeId === route.id ||
            p.scopeId === `${route.method.toUpperCase()}:${route.pathPattern}`
          );
      }
    })
    .sort((a, b) => {
      const rankDiff = SCOPE_ORDER[a.scopeType] - SCOPE_ORDER[b.scopeType];
      if (rankDiff !== 0) return rankDiff;
      return a.priority - b.priority;
    });

  if (activeRouting.length <= 1) return [];
  return activeRouting.slice(0, activeRouting.length - 1);
}

/**
 * Extracts the comparable effective-policy JSON slice for `target` from either
 * a live draft preview snapshot or an archived `SnapshotRecord.payloadJson`.
 */
export function extractEffectiveSliceForTarget(
  snapshotLike: Record<string, unknown> | null | undefined,
  target: DesignerTarget
): unknown {
  if (!snapshotLike) return null;
  const routesList = Array.isArray(snapshotLike.routes)
    ? (snapshotLike.routes as Array<Record<string, unknown>>)
    : [];

  if (target.kind === "ROUTE") {
    const matched = routesList.find((r) => r.route_id === target.routeId);
    return matched ?? snapshotLike;
  }
  return {
    api_id: target.apiId,
    routes: routesList.filter((r) => r.api_id === target.apiId),
  };
}

export interface DiffLine {
  kind: "context" | "add" | "remove";
  text: string;
}

export interface JsonDiffSummary {
  added: number;
  removed: number;
  hasChanges: boolean;
  lines: DiffLine[];
}

/**
 * Computes a deterministic LCS line diff between two JSON values.
 */
export function computeJsonLineDiff(beforeVal: unknown, afterVal: unknown): JsonDiffSummary {
  const beforeLines =
    beforeVal === null || beforeVal === undefined
      ? []
      : JSON.stringify(beforeVal, null, 2).split("\n");
  const afterLines =
    afterVal === null || afterVal === undefined
      ? []
      : JSON.stringify(afterVal, null, 2).split("\n");

  const n = beforeLines.length;
  const m = afterLines.length;

  // Build DP table for line-level LCS (capped gracefully for very huge snapshots)
  if (n * m > 250_000) {
    const fallbackLines: DiffLine[] = [
      ...beforeLines.map((text) => ({ kind: "remove" as const, text })),
      ...afterLines.map((text) => ({ kind: "add" as const, text })),
    ];
    return {
      added: afterLines.length,
      removed: beforeLines.length,
      hasChanges: beforeLines.join("\n") !== afterLines.join("\n"),
      lines: fallbackLines,
    };
  }

  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    Array<number>(m + 1).fill(0)
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (beforeLines[i] === afterLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;

  while (i < n && j < m) {
    if (beforeLines[i] === afterLines[j]) {
      lines.push({ kind: "context", text: beforeLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: "remove", text: beforeLines[i] });
      removed++;
      i++;
    } else {
      lines.push({ kind: "add", text: afterLines[j] });
      added++;
      j++;
    }
  }
  while (i < n) {
    lines.push({ kind: "remove", text: beforeLines[i] });
    removed++;
    i++;
  }
  while (j < m) {
    lines.push({ kind: "add", text: afterLines[j] });
    added++;
    j++;
  }

  return {
    added,
    removed,
    hasChanges: added > 0 || removed > 0,
    lines,
  };
}
