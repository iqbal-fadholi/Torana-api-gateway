import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ConsumersView from "@/components/ConsumersView";
import GatewayConsole from "@/components/GatewayConsole";
import GlobalSearchModal from "@/components/GlobalSearchModal";
import PolicyDesigner from "@/components/PolicyDesigner";
import type {
  AliasRecord,
  ApiRecord,
  ApplicationRecord,
  PackageRecord,
  PlanRecord,
  PolicyRecord,
  PolicyTemplateRecord,
  RouteRecord,
} from "@/components/types";
import {
  MAX_RECENT_SEARCH_ITEMS,
  RECENT_SEARCH_STORAGE_KEY,
  buildGlobalSearchIndex,
  clearRecentSearchIds,
  filterAndRankSearchItems,
  loadRecentSearchIds,
  pushRecentSearchId,
  splitHighlightSegments,
  type SearchInputData,
} from "@/lib/global-search";

describe("Global Search Anything (Index, Ranking, Deep-Links, Security & UI)", () => {
  const sampleApis: ApiRecord[] = [
    {
      id: "api_orders",
      name: "Orders API",
      slug: "orders-api",
      version: "v1",
      protocol: "REST",
      basePath: "/v1/orders",
      status: "ACTIVE",
    },
    {
      id: "api_payments",
      name: "Payments API",
      slug: "payments-api",
      version: "v2",
      protocol: "REST",
      basePath: "/v2/payments",
      status: "DRAFT",
    },
  ];

  const sampleRoutes: RouteRecord[] = [
    {
      id: "rt_orders_create",
      apiId: "api_orders",
      method: "POST",
      pathPattern: "/v1/orders/{order_id}",
      mockEnabled: false,
      mockResponseJson: null,
    },
    {
      id: "rt_payments_list",
      apiId: "api_payments",
      method: "GET",
      pathPattern: "/v2/payments",
      mockEnabled: true,
      mockResponseJson: { status_code: 200, body: { ok: true } },
    },
  ];

  const samplePolicies: PolicyRecord[] = [
    {
      id: "pol_global_threat",
      scopeType: "GLOBAL",
      scopeId: null,
      stage: 1,
      policyType: "THREAT_PROTECTION",
      configJson: { max_body_bytes: 1048576 },
      enabled: true,
      priority: 0,
    },
    {
      id: "pol_orders_auth",
      scopeType: "API",
      scopeId: "api_orders",
      stage: 3,
      policyType: "IDENTIFY_AND_AUTHORIZE",
      configJson: { methods: ["API_KEY"] },
      enabled: true,
      priority: 0,
    },
    {
      id: "pol_route_rl",
      scopeType: "METHOD",
      scopeId: "rt_orders_create",
      stage: 6,
      policyType: "TRAFFIC_OPTIMIZATION",
      configJson: { rate_limits: [{ key_by: "APPLICATION", limit: 120, window_secs: 60 }] },
      enabled: true,
      priority: 0,
    },
  ];

  const sampleApps: ApplicationRecord[] = [
    {
      id: "app_mobile",
      name: "Mobile iOS App",
      status: "ACTIVE",
      apiKeyHash: "sha256:super-secret-hash-do-not-index",
    },
  ];

  const samplePackages: PackageRecord[] = [
    {
      id: "pkg_commerce",
      name: "Commerce Core Bundle",
      description: "Orders & Payments APIs",
      apiIds: ["api_orders", "api_payments"],
      status: "ACTIVE",
    },
  ];

  const samplePlans: PlanRecord[] = [
    {
      id: "plan_pro",
      packageId: "pkg_commerce",
      name: "Pro Tier",
      rateLimitRpm: 300,
      monthlyQuota: 100000,
      priceMonthlyCents: 4900,
      status: "ACTIVE",
    },
  ];

  const sampleAliases: AliasRecord[] = [
    {
      id: "al_backend",
      env: "DEV",
      name: "ORDERS_BACKEND_URL",
      value: "http://orders-dev:8080",
      isSecret: false,
    },
    {
      id: "al_stripe_key",
      env: "PROD",
      name: "STRIPE_UPSTREAM_SECRET",
      value: "sk_live_ULTRA_SENSITIVE_VALUE_999",
      isSecret: true,
    },
  ];

  const sampleTemplates: PolicyTemplateRecord[] = [
    {
      id: "tpl_public",
      name: "Public External Standard",
      description: "HTTPS + JWT + 100 RPM + CORS",
      policiesJson: [
        { stage: 2, policy_type: "TRANSPORT", config_json: { require_https: true } },
        { stage: 3, policy_type: "IDENTIFY_AND_AUTHORIZE", config_json: { methods: ["JWT"] } },
      ],
    },
  ];

  const sampleData: SearchInputData = {
    apis: sampleApis,
    routes: sampleRoutes,
    policies: samplePolicies,
    apps: sampleApps,
    packages: samplePackages,
    plans: samplePlans,
    aliases: sampleAliases,
    templates: sampleTemplates,
  };

  it("indexes all 8 core categories and maps accurate smart deep-link actions", () => {
    const index = buildGlobalSearchIndex(sampleData);

    const apiItem = index.find((item) => item.id === "api:api_orders");
    expect(apiItem?.action).toEqual({ kind: "api", apiId: "api_orders" });

    const routeItem = index.find((item) => item.id === "route:rt_orders_create");
    expect(routeItem?.method).toBe("POST");
    expect(routeItem?.action).toEqual({ kind: "route", routeId: "rt_orders_create" });

    // Legacy GLOBAL policies are excluded from the per-API Policy Flow search index
    const globalPolicyItem = index.find((item) => item.id === "policy:pol_global_threat");
    expect(globalPolicyItem).toBeUndefined();
    expect(index.find((item) => item.id === "page:policies")).toBeUndefined();

    const apiPolicyItem = index.find((item) => item.id === "policy:pol_orders_auth");
    expect(apiPolicyItem?.action).toEqual({
      kind: "policy",
      target: { kind: "API", apiId: "api_orders" },
      stage: 3,
    });

    const methodPolicyItem = index.find((item) => item.id === "policy:pol_route_rl");
    expect(methodPolicyItem?.action).toEqual({
      kind: "policy",
      target: { kind: "ROUTE", routeId: "rt_orders_create" },
      stage: 6,
    });

    const appItem = index.find((item) => item.id === "consumer:app:app_mobile");
    expect(appItem?.action).toEqual({ kind: "consumer", subTab: "apps", entityId: "app_mobile" });

    const planItem = index.find((item) => item.id === "consumer:plan:plan_pro");
    expect(planItem?.action).toEqual({
      kind: "consumer",
      subTab: "monetization",
      entityId: "plan_pro",
    });

    const aliasItem = index.find((item) => item.id === "alias:al_stripe_key");
    expect(aliasItem?.action).toEqual({
      kind: "alias",
      env: "PROD",
      aliasId: "al_stripe_key",
    });

    const templateItem = index.find((item) => item.id === "template:tpl_public");
    expect(templateItem?.action).toEqual({ kind: "template", templateId: "tpl_public" });

    const playbookItem = index.find((item) => item.id === "playbook:public-mobile-api");
    expect(playbookItem?.action).toEqual({ kind: "playbook", playbookId: "public-mobile-api" });
  });

  it("never exposes or indexes secret alias values or consumer API key hashes", () => {
    const index = buildGlobalSearchIndex(sampleData);

    const secretAliasSearch = filterAndRankSearchItems(index, "sk_live_ULTRA_SENSITIVE_VALUE_999");
    expect(secretAliasSearch.items).toHaveLength(0);

    const apiKeyHashSearch = filterAndRankSearchItems(index, "super-secret-hash-do-not-index");
    expect(apiKeyHashSearch.items).toHaveLength(0);

    const secretAliasItem = index.find((item) => item.id === "alias:al_stripe_key");
    expect(secretAliasItem?.subtitle).not.toContain("sk_live_ULTRA_SENSITIVE_VALUE_999");
    expect(secretAliasItem?.subtitle).toContain("Secret value encrypted");
    expect(secretAliasItem?.badges).toContain("Secret");
  });

  it("supports multi-token ranking and per-category filtering with accurate counts", () => {
    const index = buildGlobalSearchIndex(sampleData);

    const postOrders = filterAndRankSearchItems(index, "POST /v1/orders");
    expect(postOrders.items.length).toBeGreaterThanOrEqual(1);
    expect(postOrders.items[0]?.id).toBe("route:rt_orders_create");
    expect(postOrders.countsByCategory.routes).toBe(1);

    const onlyPolicies = filterAndRankSearchItems(index, "orders", "policies");
    expect(onlyPolicies.items.every((item) => item.category === "policies")).toBe(true);
    expect(onlyPolicies.items.length).toBe(2);
    expect(onlyPolicies.countsByCategory.apis).toBe(1);
    expect(onlyPolicies.countsByCategory.routes).toBe(1);
    expect(onlyPolicies.countsByCategory.aliases).toBe(1);

    const prodAlias = filterAndRankSearchItems(index, "PROD stripe", "aliases");
    expect(prodAlias.items.map((i) => i.id)).toEqual(["alias:al_stripe_key"]);
  });

  it("splits highlight segments safely including regex special characters", () => {
    const segments = splitHighlightSegments("/v1/orders/{order_id}", "{order_id}");
    expect(segments).toEqual([
      { text: "/v1/orders/", matched: false },
      { text: "{order_id}", matched: true },
    ]);

    const multi = splitHighlightSegments("Orders API v1", "orders v1");
    expect(multi.filter((s) => s.matched).map((s) => s.text)).toEqual(["Orders", "v1"]);
  });

  it("persists, deduplicates, caps, and clears recent search IDs safely", () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    let recent: string[] = [];
    for (let i = 1; i <= MAX_RECENT_SEARCH_ITEMS + 2; i++) {
      recent = pushRecentSearchId(recent, `item:${i}`, fakeStorage);
    }
    expect(recent).toHaveLength(MAX_RECENT_SEARCH_ITEMS);
    expect(recent[0]).toBe(`item:${MAX_RECENT_SEARCH_ITEMS + 2}`);

    recent = pushRecentSearchId(recent, "item:4", fakeStorage);
    expect(recent[0]).toBe("item:4");
    expect(recent.filter((id) => id === "item:4")).toHaveLength(1);

    expect(loadRecentSearchIds(fakeStorage)).toEqual(recent);

    store.set(RECENT_SEARCH_STORAGE_KEY, "{not valid json");
    expect(loadRecentSearchIds(fakeStorage)).toEqual([]);

    expect(clearRecentSearchIds(fakeStorage)).toEqual([]);
    expect(store.has(RECENT_SEARCH_STORAGE_KEY)).toBe(false);
  });

  it("renders centered Search anything button in GatewayConsole and full GlobalSearchModal UI", () => {
    const consoleHtml = renderToStaticMarkup(React.createElement(GatewayConsole));
    expect(consoleHtml).toContain("Search anything...");
    expect(consoleHtml).toContain('aria-label="Search anything (Cmd+K)"');
    expect(consoleHtml).toContain('aria-label="Open Quick Glossary"');
    expect(consoleHtml).not.toContain('aria-label="Open Quick Glossary (Cmd+K)"');

    const modalHtml = renderToStaticMarkup(
      React.createElement(GlobalSearchModal, {
        open: true,
        data: sampleData,
        onClose: () => {},
        onSelectAction: () => {},
      })
    );
    expect(modalHtml).toContain("Search anything across the gateway");
    expect(modalHtml).toContain("Filter search results by category");
    expect(modalHtml).toContain("Orders API");
    expect(modalHtml).toContain("/v1/orders/{order_id}");
    expect(modalHtml).toContain("ORDERS_BACKEND_URL");
    expect(modalHtml).toContain("Mobile iOS App");
    expect(modalHtml).toContain("Public External Standard");
    expect(modalHtml).toContain("Public Mobile API");
    expect(modalHtml).toContain("Navigate");
    expect(modalHtml).not.toContain("sk_live_ULTRA_SENSITIVE_VALUE_999");
  });

  it("excludes glossary terms and operational records from scope and supports deep-link focus props", () => {
    const index = buildGlobalSearchIndex(sampleData);
    const categories = new Set(index.map((i) => i.category));
    expect(Array.from(categories).sort()).toEqual([
      "aliases",
      "apis",
      "consumers",
      "pages",
      "playbooks",
      "policies",
      "routes",
      "templates",
    ]);

    // Glossary-only terms like "Token Bucket" or "CIDR" are not indexed in Search Anything
    expect(filterAndRankSearchItems(index, "Token Bucket").items).toHaveLength(0);
    expect(filterAndRankSearchItems(index, "CIDR").items).toHaveLength(0);

    // PolicyDesigner honors focusStage deep-link prop
    const designerHtml = renderToStaticMarkup(
      React.createElement(PolicyDesigner, {
        env: "DEV",
        apis: sampleApis,
        routes: sampleRoutes,
        policies: samplePolicies,
        apps: sampleApps,
        target: { kind: "ROUTE", routeId: "rt_orders_create" },
        focusStage: { stage: 6, token: 1 },
        preview: { valid: true, errors: [] },
        busy: false,
        onSavePolicy: async () => {},
        onTogglePolicy: async () => {},
        onDeletePolicy: async () => {},
        onRefreshPreview: async () => {},
      })
    );
    expect(designerHtml).toContain("Stage 6");
    expect(designerHtml).toContain("Traffic Monitoring");

    // ConsumersView honors initialSubTab deep-link prop for Package/Plan selections
    const consumersHtml = renderToStaticMarkup(
      React.createElement(ConsumersView, {
        apis: sampleApis,
        apps: sampleApps,
        packages: samplePackages,
        plans: samplePlans,
        subscriptions: [],
        initialSubTab: "monetization",
        subTabToken: 1,
        busy: false,
        onCreateApp: async () => {},
        onCreatePackage: async () => {},
        onCreatePlan: async () => {},
        onCreateSubscription: async () => {},
      })
    );
    expect(consumersHtml).toContain("Commerce Core Bundle");
    expect(consumersHtml).toContain("Pro Tier");
  });
});
