import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileSnapshotFromInputs, PolicyCompileError } from "@/compiler";
import PolicyDesigner from "@/components/PolicyDesigner";
import {
  cleanStage3ConfigForSave,
  computeStageOverrideStatus,
  formatStageMetricSummary,
  hydrateStageDraftConfig,
  normalizeStage3Config,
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

  it("renders PolicyDesigner with 8 stages, Lucide SVGs, per-API scope pills, unified Save Policy Flow, Presets & Quick Fix", () => {
    const policies: PolicyRecord[] = [
      {
        id: "pol_api_tp",
        scopeType: "API",
        scopeId: sampleApi.id,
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

    // 8 pipeline stages + Lucide SVGs + per-API/route scope pills (no Global concept)
    expect(html).toContain("1. Threat Protection");
    expect(html).toContain("8. Error Handling");
    expect(html).toContain("lucide-shield-alert");
    expect(html).toContain("lucide-lock");
    expect(html).toContain("Route Override");
    expect(html).toContain("API Default");
    expect(html).toContain("Save Policy Flow");
    expect(html).not.toContain("GLOBAL SCOPE");
    expect(html).not.toContain("Save to Scope:");

    // Horizontal pipeline endpoints (Input -> 8 stages -> Output), active vs bypass flow & metric chips
    expect(html).toContain("INPUT");
    expect(html).toContain("OUTPUT");
    expect(html).toContain('data-flow-state="active"');
    expect(html).toContain('data-flow-state="bypass"');
    expect(html).toContain('data-stage-metric="1"');
    expect(html).toContain('data-stage-metric="6"');
    expect(html).toContain("1 MB");
    expect(html).toContain("60/60s");

    // Inspector tabs Effective JSON | Diff + selected stage settings panel for conflict Stage 3
    expect(html).not.toContain(">Settings<");
    expect(html).toContain(">Effective JSON<");
    expect(html).toContain(">Diff<");
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("Identify &amp; Authorize Settings");
    expect(html).toContain('id="stage-panel-3"');

    // Valid configuration renders selected Stage 3 settings panel below the 8-box rail alongside Inspector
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
    expect(validHtml).toContain('id="stage-panel-3"');
    expect(validHtml).toContain("Identify &amp; Authorize Settings");
    expect(validHtml).toContain('data-stage-status="active"');
    expect(validHtml).toContain('data-stage-status="bypass"');
    expect(validHtml).toContain("Direct · 5s");

    // Per-API Stage 1 Threat Protection compiles onto route.effective_policy.threat_protection
    const compiledWithPerApiTp = compileSnapshotFromInputs({
      version: 1,
      env: "DEV",
      apis: [sampleApi],
      routes: [sampleRoute],
      policies: [
        {
          id: "pol_api_tp",
          scopeType: "API",
          scopeId: sampleApi.id,
          stage: 1,
          policyType: "THREAT_PROTECTION",
          configJson: {
            trust_x_forwarded_for: true,
            max_body_bytes: 2097152,
            max_json_depth: 12,
            global_rps_limit: 1200,
            ip_denylist: ["203.0.113.9"],
          },
          enabled: true,
          priority: 0,
        },
        {
          id: "pol_api_rt",
          scopeType: "API",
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
      ],
      applications: [],
      aliases: [],
    });
    expect(compiledWithPerApiTp.routes[0]?.effective_policy.threat_protection).toEqual({
      trust_x_forwarded_for: true,
      max_body_bytes: 2097152,
      max_json_depth: 12,
      global_rps_limit: 1200,
      ip_denylist: ["203.0.113.9"],
    });

    // Metric formatter produces concise per-stage summaries for active & bypassed states
    expect(formatStageMetricSummary(1, { max_body_bytes: 2097152, global_rps_limit: 2500 }, true)).toBe(
      "2 MB · 2500 rps"
    );
    expect(formatStageMetricSummary(2, { require_https: true, on_plain_http: "REJECT_403" }, true)).toBe(
      "HTTPS · 403"
    );
    expect(formatStageMetricSummary(2, null, false)).toBe("Bypassed");
    expect(formatStageMetricSummary(3, { methods: ["JWT", "API_KEY"] }, true)).toBe(
      "JWT + API Key"
    );
    expect(formatStageMetricSummary(5, { strategy: "LOAD_BALANCER", upstreams: [{}, {}], read_timeout_ms: 3000 }, true)).toBe(
      "LB (2) · 3s"
    );
    expect(formatStageMetricSummary(6, { rate_limits: [{ limit: 120, window_secs: 60 }], cache: { enabled: true, ttl_secs: 45 } }, true)).toBe(
      "120/60s · Cache 45s"
    );
    expect(formatStageMetricSummary(8, { format: "RFC7807", hide_upstream_details: true }, true)).toBe(
      "RFC 7807 · Safe"
    );

    // 3 presets & Quick Fix button
    expect(html).toContain("Public External REST");
    expect(html).toContain("Internal Microservice");
    expect(html).toContain("Partner B2B High-Security");
    expect(html).toContain(`Quick Fix: Enable Stage 3 Auth on ${sampleRoute.id}`);
  });

  it("computes and renders 2-level per-API override statuses across API Default and Route Override targets", () => {
    const secondRoute: RouteRecord = {
      id: "rt_orders_create",
      apiId: sampleApi.id,
      method: "POST",
      pathPattern: "/v1/orders",
      mockEnabled: false,
      mockResponseJson: null,
    };

    const layeredPolicies: PolicyRecord[] = [
      // Stage 2: API + Route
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
      // Stage 6: Only Route configured (API unconfigured) + disabled child on second route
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

    // 1. API level checks
    const apiS2 = computeStageOverrideStatus({
      stage: 2,
      target: { kind: "API", apiId: sampleApi.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(apiS2.overridesHigher).toBe(false);
    expect(apiS2.hasActiveSettingOverriddenByChildren).toBe(true);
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

    const apiS6 = computeStageOverrideStatus({
      stage: 6,
      target: { kind: "API", apiId: sampleApi.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(apiS6.hasActiveSettingOverriddenByChildren).toBe(false);
    expect(apiS6.overriddenByChildrenLabel).toBe("Custom (1 route)");

    // 2. ROUTE level checks (overriding route vs inherited sibling route)
    const routeS2 = computeStageOverrideStatus({
      stage: 2,
      target: { kind: "ROUTE", routeId: sampleRoute.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(routeS2.overridesHigher).toBe(true);
    expect(routeS2.overridesHigherLabel).toBe("Overrides API");

    const routeS3 = computeStageOverrideStatus({
      stage: 3,
      target: { kind: "ROUTE", routeId: sampleRoute.id },
      policies: layeredPolicies,
      apis: [sampleApi],
      routes,
    });
    expect(routeS3.overridesHigher).toBe(true);
    expect(routeS3.overridesHigherLabel).toBe("Overrides API");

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
    expect(apiSummary.overridesHigherStages).toBe(0);
    expect(apiSummary.overriddenByChildrenStages).toBe(2);
    expect(apiSummary.customChildrenOnlyStages).toBe(1);

    // SSR rendering across API Default and Route Override views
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
    expect(apiHtml).toContain("API DEFAULT");
    expect(apiHtml).toContain("Overridden by 1 route");
    expect(apiHtml).toContain("2 stages overridden by routes");
    expect(apiHtml).toContain("GET /v1/orders");
    expect(apiHtml).not.toContain("Global Gateway Defaults");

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
    expect(routeHtml).toContain("ROUTE OVERRIDE");
    expect(routeHtml).toContain("Overrides API");
    expect(routeHtml).toContain("2 stages override API default");
    expect(routeHtml).toContain("View API · Orders API");
  });

  it("adapts Stage 3 Identify & Authorize form parameters and config normalization to each Authorization Type", () => {
    // 1. Normalization strips irrelevant fields when switching Authorization Types
    const jwtFromMixed = normalizeStage3Config(
      {
        methods: ["JWT", "API_KEY"],
        lookup_mode: "REGISTERED_APPS",
        api_key_header: "X-API-Key",
        jwks_uri: "https://idp.example.com/.well-known/jwks.json",
        jwt_issuer: "https://idp.example.com/",
        required_scopes: ["orders:read"],
        allowed_app_ids: ["app_1"],
        enforce_rate_limits_on_failure: true,
        cache_verified_tokens: true,
      },
      "JWT"
    );
    expect(jwtFromMixed).toEqual({
      methods: ["JWT"],
      lookup_mode: "REGISTERED_APPS",
      allowed_app_ids: ["app_1"],
      jwks_uri: "https://idp.example.com/.well-known/jwks.json",
      jwt_issuer: "https://idp.example.com/",
      required_scopes: ["orders:read"],
    });
    expect(jwtFromMixed).not.toHaveProperty("api_key_header");
    expect(jwtFromMixed).not.toHaveProperty("basic_users");
    expect(jwtFromMixed).not.toHaveProperty("enforce_rate_limits_on_failure");
    expect(jwtFromMixed).not.toHaveProperty("cache_verified_tokens");

    const apiKeyFromJwt = normalizeStage3Config(jwtFromMixed, "API_KEY");
    expect(apiKeyFromJwt).toEqual({
      methods: ["API_KEY"],
      lookup_mode: "REGISTERED_APPS",
      allowed_app_ids: ["app_1"],
      api_key_header: "X-API-Key",
    });
    expect(apiKeyFromJwt).not.toHaveProperty("jwks_uri");
    expect(apiKeyFromJwt).not.toHaveProperty("jwt_issuer");
    expect(apiKeyFromJwt).not.toHaveProperty("required_scopes");

    const basicFromApiKey = normalizeStage3Config(apiKeyFromJwt, "BASIC");
    expect(basicFromApiKey).toEqual({
      methods: ["BASIC"],
      lookup_mode: "REGISTERED_APPS",
      allowed_app_ids: ["app_1"],
      basic_users: {},
    });
    expect(basicFromApiKey).not.toHaveProperty("api_key_header");
    expect(basicFromApiKey).not.toHaveProperty("jwks_uri");

    const ipFromBasic = normalizeStage3Config(
      { ...basicFromApiKey, basic_users: { svc: "sha256:abc" } },
      "IP"
    );
    expect(ipFromBasic).toEqual({
      methods: ["IP"],
      allowed_ips: [],
    });
    expect(ipFromBasic).not.toHaveProperty("lookup_mode");
    expect(ipFromBasic).not.toHaveProperty("allowed_app_ids");
    expect(ipFromBasic).not.toHaveProperty("basic_users");
    expect(ipFromBasic).not.toHaveProperty("api_key_header");
    expect(ipFromBasic).not.toHaveProperty("jwks_uri");

    // Hydrating an existing JWT-only record does not leak default api_key_header
    const hydratedJwt = hydrateStageDraftConfig(
      3,
      {
        methods: ["JWT", "API_KEY"],
        lookup_mode: "REGISTERED_APPS",
        api_key_header: "X-API-Key",
        jwks_uri: "https://default.example/keys",
        allowed_app_ids: [],
      },
      {
        methods: ["JWT"],
        lookup_mode: "GLOBAL_APPS",
        jwks_uri: "https://real-idp.example/jwks.json",
      }
    );
    expect(hydratedJwt).toEqual({
      methods: ["JWT"],
      lookup_mode: "GLOBAL_APPS",
      jwks_uri: "https://real-idp.example/jwks.json",
    });
    expect(hydratedJwt).not.toHaveProperty("api_key_header");

    // Cleaning before save strips blank optional strings & blank claims/users
    const cleaned = cleanStage3ConfigForSave({
      methods: ["JWT"],
      lookup_mode: "GLOBAL_APPS",
      jwks_uri: "  https://idp.example/jwks.json  ",
      jwt_issuer: "   ",
      jwt_audience: "",
      required_claims: { "": "ignored", "org.tier": "enterprise" },
    });
    expect(cleaned).toEqual({
      methods: ["JWT"],
      lookup_mode: "GLOBAL_APPS",
      jwks_uri: "https://idp.example/jwks.json",
      required_claims: { "org.tier": "enterprise" },
    });

    // 2. SSR render check for every Authorization Type
    const renderStage3WithConfig = (configJson: Record<string, unknown>) =>
      renderToStaticMarkup(
        React.createElement(PolicyDesigner, {
          env: "DEV",
          apis: [sampleApi],
          routes: [sampleRoute],
          policies: [
            {
              id: "pol_s3_test",
              scopeType: "METHOD",
              scopeId: sampleRoute.id,
              stage: 3,
              policyType: "IDENTIFY_AND_AUTHORIZE",
              configJson,
              enabled: true,
              priority: 0,
            },
          ],
          apps: [
            {
              id: "app_mobile",
              name: "Mobile App",
              status: "ACTIVE",
              apiKeyHash: "sha256:abc",
            },
          ],
          target: { kind: "ROUTE", routeId: sampleRoute.id },
          focusStage: { stage: 3, token: 10 },
          preview: { valid: true, errors: [] },
          busy: false,
          onSavePolicy: async () => {},
          onTogglePolicy: async () => {},
          onDeletePolicy: async () => {},
          onRefreshPreview: async () => {},
        })
      );

    // JWT only: shows JWT fields, hides API Key Header & Basic Auth Credentials
    const jwtHtml = renderStage3WithConfig({
      methods: ["JWT"],
      lookup_mode: "REGISTERED_APPS",
      jwks_uri: "https://idp.example/jwks.json",
    });
    expect(jwtHtml).toContain("JWT JWKS URL");
    expect(jwtHtml).toContain("JWT Issuer (iss)");
    expect(jwtHtml).toContain("JWT Audience (aud)");
    expect(jwtHtml).toContain("Required Scopes");
    expect(jwtHtml).toContain("Required Claims");
    expect(jwtHtml).toContain("Allowed App IDs");
    expect(jwtHtml).not.toContain("API Key Header");
    expect(jwtHtml).not.toContain("Basic Auth Credentials");

    // API Key only: shows API Key Header, hides JWT/OIDC & Basic fields
    const apiKeyHtml = renderStage3WithConfig({
      methods: ["API_KEY"],
      lookup_mode: "REGISTERED_APPS",
      api_key_header: "X-API-Key",
    });
    expect(apiKeyHtml).toContain("API Key Header");
    expect(apiKeyHtml).toContain("Lookup Mode");
    expect(apiKeyHtml).toContain("Allowed App IDs");
    expect(apiKeyHtml).not.toContain("JWT JWKS URL");
    expect(apiKeyHtml).not.toContain("JWT Issuer");
    expect(apiKeyHtml).not.toContain("Required Scopes");
    expect(apiKeyHtml).not.toContain("Basic Auth Credentials");

    // JWT + API Key: shows both API Key Header & JWT fields, hides Basic
    const jwtApiKeyHtml = renderStage3WithConfig({
      methods: ["JWT", "API_KEY"],
      lookup_mode: "GLOBAL_APPS",
      api_key_header: "X-API-Key",
      jwks_uri: "https://idp.example/jwks.json",
    });
    expect(jwtApiKeyHtml).toContain("API Key Header");
    expect(jwtApiKeyHtml).toContain("JWT JWKS URL");
    expect(jwtApiKeyHtml).toContain("Required Scopes");
    expect(jwtApiKeyHtml).not.toContain("Allowed App IDs");
    expect(jwtApiKeyHtml).not.toContain("Basic Auth Credentials");

    // OAuth2 / OIDC: shows OIDC JWKS URL, OIDC Issuer, Required OAuth2 Scopes, hides API Key Header
    const oauthHtml = renderStage3WithConfig({
      methods: ["OAUTH2"],
      lookup_mode: "REGISTERED_APPS",
      jwks_uri: "https://oidc.example/.well-known/jwks.json",
    });
    expect(oauthHtml).toContain("OIDC / OAuth2 JWKS URL");
    expect(oauthHtml).toContain("OIDC Issuer (iss)");
    expect(oauthHtml).toContain("Required OAuth2 Scopes");
    expect(oauthHtml).not.toContain("API Key Header");
    expect(oauthHtml).not.toContain("Basic Auth Credentials");

    // HTTP Basic: shows Basic Auth Credentials, hides API Key Header & JWT fields
    const basicHtml = renderStage3WithConfig({
      methods: ["BASIC"],
      lookup_mode: "REGISTERED_APPS",
      basic_users: { svc: "sha256:abcd" },
    });
    expect(basicHtml).toContain("Basic Auth Credentials");
    expect(basicHtml).toContain("Add Basic User");
    expect(basicHtml).not.toContain("API Key Header");
    expect(basicHtml).not.toContain("JWT JWKS URL");
    expect(basicHtml).not.toContain("Required Scopes");

    // IP Allowlist: shows Allowed Client IPs / CIDRs, hides Lookup Mode, API Key, JWT, Basic, Allowed App IDs
    const ipHtml = renderStage3WithConfig({
      methods: ["IP"],
      allowed_ips: ["10.0.0.0/8"],
    });
    expect(ipHtml).toContain("Allowed Client IPs / CIDRs");
    expect(ipHtml).not.toContain("Lookup Mode");
    expect(ipHtml).not.toContain("API Key Header");
    expect(ipHtml).not.toContain("JWT JWKS URL");
    expect(ipHtml).not.toContain("Basic Auth Credentials");
    expect(ipHtml).not.toContain("Allowed App IDs");
  });
});
