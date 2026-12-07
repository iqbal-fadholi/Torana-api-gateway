import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileSnapshotFromInputs, PolicyCompileError } from "@/compiler";
import PolicyDesigner from "@/components/PolicyDesigner";
import type {
  ApiRecord,
  PolicyRecord,
  PreviewResult,
  RouteRecord,
  SnapshotRecord,
} from "@/components/types";
import {
  POLICY_PRESETS,
  computeJsonLineDiff,
  detectQuickFixes,
  extractEffectiveSliceForTarget,
  findDuplicateRoutingPolicies,
} from "@/lib/policy-designer-helpers";

describe("M9-01 Hybrid Policy Designer (Lucide Icons, Tabs, Presets, Diff & Quick Fix)", () => {
  const sampleApi: ApiRecord = {
    id: "api_orders",
    name: "Orders API",
    slug: "orders-api",
    version: "v1",
    protocol: "REST",
    basePath: "/v1/orders",
    status: "ACTIVE",
  };

  const sampleRoute: RouteRecord = {
    id: "rt_orders_list",
    apiId: "api_orders",
    method: "GET",
    pathPattern: "/v1/orders",
    mockEnabled: false,
    mockResponseJson: null,
  };

  it("provides at least 3 valid 1-click Policy Presets that compile cleanly", () => {
    expect(POLICY_PRESETS.length).toBeGreaterThanOrEqual(3);
    expect(POLICY_PRESETS.map((p) => p.name)).toEqual([
      "Public External REST",
      "Internal Microservice",
      "Partner B2B High-Security",
    ]);

    for (const preset of POLICY_PRESETS) {
      const hasRouting = preset.policies.some((p) => p.stage === 5);
      const policies = [
        ...(hasRouting
          ? []
          : [
              {
                id: `pol_base_routing_${preset.id}`,
                scopeType: "API" as const,
                scopeId: sampleApi.id,
                stage: 5,
                policyType: "ROUTING",
                configJson: {
                  strategy: "STRAIGHT_THROUGH",
                  connect_timeout_ms: 2000,
                  read_timeout_ms: 5000,
                  upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
                },
                enabled: true,
                priority: 0,
              },
            ]),
        ...preset.policies.map((entry, idx) => ({
          id: `pol_${preset.id}_${idx}`,
          scopeType: "API" as const,
          scopeId: sampleApi.id,
          stage: entry.stage,
          policyType: entry.policyType,
          configJson: entry.configJson,
          enabled: true,
          priority: 0,
        })),
      ];

      const compiled = compileSnapshotFromInputs({
        version: 1,
        env: "DEV",
        apis: [sampleApi],
        routes: [sampleRoute],
        policies,
        applications: [],
        aliases: [],
      });
      expect(compiled.routes).toHaveLength(1);
    }
  });

  it("detects compiler conflicts and resolves Traffic Optimization without Auth via Quick Fix", () => {
    const brokenPolicies = [
      {
        id: "pol_rt",
        scopeType: "API" as const,
        scopeId: sampleApi.id,
        stage: 5,
        policyType: "ROUTING",
        configJson: {
          strategy: "STRAIGHT_THROUGH",
          connect_timeout_ms: 2000,
          read_timeout_ms: 5000,
          upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
        },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_rl",
        scopeType: "METHOD" as const,
        scopeId: sampleRoute.id,
        stage: 6,
        policyType: "TRAFFIC_OPTIMIZATION",
        configJson: {
          rate_limits: [{ key_by: "APPLICATION", limit: 30, window_secs: 60 }],
        },
        enabled: true,
        priority: 0,
      },
    ];

    let caughtErrors: string[] = [];
    try {
      compileSnapshotFromInputs({
        version: 1,
        env: "DEV",
        apis: [sampleApi],
        routes: [sampleRoute],
        policies: brokenPolicies,
        applications: [],
        aliases: [],
      });
    } catch (err) {
      if (err instanceof PolicyCompileError) caughtErrors = err.errors;
    }

    expect(caughtErrors.length).toBeGreaterThan(0);
    const fixes = detectQuickFixes(caughtErrors);
    expect(fixes).toHaveLength(1);
    expect(fixes[0]).toMatchObject({
      kind: "ENABLE_AUTH",
      routeId: sampleRoute.id,
      stage: 3,
    });

    // Simulate applying Quick Fix (adding Stage 3 Auth on the flagged route)
    const fixedSnapshot = compileSnapshotFromInputs({
      version: 2,
      env: "DEV",
      apis: [sampleApi],
      routes: [sampleRoute],
      policies: [
        ...brokenPolicies,
        {
          id: "pol_auth_fix",
          scopeType: "METHOD" as const,
          scopeId: sampleRoute.id,
          stage: 3,
          policyType: "IDENTIFY_AND_AUTHORIZE",
          configJson: {
            methods: ["API_KEY"],
            lookup_mode: "REGISTERED_APPS",
            api_key_header: "X-API-Key",
            allowed_app_ids: [],
          },
          enabled: true,
          priority: 0,
        },
      ],
      applications: [],
      aliases: [],
    });
    expect(fixedSnapshot.routes[0].effective_policy.identify_and_authorize?.methods).toEqual([
      "API_KEY",
    ]);
  });

  it("identifies lower-precedence duplicate Stage 5 Routing policies and computes target JSON Diff", () => {
    const routingApi: PolicyRecord = {
      id: "pol_rt_api",
      scopeType: "API",
      scopeId: sampleApi.id,
      stage: 5,
      policyType: "ROUTING",
      configJson: { upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }] },
      enabled: true,
      priority: 0,
    };
    const routingMethod: PolicyRecord = {
      id: "pol_rt_method",
      scopeType: "METHOD",
      scopeId: sampleRoute.id,
      stage: 5,
      policyType: "ROUTING",
      configJson: { upstreams: [{ url: "http://127.0.0.1:9001", weight: 1 }] },
      enabled: true,
      priority: 0,
    };

    const duplicates = findDuplicateRoutingPolicies(sampleRoute, [routingMethod, routingApi]);
    expect(duplicates.map((d) => d.id)).toEqual(["pol_rt_api"]);

    const publishedPayload = {
      global_threat_protection: { max_body_bytes: 1048576 },
      routes: [{ route_id: sampleRoute.id, api_id: sampleApi.id, rate_limit: 50 }],
    };
    const draftPayload = {
      global_threat_protection: { max_body_bytes: 1048576 },
      routes: [{ route_id: sampleRoute.id, api_id: sampleApi.id, rate_limit: 120 }],
    };

    const diff = computeJsonLineDiff(
      extractEffectiveSliceForTarget(publishedPayload, { kind: "ROUTE", routeId: sampleRoute.id }),
      extractEffectiveSliceForTarget(draftPayload, { kind: "ROUTE", routeId: sampleRoute.id })
    );
    expect(diff.hasChanges).toBe(true);
    expect(diff.added).toBeGreaterThan(0);
    expect(diff.removed).toBeGreaterThan(0);
  });

  it("renders PolicyDesigner with 8 stages, Lucide SVGs, scope pills, Settings|Effective JSON|Diff tabs, Presets & Quick Fix", () => {
    const policies: PolicyRecord[] = [
      {
        id: "pol_global_tp",
        scopeType: "GLOBAL",
        scopeId: null,
        stage: 1,
        policyType: "THREAT_PROTECTION",
        configJson: { max_body_bytes: 1048576 },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_method_rl",
        scopeType: "METHOD",
        scopeId: sampleRoute.id,
        stage: 6,
        policyType: "TRAFFIC_OPTIMIZATION",
        configJson: { rate_limits: [{ key_by: "IP", limit: 60, window_secs: 60 }] },
        enabled: true,
        priority: 0,
      },
    ];

    const preview: PreviewResult = {
      valid: false,
      errors: [
        `Route '${sampleRoute.id}' enables Traffic Optimization or Monitor SLA without an active Identify & Authorize policy`,
      ],
    };

    const latestSnapshot: SnapshotRecord = {
      version: 4,
      checksumSha256: "sha256:abc",
      publishedBy: "admin",
      createdAt: "2026-12-05T00:00:00Z",
      payloadJson: {
        routes: [{ route_id: sampleRoute.id, api_id: sampleApi.id }],
      },
    };

    const html = renderToStaticMarkup(
      React.createElement(PolicyDesigner, {
        env: "DEV",
        apis: [sampleApi],
        routes: [sampleRoute],
        policies,
        apps: [],
        target: { kind: "ROUTE", routeId: sampleRoute.id },
        preview,
        latestSnapshot,
        busy: false,
        onSavePolicy: async () => {},
        onTogglePolicy: async () => {},
        onDeletePolicy: async () => {},
        onRefreshPreview: async () => {},
      })
    );

    // 8 pipeline stages + Lucide SVGs + scope pills
    expect(html).toContain("1. Threat Protection");
    expect(html).toContain("8. Error Handling");
    expect(html).toContain("lucide-shield-alert");
    expect(html).toContain("lucide-lock");
    expect(html).toContain("Method Override");
    expect(html).toContain("Global");

    // Right inspector tabs Effective JSON | Diff + inline accordion for conflict Stage 3
    expect(html).not.toContain(">Settings<");
    expect(html).toContain(">Effective JSON<");
    expect(html).toContain(">Diff<");
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("Identify &amp; Authorize Settings");
    expect(html).toContain('id="stage-panel-3"');

    // Valid configuration starts with all 8 stages collapsed
    const validHtml = renderToStaticMarkup(
      React.createElement(PolicyDesigner, {
        env: "DEV",
        apis: [sampleApi],
        routes: [sampleRoute],
        policies: [
          policies[0],
          {
            id: "pol_rt_ok",
            scopeType: "METHOD",
            scopeId: sampleRoute.id,
            stage: 5,
            policyType: "ROUTING",
            configJson: { upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }] },
            enabled: true,
            priority: 0,
          },
        ],
        apps: [],
        target: { kind: "ROUTE", routeId: sampleRoute.id },
        preview: { valid: true, errors: [] },
        latestSnapshot,
        busy: false,
        onSavePolicy: async () => {},
        onTogglePolicy: async () => {},
        onDeletePolicy: async () => {},
        onRefreshPreview: async () => {},
      })
    );
    expect(validHtml).not.toContain('aria-expanded="true"');
    expect(validHtml).not.toContain("gw-stage-accordion-body");

    // 3 presets & Quick Fix button
    expect(html).toContain("Public External REST");
    expect(html).toContain("Internal Microservice");
    expect(html).toContain("Partner B2B High-Security");
    expect(html).toContain(`Quick Fix: Enable Stage 3 Auth on ${sampleRoute.id}`);
  });
});
