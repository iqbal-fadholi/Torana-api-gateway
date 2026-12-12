import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileSnapshotFromInputs, PolicyCompileError } from "@/compiler";
import PolicyDesigner from "@/components/PolicyDesigner";
import {
  computeStageOverrideStatus,
  summarizeOverridesForTarget,
} from "@/components/policy-designer/utils";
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

  it("computes and renders 3-level override statuses across Global, API, and Route/Method targets", () => {
    const secondRoute: RouteRecord = {
      id: "rt_orders_create",
      apiId: sampleApi.id,
      method: "POST",
      pathPattern: "/v1/orders",
      mockEnabled: false,
      mockResponseJson: null,
    };

    const layeredPolicies: PolicyRecord[] = [
      // Stage 2: Global + API + Route (all 3 levels configured)
      {
        id: "pol_s2_global",
        scopeType: "GLOBAL",
        scopeId: null,
        stage: 2,
        policyType: "TRANSPORT",
        configJson: { require_https: true },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_s2_api",
        scopeType: "API",
        scopeId: sampleApi.id,
        stage: 2,
        policyType: "TRANSPORT",
        configJson: { require_https: false },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_s2_route",
        scopeType: "METHOD",
        scopeId: sampleRoute.id,
        stage: 2,
        policyType: "TRANSPORT",
        configJson: { require_https: true },
        enabled: true,
        priority: 0,
      },
      // Stage 3: API + Route (Route overrides API)
      {
        id: "pol_s3_api",
        scopeType: "API",
        scopeId: sampleApi.id,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: { methods: ["API_KEY"] },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_s3_route",
        scopeType: "METHOD",
        scopeId: sampleRoute.id,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: { methods: ["JWT"] },
        enabled: true,
        priority: 0,
      },
      // Stage 6: Only Route configured (higher levels unconfigured) + disabled child on second route
      {
        id: "pol_s6_route",
        scopeType: "METHOD",
        scopeId: sampleRoute.id,
        stage: 6,
        policyType: "TRAFFIC_OPTIMIZATION",
        configJson: { rate_limits: [{ key_by: "IP", limit: 60, window_secs: 60 }] },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_s6_disabled",
        scopeType: "METHOD",
        scopeId: secondRoute.id,
        stage: 6,
        policyType: "TRAFFIC_OPTIMIZATION",
        configJson: { rate_limits: [{ key_by: "IP", limit: 10, window_secs: 60 }] },
        enabled: false,
        priority: 0,
      },
    ];

    const routes = [sampleRoute, secondRoute];

    // 1. GLOBAL level checks
    const globalS2 = computeStageOverrideStatus({
      stage: 2,
      target: { kind: "GLOBAL" },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(globalS2.hasActiveSettingOverriddenByChildren).toBe(true);
    expect(globalS2.overriddenByChildrenLabel).toBe("Overridden (1 API, 1 route)");
    expect(globalS2.childOverrides).toHaveLength(2);

    const globalS6 = computeStageOverrideStatus({
      stage: 6,
      target: { kind: "GLOBAL" },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(globalS6.hasActiveSettingOverriddenByChildren).toBe(false);
    expect(globalS6.overriddenByChildrenLabel).toBe("Custom (1 route)");

    // 2. API level checks
    const apiS2 = computeStageOverrideStatus({
      stage: 2,
      target: { kind: "API", apiId: sampleApi.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(apiS2.overridesHigher).toBe(true);
    expect(apiS2.overridesHigherLabel).toBe("Overrides Global");
    expect(apiS2.globalTakesPrecedence).toBe(true);
    expect(apiS2.overriddenByChildrenLabel).toBe("Overridden by 1 route");

    const apiS3 = computeStageOverrideStatus({
      stage: 3,
      target: { kind: "API", apiId: sampleApi.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(apiS3.overridesHigher).toBe(false);
    expect(apiS3.hasActiveSettingOverriddenByChildren).toBe(true);
    expect(apiS3.overriddenByChildrenLabel).toBe("Overridden by 1 route");

    // 3. ROUTE level checks (overriding route vs inherited sibling route)
    const routeS2 = computeStageOverrideStatus({
      stage: 2,
      target: { kind: "ROUTE", routeId: sampleRoute.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(routeS2.overridesHigherLabel).toBe("Overrides API & Global");
    expect(routeS2.globalTakesPrecedence).toBe(true);

    const routeS3 = computeStageOverrideStatus({
      stage: 3,
      target: { kind: "ROUTE", routeId: sampleRoute.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(routeS3.overridesHigher).toBe(true);
    expect(routeS3.overridesHigherLabel).toBe("Overrides API");
    expect(routeS3.globalTakesPrecedence).toBe(false);

    const inheritedSiblingS3 = computeStageOverrideStatus({
      stage: 3,
      target: { kind: "ROUTE", routeId: secondRoute.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(inheritedSiblingS3.overridesHigher).toBe(false);
    expect(inheritedSiblingS3.overridesHigherLabel).toBeNull();

    // Summary counts
    const apiSummary = summarizeOverridesForTarget({
      target: { kind: "API", apiId: sampleApi.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(apiSummary.overridesHigherStages).toBe(1);
    expect(apiSummary.overriddenByChildrenStages).toBe(2);
    expect(apiSummary.customChildrenOnlyStages).toBe(1);

    // SSR rendering across Global, API, and Route views
    const globalHtml = renderToStaticMarkup(
      React.createElement(PolicyDesigner, {
        env: "DEV",
        apis: [sampleApi],
        routes,
        policies: layeredPolicies,
        apps: [],
        target: { kind: "GLOBAL" },
        focusStage: { stage: 2, token: 1 },
        preview: { valid: true, errors: [] },
        busy: false,
        onSavePolicy: async () => {},
        onTogglePolicy: async () => {},
        onDeletePolicy: async () => {},
        onRefreshPreview: async () => {},
        onChangeTarget: () => {},
      })
    );
    expect(globalHtml).toContain("Overridden (1 API, 1 route)");
    expect(globalHtml).toContain("1 stage overridden below");
    expect(globalHtml).toContain("Overridden in inner level(s):");
    expect(globalHtml).toContain("API · Orders API");

    const apiHtml = renderToStaticMarkup(
      React.createElement(PolicyDesigner, {
        env: "DEV",
        apis: [sampleApi],
        routes,
        policies: layeredPolicies,
        apps: [],
        target: { kind: "API", apiId: sampleApi.id },
        focusStage: { stage: 3, token: 2 },
        preview: { valid: true, errors: [] },
        busy: false,
        onSavePolicy: async () => {},
        onTogglePolicy: async () => {},
        onDeletePolicy: async () => {},
        onRefreshPreview: async () => {},
        onChangeTarget: () => {},
      })
    );
    expect(apiHtml).toContain("Overrides Global");
    expect(apiHtml).toContain("Overridden by 1 route");
    expect(apiHtml).toContain("2 stages overridden below");
    expect(apiHtml).toContain("GET /v1/orders");

    const routeHtml = renderToStaticMarkup(
      React.createElement(PolicyDesigner, {
        env: "DEV",
        apis: [sampleApi],
        routes,
        policies: layeredPolicies,
        apps: [],
        target: { kind: "ROUTE", routeId: sampleRoute.id },
        focusStage: { stage: 3, token: 3 },
        preview: { valid: true, errors: [] },
        busy: false,
        onSavePolicy: async () => {},
        onTogglePolicy: async () => {},
        onDeletePolicy: async () => {},
        onRefreshPreview: async () => {},
        onChangeTarget: () => {},
      })
    );
    expect(routeHtml).toContain("Overrides API &amp; Global");
    expect(routeHtml).toContain("Overrides API");
    expect(routeHtml).toContain("2 stages override higher level");
    expect(routeHtml).toContain("View API · Orders API");
  });
});
