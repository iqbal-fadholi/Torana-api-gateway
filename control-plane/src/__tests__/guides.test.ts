import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileSnapshotFromInputs } from "@/compiler";
import AliasesView from "@/components/AliasesView";
import ApisView from "@/components/ApisView";
import ConsumersView from "@/components/ConsumersView";
import GatewayConsole from "@/components/GatewayConsole";
import HelpTooltip from "@/components/HelpTooltip";
import PolicyDesigner from "@/components/PolicyDesigner";
import type { ApiRecord, PolicyRecord, RouteRecord } from "@/components/types";
import {
  FIELD_HELP_TOOLTIPS,
  POLICY_STAGE_GUIDES,
  getStageGuide,
} from "@/lib/policy-guides";

describe("M11-01 Guided Mode, Contextual Guide Tab (8 Stages) & Field-Level Helper Tooltips", () => {
  const sampleApi: ApiRecord = {
    id: "api_guides",
    name: "Orders API",
    slug: "orders-api",
    version: "v1",
    protocol: "REST",
    basePath: "/v1/orders",
    status: "ACTIVE",
  };

  const sampleRoute: RouteRecord = {
    id: "rt_guides",
    apiId: "api_guides",
    method: "POST",
    pathPattern: "/v1/orders/{id}",
    mockEnabled: false,
    mockResponseJson: null,
  };

  it("provides complete educational guide content and compilable safe examples for all 8 stages", () => {
    expect(POLICY_STAGE_GUIDES.map((g) => g.stage)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    for (const guide of POLICY_STAGE_GUIDES) {
      expect(guide.title.length).toBeGreaterThan(3);
      expect(guide.whatDoesItDo.length).toBeGreaterThan(20);
      expect(guide.whenToUse.length).toBeGreaterThan(15);
      expect(guide.dataFlowSteps).toHaveLength(3);
      expect(guide.quickTip.length).toBeGreaterThan(15);
      expect(guide.commonPitfalls.length).toBeGreaterThanOrEqual(1);
      expect(guide.beforeAfter.beforeCode.length).toBeGreaterThan(0);
      expect(guide.beforeAfter.afterCode.length).toBeGreaterThan(0);
      expect(guide.safeExample.label).toBe("Apply Safe Example");

      const stagePolicyTypeMap: Record<number, string> = {
        1: "THREAT_PROTECTION",
        2: "TRANSPORT",
        3: "IDENTIFY_AND_AUTHORIZE",
        4: "REQUEST_PROCESSING",
        5: "ROUTING",
        6: "TRAFFIC_MONITORING",
        7: "RESPONSE_PROCESSING",
        8: "ERROR_HANDLING",
      };

      const policies = [
        {
          id: `pol_safe_${guide.stage}`,
          scopeType: guide.safeExample.recommendedScope,
          scopeId:
            guide.safeExample.recommendedScope === "GLOBAL"
              ? null
              : guide.safeExample.recommendedScope === "API"
                ? sampleApi.id
                : sampleRoute.id,
          stage: guide.stage,
          policyType: stagePolicyTypeMap[guide.stage],
          configJson: guide.safeExample.configJson,
          enabled: true,
          priority: 0,
        },
      ];

      if (guide.stage !== 5) {
        policies.push({
          id: `pol_base_routing_${guide.stage}`,
          scopeType: "METHOD",
          scopeId: sampleRoute.id,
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
        });
      }

      if (guide.stage === 6) {
        policies.push({
          id: `pol_base_auth_${guide.stage}`,
          scopeType: "METHOD",
          scopeId: sampleRoute.id,
          stage: 3,
          policyType: "IDENTIFY_AND_AUTHORIZE",
          configJson: getStageGuide(3).safeExample.configJson,
          enabled: true,
          priority: 0,
        });
      }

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

  it("includes technical field tooltips across PolicyDesigner, ApisView, AliasesView, and ConsumersView", () => {
    const requiredKeys = [
      "trust_x_forwarded_for",
      "jwks_uri",
      "lookup_mode",
      "strip_prefix",
      "scope_precedence",
      "alias_syntax",
      "api_base_path",
      "api_key_grace",
      "plan_rate_limit_rpm",
    ];
    for (const key of requiredKeys) {
      expect(FIELD_HELP_TOOLTIPS[key]).toBeDefined();
      const tooltipHtml = renderToStaticMarkup(
        React.createElement(HelpTooltip, { fieldKey: key, guidedMode: true })
      );
      expect(tooltipHtml).toContain(`aria-label="Help: ${FIELD_HELP_TOOLTIPS[key].title}"`);
    }
  });

  it("omits Guided Mode toggle from header bar and renders Guide tab + Apply Safe Example in PolicyDesigner", () => {
    const consoleHtml = renderToStaticMarkup(React.createElement(GatewayConsole));
    expect(consoleHtml).not.toContain("Guided Mode:");
    expect(consoleHtml).not.toContain(">Policies<");

    const policies: PolicyRecord[] = [
      {
        id: "pol_stage3",
        scopeType: "METHOD",
        scopeId: sampleRoute.id,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: { methods: ["API_KEY"], lookup_mode: "REGISTERED_APPS" },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_stage5",
        scopeType: "METHOD",
        scopeId: sampleRoute.id,
        stage: 5,
        policyType: "ROUTING",
        configJson: { upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }] },
        enabled: true,
        priority: 0,
      },
    ];

    const designerHtml = renderToStaticMarkup(
      React.createElement(PolicyDesigner, {
        env: "DEV",
        apis: [sampleApi],
        routes: [sampleRoute],
        policies,
        apps: [],
        target: { kind: "ROUTE", routeId: sampleRoute.id },
        preview: { valid: true, errors: [] },
        guidedMode: true,
        busy: false,
        onSavePolicy: async () => {},
        onTogglePolicy: async () => {},
        onDeletePolicy: async () => {},
        onRefreshPreview: async () => {},
      })
    );

    expect(designerHtml).toContain(">Guide<");
    expect(designerHtml).toContain(">Effective JSON<");
    expect(designerHtml).toContain(">Diff<");
    expect(designerHtml).toContain("Stage 3 of 8");
    expect(designerHtml).toContain("Best at: METHOD");
    expect(designerHtml).toContain("When to use:");
    expect(designerHtml).toContain("Usage Tips");
    expect(designerHtml).toContain("Watch out");
    expect(designerHtml).toContain("Apply Safe Example");
    expect(designerHtml).toContain("Help: Scope Precedence Waterfall");
    expect(designerHtml).not.toContain("Select stage guide");
    expect(designerHtml).not.toContain("How Data Flows");
    expect(designerHtml).not.toContain("Before / After Example");
    expect(designerHtml).not.toContain("8-Stage Pipeline Position Diagram");
    expect(designerHtml).not.toContain("Dry-Run Simulator");

    // Technical field ? tooltips inside ApisView, AliasesView, ConsumersView
    const apisHtml = renderToStaticMarkup(
      React.createElement(ApisView, {
        apis: [sampleApi],
        routes: [sampleRoute],
        selectedApiId: sampleApi.id,
        guidedMode: true,
        busy: false,
        onSelectApi: () => {},
        onCreateApi: async () => {},
        onDeleteApi: async () => {},
        onImportOpenApi: async () => {},
        onCreateRoute: async () => {},
        onToggleRouteMock: async () => {},
        onDeleteRoute: async () => {},
        onOpenPolicyDesigner: () => {},
      })
    );
    expect(apisHtml).toContain("Help: API Base Path");
    expect(apisHtml).toContain("Overview &amp; Routes");
    expect(apisHtml).toContain("Policy Flow");

    const aliasesHtml = renderToStaticMarkup(
      React.createElement(AliasesView, {
        env: "DEV",
        aliases: [],
        guidedMode: true,
        busy: false,
        onCreateAlias: async () => {},
        onDeleteAlias: async () => {},
      })
    );
    expect(aliasesHtml).toContain("Help: Environment Alias (${alias.NAME})");
    expect(aliasesHtml).toContain("Help: Mask &amp; Encrypt Secret Alias");

    const consumersHtml = renderToStaticMarkup(
      React.createElement(ConsumersView, {
        apis: [sampleApi],
        apps: [
          {
            id: "app_demo",
            name: "Mobile iOS",
            status: "ACTIVE",
            apiKeyHash: "sha256:abcdef0123456789",
          },
        ],
        packages: [],
        plans: [],
        subscriptions: [],
        guidedMode: true,
        busy: false,
        onCreateApp: async () => {},
        onCreatePackage: async () => {},
        onCreatePlan: async () => {},
        onCreateSubscription: async () => {},
      })
    );
    expect(consumersHtml).toContain("Help: Zero-Downtime Key Rotation Grace Period");
  });
});
