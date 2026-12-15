import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DryRunSimulator,
  DynamicRateCanarySvg,
  PipelinePositionSvg,
  ScopePrecedenceWaterfallSvg,
} from "@/components/GuideDiagrams";
import type { ApiRecord, PolicyRecord, RouteRecord } from "@/components/types";
import {
  DRY_RUN_SCENARIOS,
  computeScopePrecedenceWaterfall,
  computeTrafficSplitVisualization,
  simulateDryRunPipeline,
} from "@/lib/pipeline-simulator";

describe("M11-02 Interactive Mini-Diagrams & Dry-Run Request Simulator", () => {
  const sampleApi: ApiRecord = {
    id: "api_sim",
    name: "Orders API",
    slug: "orders-api",
    version: "v1",
    protocol: "REST",
    basePath: "/v1/orders",
    status: "ACTIVE",
  };

  const sampleRoute: RouteRecord = {
    id: "rt_sim",
    apiId: "api_sim",
    method: "POST",
    pathPattern: "/v1/orders/{id}",
    mockEnabled: false,
    mockResponseJson: null,
  };

  it("computes Scope Precedence Waterfall following GLOBAL > METHOD > RESOURCE > API", () => {
    const policies: PolicyRecord[] = [
      {
        id: "pol_api",
        scopeType: "API",
        scopeId: sampleApi.id,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: { methods: ["API_KEY"] },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_method",
        scopeType: "METHOD",
        scopeId: sampleRoute.id,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: { methods: ["JWT"] },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_global_disabled",
        scopeType: "GLOBAL",
        scopeId: null,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: { methods: ["BASIC"] },
        enabled: false,
        priority: 0,
      },
    ];

    const waterfall = computeScopePrecedenceWaterfall(3, policies);
    expect(waterfall.map((w) => w.scopeType)).toEqual(["GLOBAL", "METHOD", "RESOURCE", "API"]);
    expect(waterfall.find((w) => w.scopeType === "METHOD")?.isWinner).toBe(true);
    expect(waterfall.find((w) => w.scopeType === "API")?.isWinner).toBe(false);
    expect(waterfall.find((w) => w.scopeType === "GLOBAL")?.enabled).toBe(false);
  });

  it("computes live Rate Limit RPM and Canary / Upstream traffic splits", () => {
    const canaryMetrics = computeTrafficSplitVisualization({
      stage5Config: {
        conditions: [{ canary_percent: 15, target_upstream_url: "http://127.0.0.1:9002" }],
      },
      stage6Config: {
        rate_limits: [{ key_by: "APPLICATION", limit: 180, window_secs: 60 }],
      },
    });
    expect(canaryMetrics.effectiveRpm).toBe(180);
    expect(canaryMetrics.rateLimitKeyBy).toBe("APPLICATION");
    expect(canaryMetrics.canarySplits.map((s) => s.percent)).toEqual([85, 15]);

    const weightedMetrics = computeTrafficSplitVisualization({
      stage5Config: {
        upstreams: [
          { url: "http://svc-a:9000", weight: 3 },
          { url: "http://svc-b:9001", weight: 1 },
        ],
      },
      stage6Config: {
        rate_limits: [{ key_by: "IP", limit: 30, window_secs: 10 }],
      },
    });
    expect(weightedMetrics.effectiveRpm).toBe(180);
    expect(weightedMetrics.canarySplits.map((s) => s.percent)).toEqual([75, 25]);
  });

  it("simulates all 5 dry-run scenarios with accurate stage outcomes and HTTP statuses", () => {
    expect(DRY_RUN_SCENARIOS.map((s) => s.id)).toEqual([
      "valid",
      "missing_api_key",
      "rate_limited",
      "ip_blocked",
      "upstream_timeout",
    ]);

    const stageConfigs = {
      3: { methods: ["API_KEY", "JWT"] },
      5: { read_timeout_ms: 3000, upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }] },
      6: { rate_limits: [{ key_by: "APPLICATION", limit: 60, window_secs: 60 }] },
    };

    const validRes = simulateDryRunPipeline({
      scenarioId: "valid",
      route: sampleRoute,
      stageConfigs,
    });
    expect(validRes.finalStatus).toBe(200);
    expect(validRes.stoppedAtStage).toBeNull();
    expect(validRes.steps.every((s) => s.outcome === "pass" || s.outcome === "modified")).toBe(true);

    const noKeyRes = simulateDryRunPipeline({
      scenarioId: "missing_api_key",
      route: sampleRoute,
      stageConfigs,
    });
    expect(noKeyRes.finalStatus).toBe(401);
    expect(noKeyRes.stoppedAtStage).toBe(3);
    expect(noKeyRes.steps.find((s) => s.stage === 3)?.outcome).toBe("blocked");
    expect(noKeyRes.steps.find((s) => s.stage === 5)?.outcome).toBe("skipped");
    expect(noKeyRes.steps.find((s) => s.stage === 8)?.outcome).toBe("modified");

    const rlRes = simulateDryRunPipeline({
      scenarioId: "rate_limited",
      route: sampleRoute,
      stageConfigs,
    });
    expect(rlRes.finalStatus).toBe(429);
    expect(rlRes.stoppedAtStage).toBe(6);
    expect(rlRes.steps.find((s) => s.stage === 6)?.outcome).toBe("blocked");

    const ipRes = simulateDryRunPipeline({
      scenarioId: "ip_blocked",
      route: sampleRoute,
      stageConfigs,
    });
    expect(ipRes.finalStatus).toBe(403);
    expect(ipRes.stoppedAtStage).toBe(1);
    expect(ipRes.steps.find((s) => s.stage === 1)?.outcome).toBe("blocked");
    expect(ipRes.steps.find((s) => s.stage === 3)?.outcome).toBe("skipped");

    const timeoutRes = simulateDryRunPipeline({
      scenarioId: "upstream_timeout",
      route: sampleRoute,
      stageConfigs,
    });
    expect(timeoutRes.finalStatus).toBe(504);
    expect(timeoutRes.stoppedAtStage).toBe(5);
    expect(timeoutRes.steps.find((s) => s.stage === 5)?.outcome).toBe("blocked");
  });

  it("renders inline SVG mini-diagrams and interactive Dry-Run Simulator components", () => {
    const policies: PolicyRecord[] = [
      {
        id: "pol_m_auth",
        scopeType: "METHOD",
        scopeId: sampleRoute.id,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: { methods: ["API_KEY"], lookup_mode: "REGISTERED_APPS" },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_a_route",
        scopeType: "API",
        scopeId: sampleApi.id,
        stage: 5,
        policyType: "ROUTING",
        configJson: { upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }] },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_a_traffic",
        scopeType: "API",
        scopeId: sampleApi.id,
        stage: 6,
        policyType: "TRAFFIC_MONITORING",
        configJson: { rate_limits: [{ key_by: "APPLICATION", limit: 120, window_secs: 60 }] },
        enabled: true,
        priority: 0,
      },
    ];

    const stageConfigs = {
      3: policies[0].configJson,
      5: policies[1].configJson,
      6: policies[2].configJson,
    };

    const html = renderToStaticMarkup(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(PipelinePositionSvg, {
          activeStage: 3,
          configuredStages: [3, 5, 6, 7, 8],
        }),
        React.createElement(ScopePrecedenceWaterfallSvg, {
          stage: 3,
          matchingPolicies: [policies[0]],
        }),
        React.createElement(DynamicRateCanarySvg, {
          stage5Config: stageConfigs[5],
          stage6Config: stageConfigs[6],
        }),
        React.createElement(DryRunSimulator, {
          route: sampleRoute,
          stageConfigs,
        })
      )
    );

    expect(html).toContain("<svg");
    expect(html).toContain("8-Stage Pipeline Position Diagram");
    expect(html).toContain("Scope Precedence Waterfall Diagram for Stage 3");
    expect(html).toContain("Dynamic Rate Limit and Canary Split Visualizer");
    expect(html).toContain("What Happens to My Request? (Dry-Run Simulator)");
    expect(html).toContain("Valid Request");
    expect(html).toContain("Tanpa API Key");
    expect(html).toContain("Melebihi Rate Limit");
    expect(html).toContain("IP Diblokir");
    expect(html).toContain("Upstream Timeout");
  });
});
