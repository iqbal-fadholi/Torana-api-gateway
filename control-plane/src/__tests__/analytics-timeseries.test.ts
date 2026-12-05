import Redis from "ioredis";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import { POST as ingestAnalytics } from "@/app/api/v1/analytics/ingest/route";
import { GET as getAnalyticsSummary } from "@/app/api/v1/analytics/summary/route";
import AnalyticsView from "@/components/AnalyticsView";
import { type AnalyticsEvent, buildAnalyticsSummary } from "@/lib/analytics";

describe("M10-03 Time-Series Analytics Charts & Filtering", () => {
  const testPrefix = `gw_m10_03_${Date.now()}`;

  afterAll(async () => {
    const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379", {
      lazyConnect: true,
    });
    try {
      await redis.connect();
      await redis.del(`${testPrefix}:analytics:events`);
    } finally {
      redis.disconnect();
    }
  });

  it("aggregates chronological time-series buckets and filters by apiId and consumerId", () => {
    const baseMin = Math.floor(Date.UTC(2026, 5, 1, 10, 0, 0) / 60000) * 60000;
    const events: AnalyticsEvent[] = [
      // Bucket 10:00 — api_orders, app_mobile (2 reqs: 200 @ 10ms, 502 @ 200ms)
      {
        api_id: "api_orders",
        route_id: "rt_1",
        consumer_id: "app_mobile",
        method: "GET",
        path: "/v1/orders",
        status: 200,
        latency_ms: 10,
        timestamp_ms: baseMin + 5_000,
      },
      {
        api_id: "api_orders",
        route_id: "rt_1",
        consumer_id: "app_mobile",
        method: "GET",
        path: "/v1/orders",
        status: 502,
        latency_ms: 200,
        timestamp_ms: baseMin + 25_000,
      },
      // Bucket 10:01 — api_payments, app_partner (2 reqs: 200 @ 30ms, 404 @ 40ms)
      {
        api_id: "api_payments",
        route_id: "rt_2",
        consumer_id: "app_partner",
        method: "POST",
        path: "/v1/payments",
        status: 200,
        latency_ms: 30,
        timestamp_ms: baseMin + 65_000,
      },
      {
        api_id: "api_orders",
        route_id: "rt_1",
        consumer_id: "app_partner",
        method: "GET",
        path: "/v1/orders",
        status: 404,
        latency_ms: 40,
        timestamp_ms: baseMin + 75_000,
      },
    ];

    const apiNames = new Map([
      ["api_orders", "Orders API"],
      ["api_payments", "Payments API"],
    ]);
    const apps = [
      {
        id: "app_mobile",
        name: "Mobile App",
        usedMonthlyQuota: 10,
        planMonthlyQuota: 1000,
        planRateLimitRpm: 120,
      },
      {
        id: "app_partner",
        name: "Partner App",
        usedMonthlyQuota: 20,
        planMonthlyQuota: 5000,
        planRateLimitRpm: 600,
      },
    ];

    // Unfiltered summary
    const allSummary = buildAnalyticsSummary({ events, apiNames, apps });
    expect(allSummary.totalRequests).toBe(4);
    expect(allSummary.timeSeries).toHaveLength(2);
    expect(allSummary.timeSeries[0].label).toBe("10:00");
    expect(allSummary.timeSeries[0].requestCount).toBe(2);
    expect(allSummary.timeSeries[0].errorRatePct).toBe(50);
    expect(allSummary.timeSeries[0].p95LatencyMs).toBe(200);
    expect(allSummary.timeSeries[1].label).toBe("10:01");
    expect(allSummary.timeSeries[1].requestCount).toBe(2);
    expect(allSummary.availableConsumers).toEqual(["app_mobile", "app_partner"]);

    // Filter by API + Consumer
    const filtered = buildAnalyticsSummary({
      events,
      apiNames,
      apps,
      filters: { apiId: "api_orders", consumerId: "app_partner" },
    });
    expect(filtered.totalRequests).toBe(1);
    expect(filtered.timeSeries).toHaveLength(1);
    expect(filtered.timeSeries[0].p95LatencyMs).toBe(40);
    expect(filtered.filteredBy).toEqual({
      apiId: "api_orders",
      consumerId: "app_partner",
    });
  });

  it("supports ?apiId and ?consumerId query filters on GET /api/v1/analytics/summary", async () => {
    const now = Date.now();
    const ingestRes = await ingestAnalytics(
      new Request("http://localhost/api/v1/analytics/ingest", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({
          prefix: testPrefix,
          events: [
            {
              api_id: "api_alpha",
              route_id: "rt_a",
              consumer_id: "app_c1",
              method: "GET",
              path: "/alpha",
              status: 200,
              latency_ms: 12,
              timestamp_ms: now - 60_000,
            },
            {
              api_id: "api_beta",
              route_id: "rt_b",
              consumer_id: "app_c2",
              method: "POST",
              path: "/beta",
              status: 500,
              latency_ms: 95,
              timestamp_ms: now,
            },
          ],
        }),
      })
    );
    expect(ingestRes.status).toBe(201);

    const filteredRes = await getAnalyticsSummary(
      new Request(
        `http://localhost/api/v1/analytics/summary?prefix=${encodeURIComponent(testPrefix)}&apiId=api_beta&consumerId=app_c2`,
        { headers: { "x-actor-id": "admin" } }
      )
    );
    expect(filteredRes.status).toBe(200);
    const json = (await filteredRes.json()) as {
      data: {
        totalRequests: number;
        count5xx: number;
        timeSeries: Array<{ requestCount: number; p95LatencyMs: number }>;
      };
    };
    expect(json.data.totalRequests).toBe(1);
    expect(json.data.count5xx).toBe(1);
    expect(json.data.timeSeries).toHaveLength(1);
    expect(json.data.timeSeries[0].p95LatencyMs).toBe(95);
  });

  it("renders AnalyticsView time-series SVG charts and API/consumer filters", () => {
    const html = renderToStaticMarkup(
      createElement(AnalyticsView, {
        analytics: {
          totalRequests: 12,
          count4xx: 1,
          count5xx: 1,
          errorRate4xxPct: 8.33,
          errorRate5xxPct: 8.33,
          latencyPercentiles: { p50Ms: 14, p95Ms: 88, p99Ms: 120, avgMs: 25 },
          topApis: [
            {
              apiId: "api_orders",
              apiName: "Orders",
              requestCount: 12,
              count4xx: 1,
              count5xx: 1,
              errorRatePct: 16.67,
              avgLatencyMs: 25,
            },
          ],
          consumerQuotas: [],
          recentTraces: [],
          timeSeries: [
            {
              bucketStartMs: 1_700_000_000_000,
              label: "10:00",
              requestCount: 5,
              count4xx: 0,
              count5xx: 0,
              errorRatePct: 0,
              p95LatencyMs: 22,
            },
            {
              bucketStartMs: 1_700_000_060_000,
              label: "10:01",
              requestCount: 7,
              count4xx: 1,
              count5xx: 1,
              errorRatePct: 28.57,
              p95LatencyMs: 88,
            },
          ],
          availableConsumers: ["app_mobile"],
          filteredBy: { apiId: "api_orders", consumerId: null },
        },
        apis: [
          {
            id: "api_orders",
            name: "Orders API",
            slug: "orders",
            version: "1.0.0",
            protocol: "REST",
            basePath: "/v1/orders",
            status: "ACTIVE",
            tags: [],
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
        filters: { apiId: "api_orders", consumerId: "" },
        onFilterChange: async () => {},
        busy: false,
        onRefresh: async () => {},
      })
    );

    expect(html).toContain("Filter by API");
    expect(html).toContain("Filter by Consumer");
    expect(html).toContain("Clear Filters");
    expect(html).toContain("Throughput Time-Series");
    expect(html).toContain("Error Rate Time-Series");
    expect(html).toContain("p95 Latency Time-Series");
    expect(html).toContain("Throughput time-series chart");
    expect(html).toContain("Error rate time-series chart");
    expect(html).toContain("p95 latency time-series chart");
  });
});
