import {
  STAGE_DEFINITIONS,
  type PolicyRecord,
  type PolicyScopeType,
  type RouteRecord,
} from "@/components/types";

export type DryRunScenarioId =
  | "valid"
  | "missing_api_key"
  | "rate_limited"
  | "ip_blocked"
  | "upstream_timeout";

export type StageSimulationOutcome = "pass" | "modified" | "blocked" | "skipped";

export interface DryRunScenarioOption {
  id: DryRunScenarioId;
  label: string;
  shortLabel: string;
  description: string;
}

export interface DryRunStageStep {
  stage: number;
  name: string;
  outcome: StageSimulationOutcome;
  explanation: string;
}

export interface DryRunSimulationResult {
  scenario: DryRunScenarioOption;
  finalStatus: number;
  finalLabel: string;
  stoppedAtStage: number | null;
  steps: DryRunStageStep[];
}

export interface WaterfallTierStatus {
  scopeType: PolicyScopeType;
  rank: number;
  configured: boolean;
  enabled: boolean;
  isWinner: boolean;
  summary: string;
}

export interface TrafficVisualMetrics {
  rateLimitLimit: number;
  rateLimitWindowSecs: number;
  rateLimitKeyBy: string;
  effectiveRpm: number;
  canarySplits: Array<{ label: string; percent: number; color: string }>;
}

export const DRY_RUN_SCENARIOS: DryRunScenarioOption[] = [
  {
    id: "valid",
    label: "Valid Request",
    shortLabel: "Valid",
    description: "Authenticated client within rate limits reaches upstream and receives 200 OK.",
  },
  {
    id: "missing_api_key",
    label: "Tanpa API Key",
    shortLabel: "Tanpa API Key",
    description: "Caller omits credentials and is rejected in Stage 3 with RFC 7807 401.",
  },
  {
    id: "rate_limited",
    label: "Melebihi Rate Limit",
    shortLabel: "Rate Limited",
    description: "Authenticated caller exhausts Redis Token Bucket in Stage 6 -> HTTP 429.",
  },
  {
    id: "ip_blocked",
    label: "IP Diblokir",
    shortLabel: "IP Diblokir",
    description: "Caller IP matches Stage 1 denylist and is stopped immediately -> HTTP 403.",
  },
  {
    id: "upstream_timeout",
    label: "Upstream Timeout",
    shortLabel: "Upstream Timeout",
    description: "Backend exceeds Stage 5 read_timeout_ms; Stage 8 masks details -> HTTP 504.",
  },
];

const WATERFALL_ORDER: Array<{ scopeType: PolicyScopeType; rank: number }> = [
  { scopeType: "GLOBAL", rank: 4 },
  { scopeType: "METHOD", rank: 3 },
  { scopeType: "RESOURCE", rank: 2 },
  { scopeType: "API", rank: 1 },
];

export function computeScopePrecedenceWaterfall(
  stage: number,
  matchingPolicies: PolicyRecord[]
): WaterfallTierStatus[] {
  const byScope = new Map<PolicyScopeType, PolicyRecord[]>();
  for (const p of matchingPolicies) {
    const arr = byScope.get(p.scopeType) ?? [];
    arr.push(p);
    byScope.set(p.scopeType, arr);
  }

  let winnerScope: PolicyScopeType | null = null;
  for (const tier of WATERFALL_ORDER) {
    const recs = byScope.get(tier.scopeType) ?? [];
    if (recs.some((r) => r.enabled)) {
      winnerScope = tier.scopeType;
      break;
    }
  }

  return WATERFALL_ORDER.map((tier) => {
    const recs = byScope.get(tier.scopeType) ?? [];
    const enabledRec = recs.find((r) => r.enabled) ?? null;
    const anyRec = enabledRec ?? recs[0] ?? null;
    const isDefaultStage = (stage === 7 || stage === 8) && tier.scopeType === "GLOBAL" && !anyRec;

    return {
      scopeType: tier.scopeType,
      rank: tier.rank,
      configured: Boolean(anyRec) || isDefaultStage,
      enabled: Boolean(enabledRec) || isDefaultStage,
      isWinner: winnerScope ? winnerScope === tier.scopeType : isDefaultStage,
      summary: enabledRec
        ? `Active (${enabledRec.policyType})`
        : anyRec
          ? `Disabled (${anyRec.policyType})`
          : isDefaultStage
            ? "Built-in default"
            : "Not set",
    };
  });
}

const SPLIT_COLORS = ["#2563eb", "#0ea5e9", "#10b981", "#f59e0b"];

export function computeTrafficSplitVisualization(params: {
  stage5Config?: Record<string, unknown> | null;
  stage6Config?: Record<string, unknown> | null;
}): TrafficVisualMetrics {
  const s6 = params.stage6Config ?? {};
  const rateLimits = Array.isArray(s6.rate_limits)
    ? (s6.rate_limits as Array<{ key_by?: string; limit?: number; window_secs?: number }>)
    : [];
  const primary = rateLimits[0];
  const limit = Number(primary?.limit ?? 120) || 120;
  const windowSecs = Math.max(1, Number(primary?.window_secs ?? 60) || 60);
  const keyBy = String(primary?.key_by ?? "APPLICATION");
  const effectiveRpm = Math.round((limit / windowSecs) * 60);

  const s5 = params.stage5Config ?? {};
  const conditions = Array.isArray(s5.conditions)
    ? (s5.conditions as Array<{
        canary_percent?: number;
        upstreams?: Array<{ url?: string; weight?: number }>;
      }>)
    : [];
  const canaryCond = conditions.find(
    (c) => typeof c.canary_percent === "number" && c.canary_percent > 0 && c.canary_percent < 100
  );

  let canarySplits: TrafficVisualMetrics["canarySplits"] = [];

  if (canaryCond && typeof canaryCond.canary_percent === "number") {
    const canaryPct = Math.max(1, Math.min(99, Math.round(canaryCond.canary_percent)));
    canarySplits = [
      {
        label: `Primary (${100 - canaryPct}%)`,
        percent: 100 - canaryPct,
        color: SPLIT_COLORS[0],
      },
      {
        label: `Canary (${canaryPct}%)`,
        percent: canaryPct,
        color: SPLIT_COLORS[2],
      },
    ];
  } else {
    const upstreams = Array.isArray(s5.upstreams)
      ? (s5.upstreams as Array<{ url?: string; weight?: number }>)
      : [{ url: String(s5.upstream_url ?? "http://127.0.0.1:9000"), weight: 1 }];
    const totalWeight = upstreams.reduce(
      (sum, u) => sum + Math.max(1, Number(u.weight ?? 1) || 1),
      0
    );
    canarySplits = upstreams.slice(0, 4).map((u, idx) => {
      const w = Math.max(1, Number(u.weight ?? 1) || 1);
      const pct = Math.round((w / Math.max(1, totalWeight)) * 100);
      const hostLabel = String(u.url ?? `target-${idx + 1}`)
        .replace(/^https?:\/\//, "")
        .slice(0, 20);
      return {
        label: `${hostLabel} (${pct}%)`,
        percent: pct,
        color: SPLIT_COLORS[idx % SPLIT_COLORS.length],
      };
    });
  }

  return {
    rateLimitLimit: limit,
    rateLimitWindowSecs: windowSecs,
    rateLimitKeyBy: keyBy,
    effectiveRpm,
    canarySplits,
  };
}

export function simulateDryRunPipeline(params: {
  scenarioId: DryRunScenarioId;
  route?: RouteRecord | null;
  stageConfigs?: Record<number, Record<string, unknown> | null>;
}): DryRunSimulationResult {
  const scenario =
    DRY_RUN_SCENARIOS.find((s) => s.id === params.scenarioId) ?? DRY_RUN_SCENARIOS[0];
  const configs = params.stageConfigs ?? {};
  const isMock = Boolean(params.route?.mockEnabled);

  const stage3Cfg = configs[3] ?? {};
  const authMethods = Array.isArray(stage3Cfg.methods)
    ? stage3Cfg.methods.map(String).join("/")
    : "API_KEY/JWT";

  const stage5Cfg = configs[5] ?? {};
  const readTimeout = Number(stage5Cfg.read_timeout_ms ?? 5000);
  const upstreams = Array.isArray(stage5Cfg.upstreams)
    ? (stage5Cfg.upstreams as Array<{ url?: string }>)
    : [];
  const primaryUpstream = String(upstreams[0]?.url ?? "http://127.0.0.1:9000");

  const stage6Cfg = configs[6] ?? {};
  const rateLimits = Array.isArray(stage6Cfg.rate_limits)
    ? (stage6Cfg.rate_limits as Array<{ limit?: number; window_secs?: number }>)
    : [];
  const limitVal = Number(rateLimits[0]?.limit ?? 120);
  const windowVal = Number(rateLimits[0]?.window_secs ?? 60);

  let stoppedAtStage: number | null = null;
  let finalStatus = 200;
  let finalLabel = isMock ? "200 OK (Mock)" : "200 OK (Upstream)";

  if (params.scenarioId === "ip_blocked") {
    stoppedAtStage = 1;
    finalStatus = 403;
    finalLabel = "403 Forbidden (IP Denylisted)";
  } else if (params.scenarioId === "missing_api_key") {
    stoppedAtStage = 3;
    finalStatus = 401;
    finalLabel = "401 Unauthorized (Missing Credentials)";
  } else if (params.scenarioId === "rate_limited") {
    stoppedAtStage = 6;
    finalStatus = 429;
    finalLabel = "429 Too Many Requests (+ Retry-After)";
  } else if (params.scenarioId === "upstream_timeout") {
    stoppedAtStage = 5;
    finalStatus = 504;
    finalLabel = "504 Gateway Timeout";
  }

  const steps: DryRunStageStep[] = STAGE_DEFINITIONS.map((def) => {
    const s = def.stage;

    if (s === 8) {
      if (stoppedAtStage !== null) {
        return {
          stage: 8,
          name: def.name,
          outcome: "modified",
          explanation: `Formats HTTP ${finalStatus} as RFC 7807 application/problem+json with X-Request-ID and hides internal upstream details.`,
        };
      }
      return {
        stage: 8,
        name: def.name,
        outcome: "pass",
        explanation: "No error triggered; RFC 7807 safety net stands by.",
      };
    }

    if (stoppedAtStage !== null && s > stoppedAtStage) {
      return {
        stage: s,
        name: def.name,
        outcome: "skipped",
        explanation: `Skipped because request terminated at Stage ${stoppedAtStage}.`,
      };
    }

    switch (s) {
      case 1:
        if (params.scenarioId === "ip_blocked") {
          return {
            stage: 1,
            name: def.name,
            outcome: "blocked",
            explanation:
              "Client IP matched ip_denylist; request rejected immediately before route lookup (HTTP 403).",
          };
        }
        return {
          stage: 1,
          name: def.name,
          outcome: "pass",
          explanation: "IP not denylisted, payload within max_body_bytes, and global RPS within cap.",
        };
      case 2:
        return {
          stage: 2,
          name: def.name,
          outcome: "pass",
          explanation: "Transport security requirements satisfied.",
        };
      case 3:
        if (params.scenarioId === "missing_api_key") {
          return {
            stage: 3,
            name: def.name,
            outcome: "blocked",
            explanation: `No valid ${authMethods} credential found; rejected with HTTP 401 before reaching upstream.`,
          };
        }
        return {
          stage: 3,
          name: def.name,
          outcome: "pass",
          explanation: `Consumer verified (${authMethods}); identity attached to request context.`,
        };
      case 4:
        return {
          stage: 4,
          name: def.name,
          outcome: "modified",
          explanation: isMock
            ? "Short-circuits with configured mock response payload."
            : "Injects correlation/identity headers (e.g. X-Gateway-Request-Id) and strips internal headers.",
        };
      case 5:
        if (params.scenarioId === "upstream_timeout") {
          return {
            stage: 5,
            name: def.name,
            outcome: "blocked",
            explanation: `Upstream ${primaryUpstream} did not respond within ${readTimeout}ms (HTTP 504).`,
          };
        }
        return {
          stage: 5,
          name: def.name,
          outcome: isMock ? "skipped" : "pass",
          explanation: isMock
            ? "Skipped because Stage 4 mock handled the response."
            : `Routed to ${primaryUpstream} (${readTimeout}ms read timeout).`,
        };
      case 6:
        if (params.scenarioId === "rate_limited") {
          return {
            stage: 6,
            name: def.name,
            outcome: "blocked",
            explanation: `Redis Token Bucket (${limitVal} req / ${windowVal}s) exhausted -> HTTP 429 + Retry-After.`,
          };
        }
        return {
          stage: 6,
          name: def.name,
          outcome: "pass",
          explanation: `Rate limit quota available (${limitVal} req / ${windowVal}s); invocation telemetry logged.`,
        };
      case 7:
      default:
        return {
          stage: 7,
          name: def.name,
          outcome: "modified",
          explanation:
            "Applies CORS headers, strips Server & X-Powered-By, and sets security response headers.",
        };
    }
  });

  return {
    scenario,
    finalStatus,
    finalLabel,
    stoppedAtStage,
    steps,
  };
}
