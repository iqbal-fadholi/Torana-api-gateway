import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileSnapshotFromInputs } from "@/compiler";
import GatewayConsole from "@/components/GatewayConsole";
import OnboardingChecklist from "@/components/OnboardingChecklist";
import PlaybooksView from "@/components/PlaybooksView";
import QuickGlossaryModal from "@/components/QuickGlossaryModal";
import type { ApiRecord, PolicyRecord, RouteRecord, SnapshotRecord } from "@/components/types";
import {
  GATEWAY_GLOSSARY,
  RECIPE_PLAYBOOKS,
  computeOnboardingChecklist,
  filterGlossaryTerms,
} from "@/lib/onboarding-and-recipes";

describe("M11-03 First-Run Onboarding Checklist, Use-Case Recipe Playbooks & Searchable Quick Glossary", () => {
  const sampleApi: ApiRecord = {
    id: "api_m11_03",
    name: "Orders API",
    slug: "orders-api",
    version: "v1",
    protocol: "REST",
    basePath: "/v1/orders",
    status: "ACTIVE",
  };

  const sampleRoute: RouteRecord = {
    id: "rt_m11_03",
    apiId: "api_m11_03",
    method: "GET",
    pathPattern: "/v1/orders",
    mockEnabled: false,
    mockResponseJson: null,
  };

  it("auto-checks the 4-step Onboarding Checklist based on actual DB and analytics state", () => {
    const empty = computeOnboardingChecklist({
      apis: [],
      policies: [],
      snapshots: [],
      analytics: null,
    });
    expect(empty.steps).toHaveLength(4);
    expect(empty.completedCount).toBe(0);
    expect(empty.allCompleted).toBe(false);

    const partial = computeOnboardingChecklist({
      apis: [sampleApi],
      policies: [
        {
          id: "pol_auth",
          scopeType: "API",
          scopeId: sampleApi.id,
          stage: 3,
          policyType: "IDENTIFY_AND_AUTHORIZE",
          configJson: { methods: ["API_KEY"] },
          enabled: true,
          priority: 0,
        },
      ],
      snapshots: [],
      analytics: null,
    });
    expect(partial.completedCount).toBe(2);
    expect(partial.steps[0].completed).toBe(true);
    expect(partial.steps[1].completed).toBe(true);
    expect(partial.steps[2].completed).toBe(false);
    expect(partial.steps[3].completed).toBe(false);

    const snap: SnapshotRecord = {
      version: 1,
      checksumSha256: "sha256:123",
      publishedBy: "admin",
      createdAt: "2026-12-07T00:00:00Z",
      payloadJson: {},
    };

    const done = computeOnboardingChecklist({
      apis: [sampleApi],
      policies: [
        {
          id: "pol_auth",
          scopeType: "API",
          scopeId: sampleApi.id,
          stage: 3,
          policyType: "IDENTIFY_AND_AUTHORIZE",
          configJson: { methods: ["API_KEY"] },
          enabled: true,
          priority: 0,
        },
      ],
      snapshots: [snap],
      analytics: {
        totalRequests: 3,
        count4xx: 0,
        count5xx: 0,
        errorRate4xxPct: 0,
        errorRate5xxPct: 0,
        latencyPercentiles: { p50Ms: 5, p95Ms: 10, p99Ms: 12, avgMs: 6 },
        topApis: [],
        consumerQuotas: [],
      },
    });
    expect(done.completedCount).toBe(4);
    expect(done.allCompleted).toBe(true);

    const checklistHtml = renderToStaticMarkup(
      React.createElement(OnboardingChecklist, {
        summary: partial,
        onAction: () => {},
        onDismiss: () => {},
      })
    );
    expect(checklistHtml).toContain("1. Daftarkan / Import API");
    expect(checklistHtml).toContain("2. Pilih Preset Keamanan");
    expect(checklistHtml).toContain("3. Publish Snapshot");
    expect(checklistHtml).toContain("4. Tes di Playground");
    expect(checklistHtml).toContain("2/4 completed");
    expect(checklistHtml).toContain("Dismiss Onboarding Checklist");
  });

  it("provides at least 4 compilable Recipe Playbooks with inline SVG flow diagrams and Terapkan Recipe", () => {
    expect(RECIPE_PLAYBOOKS.length).toBeGreaterThanOrEqual(4);
    expect(RECIPE_PLAYBOOKS.map((r) => r.title)).toEqual([
      "Public Mobile API",
      "Partner B2B Rate-Limited API",
      "Frontend Mock Sandbox",
      "Zero-Downtime Canary Release",
    ]);

    for (const recipe of RECIPE_PLAYBOOKS) {
      const compiledPolicies: PolicyRecord[] = recipe.policies.map((p, idx) => ({
        id: `pol_${recipe.id}_${idx}`,
        scopeType: "API",
        scopeId: sampleApi.id,
        stage: p.stage,
        policyType: p.policyType,
        configJson: p.configJson,
        enabled: true,
        priority: 0,
      }));

      const snapshot = compileSnapshotFromInputs({
        version: 1,
        env: "DEV",
        apis: [sampleApi],
        routes: [
          {
            ...sampleRoute,
            mockEnabled: Boolean(recipe.enableMockOnFirstRoute),
          },
        ],
        policies: compiledPolicies,
        applications: [],
        aliases: [],
      });
      expect(snapshot.routes).toHaveLength(1);
    }

    const playbooksHtml = renderToStaticMarkup(
      React.createElement(PlaybooksView, {
        apis: [sampleApi],
        busy: false,
        onApplyRecipe: async () => {},
      })
    );
    expect(playbooksHtml).toContain("Playbooks &amp; Recipes");
    expect(playbooksHtml).toContain("Public Mobile API");
    expect(playbooksHtml).toContain("Partner B2B Rate-Limited API");
    expect(playbooksHtml).toContain("Frontend Mock Sandbox");
    expect(playbooksHtml).toContain("Zero-Downtime Canary Release");
    expect(playbooksHtml).toContain("<svg");
    expect(playbooksHtml).toContain("Terapkan Recipe");
  });

  it("provides searchable Quick Glossary covering all required API Gateway terms and Cmd+K trigger", () => {
    const requiredTerms = [
      "JWT",
      "JWKS",
      "CIDR",
      "CORS Preflight",
      "RFC 7807",
      "Hot Reload",
      "Alias",
      "Token Bucket",
    ];
    for (const term of requiredTerms) {
      expect(GATEWAY_GLOSSARY.some((g) => g.term === term)).toBe(true);
      const filtered = filterGlossaryTerms(term);
      expect(filtered.some((g) => g.term === term)).toBe(true);
    }

    const modalHtml = renderToStaticMarkup(
      React.createElement(QuickGlossaryModal, { open: true, onClose: () => {} })
    );
    expect(modalHtml).toContain("API Gateway Quick Glossary");
    for (const term of requiredTerms) {
      expect(modalHtml).toContain(term);
    }

    const consoleHtml = renderToStaticMarkup(React.createElement(GatewayConsole));
    expect(consoleHtml).toContain("First-Run Onboarding Checklist");
    expect(consoleHtml).toContain("Open Quick Glossary");
    expect(consoleHtml).toContain("Search anything (Cmd+K)");
    expect(consoleHtml).toContain("Playbooks");
  });
});
