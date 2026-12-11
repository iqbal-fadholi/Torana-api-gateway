import { describe, expect, it } from "vitest";
import type { ConfigSnapshot } from "@/compiler/types";
import { buildPublishReviewSummary } from "@/lib/publish-review";
import { publishSnapshotSchema } from "@/lib/validation";

function makeSnapshot(overrides: Partial<ConfigSnapshot> = {}): ConfigSnapshot {
  return {
    version: 1,
    checksum: "abc123",
    generated_at: "2026-12-12T00:00:00.000Z",
    global_threat_protection: {
      trust_x_forwarded_for: false,
      max_body_bytes: 1048576,
      max_json_depth: 32,
      global_rps_limit: 500,
      ip_denylist: [],
    },
    routes: [
      {
        route_id: "rt_1",
        api_id: "api_1",
        protocol: "REST",
        method: "GET",
        path_pattern: "/v1/orders",
        mock: { enabled: false },
        effective_policy: {
          transport: { require_https: false, on_plain_http: "REJECT_403" },
          routing: {
            strategy: "STRAIGHT_THROUGH",
            connect_timeout_ms: 2000,
            read_timeout_ms: 5000,
            upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
          },
          error_handling: { format: "RFC7807", hide_upstream_details: true },
        },
      },
    ],
    applications: {
      app_1: {
        api_key_hashes: ["hash_1"],
        plan_rate_limit_rpm: 120,
        plan_monthly_quota: 10000,
      },
    },
    ...overrides,
  };
}

describe("Publish Review Summary & Validation", () => {
  it("marks all items as ADDED on initial publish (no baseline snapshot)", () => {
    const draft = makeSnapshot({ version: 1 });
    const summary = buildPublishReviewSummary({
      publishedSnapshot: null,
      draftSnapshot: draft,
      apis: [
        {
          id: "api_1",
          name: "Orders API",
          slug: "orders",
          version: "v1",
          protocol: "REST",
          basePath: "/v1/orders",
          status: "ACTIVE",
        },
      ],
      apps: [{ id: "app_1", name: "Mobile App", status: "ACTIVE", apiKeyHash: "hash_1" }],
    });

    expect(summary.hasBaseline).toBe(false);
    expect(summary.counts.added).toBe(3); // global + 1 route + 1 app
    expect(summary.counts.modified).toBe(0);
    expect(summary.counts.removed).toBe(0);
    expect(summary.globalSecurity.status).toBe("ADDED");
    expect(summary.routesByApi[0]?.apiName).toBe("Orders API");
    expect(summary.routesByApi[0]?.items[0]?.status).toBe("ADDED");
    expect(summary.applications[0]?.appName).toBe("Mobile App");
    expect(summary.applications[0]?.status).toBe("ADDED");
  });

  it("reports 0 changes when draft matches published snapshot (ignoring version/checksum/generated_at)", () => {
    const published = makeSnapshot({ version: 4, checksum: "old", generated_at: "2026-12-11T00:00:00Z" });
    const draft = makeSnapshot({ version: 5, checksum: "new", generated_at: "2026-12-12T00:00:00Z" });

    const summary = buildPublishReviewSummary({
      publishedSnapshot: published,
      draftSnapshot: draft,
    });

    expect(summary.hasBaseline).toBe(true);
    expect(summary.baselineVersion).toBe(4);
    expect(summary.counts.totalChanged).toBe(0);
    expect(summary.counts.unchanged).toBe(3);
    expect(summary.jsonDiff.hasChanges).toBe(false);
  });

  it("detects modified global security, modified/added/removed routes, and modified consumer quotas", () => {
    const published = makeSnapshot({
      version: 2,
      routes: [
        makeSnapshot().routes[0],
        {
          ...makeSnapshot().routes[0],
          route_id: "rt_removed",
          method: "DELETE",
          path_pattern: "/v1/orders/{id}",
        },
      ],
    });

    const draft = makeSnapshot({
      version: 3,
      global_threat_protection: {
        ...makeSnapshot().global_threat_protection,
        global_rps_limit: 250,
      },
      routes: [
        {
          ...makeSnapshot().routes[0],
          effective_policy: {
            ...makeSnapshot().routes[0].effective_policy,
            traffic_monitoring: {
              rate_limits: [{ key_by: "IP", limit: 60, window_secs: 60 }],
            },
          },
        },
        {
          ...makeSnapshot().routes[0],
          route_id: "rt_new",
          method: "POST",
          path_pattern: "/v1/orders",
        },
      ],
      applications: {
        app_1: {
          api_key_hashes: ["hash_1", "hash_2"],
          plan_rate_limit_rpm: 300,
          plan_monthly_quota: 10000,
        },
      },
    });

    const summary = buildPublishReviewSummary({
      publishedSnapshot: published,
      draftSnapshot: draft,
    });

    expect(summary.globalSecurity.status).toBe("MODIFIED");
    expect(summary.globalSecurity.fields[0]?.label).toBe("global_rps_limit");
    expect(summary.globalSecurity.fields[0]?.before).toBe("500");
    expect(summary.globalSecurity.fields[0]?.after).toBe("250");

    const routeItems = summary.routesByApi[0]?.items ?? [];
    const rt1 = routeItems.find((r) => r.routeId === "rt_1");
    const rtNew = routeItems.find((r) => r.routeId === "rt_new");
    const rtRemoved = routeItems.find((r) => r.routeId === "rt_removed");
    expect(rt1?.status).toBe("MODIFIED");
    expect(rt1?.changedStages).toContain("Stage 6 · Traffic");
    expect(rtNew?.status).toBe("ADDED");
    expect(rtRemoved?.status).toBe("REMOVED");

    expect(summary.applications[0]?.status).toBe("MODIFIED");
    expect(summary.applications[0]?.keyCountBefore).toBe(1);
    expect(summary.applications[0]?.keyCountAfter).toBe(2);
    expect(summary.counts.added).toBe(1);
    expect(summary.counts.modified).toBe(3);
    expect(summary.counts.removed).toBe(1);
    expect(summary.counts.totalChanged).toBe(5);
  });

  it("validates optional releaseNote in publishSnapshotSchema", () => {
    const ok = publishSnapshotSchema.safeParse({
      env: "PROD",
      publishedBy: "admin",
      releaseNote: "  Enable 60 RPM rate limit for /v1/orders  ",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.releaseNote).toBe("Enable 60 RPM rate limit for /v1/orders");
    }

    const tooLong = publishSnapshotSchema.safeParse({
      env: "DEV",
      publishedBy: "admin",
      releaseNote: "x".repeat(501),
    });
    expect(tooLong.success).toBe(false);
  });
});
