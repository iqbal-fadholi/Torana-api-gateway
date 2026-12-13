import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AliasesView from "@/components/AliasesView";
import ConsumersView from "@/components/ConsumersView";
import type {
  AliasRecord,
  ApiRecord,
  ApplicationRecord,
  PackageRecord,
  PlanRecord,
  SubscriptionRecord,
} from "@/components/types";

describe("Table-first layout for AliasesView and ConsumersView (matching ApisView)", () => {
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
  ];

  const sampleApps: ApplicationRecord[] = [
    {
      id: "app_ios",
      name: "Mobile App iOS",
      status: "ACTIVE",
      apiKeyHash: "sha256:1234567890abcdef1234567890abcdef",
    },
    {
      id: "app_partner",
      name: "Partner B2B Portal",
      status: "ACTIVE",
      apiKeyHash: "sha256:fedcba0987654321fedcba0987654321",
    },
  ];

  const samplePackages: PackageRecord[] = [
    {
      id: "pkg_core",
      name: "Commerce Core Bundle",
      description: "Core commerce endpoints",
      apiIds: ["api_orders"],
      status: "ACTIVE",
    },
  ];

  const samplePlans: PlanRecord[] = [
    {
      id: "plan_pro",
      packageId: "pkg_core",
      name: "Pro Tier",
      rateLimitRpm: 120,
      monthlyQuota: 50000,
      priceMonthlyCents: 4900,
      status: "ACTIVE",
    },
  ];

  const sampleSubscriptions: SubscriptionRecord[] = [
    {
      id: "sub_1",
      applicationId: "app_ios",
      planId: "plan_pro",
      status: "ACTIVE",
    },
  ];

  const sampleAliases: AliasRecord[] = [
    {
      id: "al_backend",
      env: "DEV",
      name: "BACKEND_BASE_URL",
      value: "http://127.0.0.1:9000",
      isSecret: false,
    },
    {
      id: "al_secret",
      env: "PROD",
      name: "STRIPE_SECRET_KEY",
      value: "********",
      isSecret: true,
    },
  ];

  it("renders AliasesView table-first with toolbar, pagination, and modal CTA (no inline form)", () => {
    const html = renderToStaticMarkup(
      React.createElement(AliasesView, {
        env: "DEV",
        aliases: sampleAliases,
        guidedMode: true,
        busy: false,
        onCreateAlias: async () => true,
        onUpdateAlias: async () => true,
        onDeleteAlias: async () => {},
      })
    );

    expect(html).toContain("<table");
    expect(html).not.toContain("<form");
    expect(html).toContain("Add Alias");
    expect(html).toContain('aria-label="Search aliases"');
    expect(html).toContain('aria-label="Filter by Environment"');
    expect(html).toContain('aria-label="Filter by Visibility"');
    expect(html).toContain("${alias.BACKEND_BASE_URL}");
    expect(html).toContain("http://127.0.0.1:9000");
    expect(html).toContain("${alias.STRIPE_SECRET_KEY}");
    expect(html).toContain("••••••••");
    expect(html).toContain("Secret");
    expect(html).toContain("Plaintext");
    expect(html).toContain(">Edit<");
    expect(html).toContain("Rows per page");
    expect(html).toContain("aliases");

    const emptyHtml = renderToStaticMarkup(
      React.createElement(AliasesView, {
        env: "DEV",
        aliases: [],
        guidedMode: true,
        busy: false,
        onCreateAlias: async () => true,
        onDeleteAlias: async () => {},
      })
    );
    expect(emptyHtml).not.toContain("<form");
    expect(emptyHtml).toContain("No environment aliases configured yet.");
    expect(emptyHtml).toContain("Add Alias");
  });

  it("renders ConsumersView Applications tab table-first with toolbar, pagination, and modal CTA (no inline form)", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConsumersView, {
        apis: sampleApis,
        apps: sampleApps,
        packages: samplePackages,
        plans: samplePlans,
        subscriptions: sampleSubscriptions,
        initialSubTab: "apps",
        guidedMode: true,
        busy: false,
        onCreateApp: async () => true,
        onDeleteApp: async () => {},
        onRotateAppKey: async () => {},
        onCreatePackage: async () => true,
        onCreatePlan: async () => true,
        onCreateSubscription: async () => true,
      })
    );

    expect(html).toContain("<table");
    expect(html).not.toContain("<form");
    expect(html).toContain("Register App");
    expect(html).toContain('aria-label="Search applications"');
    expect(html).toContain('aria-label="Filter applications by status"');
    expect(html).toContain("Mobile App iOS");
    expect(html).toContain("Partner B2B Portal");
    expect(html).toContain("Pro Tier");
    expect(html).toContain("Rotate Key");
    expect(html).toContain("Rows per page");
    expect(html).toContain("applications");
  });

  it("renders ConsumersView Packages & Plans tab table-first with plans and packages tables (no inline form)", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConsumersView, {
        apis: sampleApis,
        apps: sampleApps,
        packages: samplePackages,
        plans: samplePlans,
        subscriptions: sampleSubscriptions,
        initialSubTab: "monetization",
        guidedMode: true,
        busy: false,
        onCreateApp: async () => true,
        onCreatePackage: async () => true,
        onDeletePackage: async () => {},
        onCreatePlan: async () => true,
        onDeletePlan: async () => {},
        onCreateSubscription: async () => true,
      })
    );

    expect(html).toContain("<table");
    expect(html).not.toContain("<form");
    expect(html).toContain("Tiered Plans");
    expect(html).toContain("API Packages (1)");
    expect(html).toContain("Create Package");
    expect(html).toContain("Create Plan");
    expect(html).toContain("Add Plan");
    expect(html).toContain('aria-label="Search plans"');
    expect(html).toContain('aria-label="Filter plans by package"');
    expect(html).toContain("Pro Tier");
    expect(html).toContain("Commerce Core Bundle");
    expect(html).toContain("Orders API");
    expect(html).toContain("50,000");
    expect(html).toContain("1 sub");
  });

  it("renders ConsumersView Subscriptions tab table-first with toolbar, pagination, and modal CTA (no inline form)", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConsumersView, {
        apis: sampleApis,
        apps: sampleApps,
        packages: samplePackages,
        plans: samplePlans,
        subscriptions: sampleSubscriptions,
        initialSubTab: "subscriptions",
        guidedMode: true,
        busy: false,
        onCreateApp: async () => true,
        onCreatePackage: async () => true,
        onCreatePlan: async () => true,
        onCreateSubscription: async () => true,
        onDeleteSubscription: async () => {},
      })
    );

    expect(html).toContain("<table");
    expect(html).not.toContain("<form");
    expect(html).toContain("Activate Subscription");
    expect(html).toContain('aria-label="Search subscriptions"');
    expect(html).toContain('aria-label="Filter subscriptions by plan"');
    expect(html).toContain('aria-label="Filter subscriptions by status"');
    expect(html).toContain("Mobile App iOS");
    expect(html).toContain("Pro Tier");
    expect(html).toContain("Commerce Core Bundle");
    expect(html).toContain("120 RPM · 50,000/mo");
    expect(html).toContain("Rows per page");
    expect(html).toContain("subscriptions");
  });
});
