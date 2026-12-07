import http from "node:http";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getSystemDashboard } from "@/app/api/v1/system/dashboard/route";
import { GET as getSystemHealth } from "@/app/api/v1/system/health/route";
import DashboardView from "@/components/DashboardView";
import GatewayConsole from "@/components/GatewayConsole";
import type {
  AnalyticsSummaryState,
  AuditLogRecord,
  RouteRecord,
  SnapshotRecord,
  SystemHealthState,
} from "@/components/types";
import {
  computeSnapshotSyncStatus,
  extractUniqueUpstreamsFromSnapshot,
  parsePrometheusMetricSummary,
} from "@/lib/system-health";

describe("M10-04 System Dashboard & /api/v1/system/dashboard", () => {
  let mockAdminServer: http.Server;
  let mockAdminUrl = "";

  beforeAll(async () => {
    mockAdminServer = http.createServer((req, res) => {
      if (req.url === "/admin/status") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            status: "ONLINE",
            uptime_secs: 1231200,
            active_snapshot_version: 42,
            routes_loaded: 28,
            cpu_usage_pct: 24.0,
            memory_used_mb: 3277,
            memory_total_mb: 8192,
            process_rss_mb: 18.4,
            redis_connected: true,
            upstream_health: {
              healthy: 6,
              total: 6,
              open_circuits: [],
            },
          })
        );
        return;
      }
      if (req.url === "/metrics") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/plain; version=0.0.4");
        res.end(
          [
            'gateway_requests_total{status_class="2xx"} 450',
            'gateway_requests_total{status_class="4xx"} 2',
            "gateway_upstream_errors_total 0",
            "gateway_cache_hits_total 120",
            "gateway_config_version 42",
            "gateway_routes_loaded 28",
          ].join("\n")
        );
        return;
      }
      res.statusCode = 404;
      res.end("Not Found");
    });

    await new Promise<void>((resolve) => {
      mockAdminServer.listen(0, "127.0.0.1", () => {
        const addr = mockAdminServer.address();
        if (addr && typeof addr === "object") {
          mockAdminUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      mockAdminServer.close(() => resolve());
    });
  });

  it("parses Prometheus metrics, extracts unique upstreams, and computes In Sync vs Out of Sync status", () => {
    const parsed = parsePrometheusMetricSummary(
      [
        'gateway_requests_total{status_class="2xx"} 100',
        'gateway_requests_total{status_class="5xx"} 3',
        "gateway_upstream_errors_total 2",
        "gateway_cache_hits_total 44",
        "gateway_config_version 9",
        "gateway_routes_loaded 6",
      ].join("\n")
    );
    expect(parsed.requestsTotal).toBe(103);
    expect(parsed.upstreamErrorsTotal).toBe(2);
    expect(parsed.cacheHitsTotal).toBe(44);
    expect(parsed.configVersion).toBe(9);
    expect(parsed.routesLoaded).toBe(6);

    const upstreams = extractUniqueUpstreamsFromSnapshot({
      routes: [
        {
          effective_policy: {
            routing: {
              upstreams: [{ url: "http://127.0.0.1:9000" }, { url: "http://127.0.0.1:9001" }],
              conditions: [{ upstreams: [{ url: "http://127.0.0.1:9000" }] }],
            },
          },
        },
      ],
    });
    expect(upstreams).toEqual(["http://127.0.0.1:9000", "http://127.0.0.1:9001"]);

    expect(
      computeSnapshotSyncStatus({
        dataPlaneOnline: true,
        dataPlaneVersion: 42,
        latestPublishedVersion: 42,
      })
    ).toBe("IN_SYNC");
    expect(
      computeSnapshotSyncStatus({
        dataPlaneOnline: true,
        dataPlaneVersion: 41,
        latestPublishedVersion: 42,
      })
    ).toBe("OUT_OF_SYNC");
    expect(
      computeSnapshotSyncStatus({
        dataPlaneOnline: false,
        dataPlaneVersion: null,
        latestPublishedVersion: 42,
      })
    ).toBe("UNKNOWN");
  });

  it("collects live PostgreSQL, Redis, OS resources, and Data Plane ONLINE/OFFLINE health via GET /api/v1/system/dashboard", async () => {
    const onlineRes = await getSystemDashboard(
      new Request(
        `http://localhost/api/v1/system/dashboard?adminUrl=${encodeURIComponent(mockAdminUrl)}`,
        { headers: { "x-actor-id": "admin" } }
      )
    );
    expect(onlineRes.status).toBe(200);
    const onlineJson = (await onlineRes.json()) as { data: SystemHealthState };
    expect(onlineJson.data.dataPlane.status).toBe("ONLINE");
    expect(onlineJson.data.dataPlane.configVersion).toBe(42);
    expect(onlineJson.data.dataPlane.routesLoaded).toBe(28);
    expect(onlineJson.data.dataPlane.uptimeSecs).toBe(1231200);
    expect(onlineJson.data.dataPlane.rssMb).toBe(18.4);
    expect(onlineJson.data.dataPlane.requestsTotal).toBe(452);
    expect(onlineJson.data.redis.status).toBe("CONNECTED");
    expect(onlineJson.data.postgres.status).toBe("CONNECTED");
    expect(onlineJson.data.resources.cpuUsagePct).toBe(24);
    expect(onlineJson.data.resources.ramTotalGb).toBe(8);
    expect(onlineJson.data.resources.upstreamHealthyCount).toBe(6);
    expect(onlineJson.data.resources.upstreamTotalCount).toBe(6);

    const offlineRes = await getSystemHealth(
      new Request(
        "http://localhost/api/v1/system/health?adminUrl=http://127.0.0.1:1",
        { headers: { "x-actor-id": "admin" } }
      )
    );
    expect(offlineRes.status).toBe(200);
    const offlineJson = (await offlineRes.json()) as { data: SystemHealthState };
    expect(offlineJson.data.dataPlane.status).toBe("OFFLINE");
    expect(offlineJson.data.snapshotSync?.status).toBe("UNKNOWN");
    expect(offlineJson.data.redis.status).toBe("CONNECTED");
    expect(offlineJson.data.postgres.status).toBe("CONNECTED");
  });

  it("renders System Dashboard sections, In Sync pill, sparklines, service statuses, and activity feed", () => {
    const sampleHealth: SystemHealthState = {
      checkedAt: "2026-12-07T16:00:00.000Z",
      dataPlane: {
        status: "ONLINE",
        adminUrl: "http://127.0.0.1:9090",
        configVersion: 42,
        routesLoaded: 28,
        uptimeSecs: 1231200,
        rssMb: 18,
        requestsTotal: 452000,
        upstreamErrorsTotal: 0,
        cacheHitsTotal: 12000,
      },
      redis: { status: "CONNECTED", latencyMs: 1.2 },
      postgres: { status: "CONNECTED", latencyMs: 3.4 },
      snapshotSync: {
        status: "IN_SYNC",
        latestPublishedVersion: 42,
        dataPlaneVersion: 42,
      },
      resources: {
        cpuUsagePct: 24,
        ramUsedGb: 3.2,
        ramTotalGb: 8,
        ramUsagePct: 40,
        processRssMb: 18,
        activeRoutes: 28,
        upstreamHealthyCount: 6,
        upstreamTotalCount: 6,
      },
    };

    const sampleAnalytics: AnalyticsSummaryState = {
      totalRequests: 452000,
      count4xx: 40,
      count5xx: 5,
      errorRate4xxPct: 0.01,
      errorRate5xxPct: 0,
      latencyPercentiles: { p50Ms: 12, p95Ms: 48, p99Ms: 92, avgMs: 19 },
      topApis: [],
      consumerQuotas: [],
      timeSeries: [
        {
          bucketStartMs: 1000,
          label: "10:00",
          requestCount: 100,
          count4xx: 0,
          count5xx: 0,
          errorRatePct: 0,
          p95LatencyMs: 35,
        },
        {
          bucketStartMs: 2000,
          label: "10:05",
          requestCount: 140,
          count4xx: 1,
          count5xx: 0,
          errorRatePct: 0.7,
          p95LatencyMs: 48,
        },
      ],
    };

    const routes: RouteRecord[] = [];
    const snapshots: SnapshotRecord[] = [
      {
        version: 42,
        checksumSha256: "sha256:abc",
        publishedBy: "Alice",
        createdAt: new Date(Date.now() - 12 * 60_000).toISOString(),
        payloadJson: {},
      },
    ];
    const auditLogs: AuditLogRecord[] = [
      {
        id: "aud_1",
        actor: "Alice",
        action: "UPDATE_POLICY",
        resourceType: "POLICY",
        resourceId: "pol_orders",
        createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      },
    ];

    const html = renderToStaticMarkup(
      React.createElement(DashboardView, {
        systemHealth: sampleHealth,
        analytics: sampleAnalytics,
        routes,
        snapshots,
        auditLogs,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefreshNow: () => {},
        onOpenAnalytics: () => {},
        onOpenSettings: () => {},
      })
    );

    expect(html).toContain("System Dashboard");
    expect(html).toContain("Auto-refresh: 5s");
    expect(html).toContain("Rust Data Plane");
    expect(html).toContain("ONLINE");
    expect(html).toContain("In Sync");
    expect(html).toContain("Synced v42");
    expect(html).toContain("18 MB RSS");
    expect(html).toContain("Redis 7");
    expect(html).toContain("(1.2ms latency)");
    expect(html).toContain("PostgreSQL 16");
    expect(html).toContain("(3.4ms latency)");
    expect(html).toContain("Server CPU Usage");
    expect(html).toContain("24%");
    expect(html).toContain("Server RAM Usage");
    expect(html).toContain("3.2 GB");
    expect(html).toContain("Active Routes");
    expect(html).toContain("28");
    expect(html).toContain("Upstream Health");
    expect(html).toContain("6/6");
    expect(html).toContain("Quick Traffic Summary (24h)");
    expect(html).toContain("452K");
    expect(html).toContain("48ms");
    expect(html).toContain("0.01%");
    expect(html).toContain("<svg");
    expect(html).toContain("Recent Publish &amp; Audit Activity");
    expect(html).toContain("v42 published by Alice");

    const consoleHtml = renderToStaticMarkup(React.createElement(GatewayConsole));
    expect(consoleHtml).toContain("System Dashboard");
    expect(consoleHtml).toContain("Dashboard");
  });
});
