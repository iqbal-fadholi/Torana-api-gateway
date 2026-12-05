import http from "node:http";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as executePlayground } from "@/app/api/v1/playground/execute/route";
import AnalyticsView from "@/components/AnalyticsView";
import ApisView from "@/components/ApisView";
import TryItPlayground from "@/components/TryItPlayground";
import type { AnalyticsSummaryState, ApiRecord, RouteRecord } from "@/components/types";

describe("M9-03 Built-in Try It Gateway Playground & Live Request Trace Viewer", () => {
  let mockGatewayServer: http.Server;
  let gatewayBaseUrl = "";

  beforeAll(async () => {
    mockGatewayServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.setHeader("X-Request-ID", "req-playground-trace-1");
        res.setHeader("X-Cache", "MISS");
        res.setHeader("X-RateLimit-Remaining", "59");
        res.end(
          JSON.stringify({
            echoedMethod: req.method,
            echoedUrl: req.url,
            receivedApiKey: req.headers["x-api-key"] ?? null,
            receivedCustom: req.headers["x-custom-test"] ?? null,
            receivedBody: bodyText || null,
          })
        );
      });
    });

    await new Promise<void>((resolve) => {
      mockGatewayServer.listen(0, "127.0.0.1", () => {
        const addr = mockGatewayServer.address();
        if (addr && typeof addr === "object") {
          gatewayBaseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      mockGatewayServer.close(() => resolve());
    });
  });

  it("executes a test request via POST /api/v1/playground/execute and captures latency, body, and gateway headers", async () => {
    const res = await executePlayground(
      new Request("http://localhost/api/v1/playground/execute", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "admin",
        },
        body: JSON.stringify({
          method: "POST",
          path: "/v1/orders/42?mode=fast",
          targetUrl: gatewayBaseUrl,
          apiKey: "gw_live_test_playground",
          headers: { "X-Custom-Test": "m9-03" },
          body: JSON.stringify({ item: "sku-9" }),
        }),
      })
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      status: number;
      latencyMs: number;
      gatewayMeta: {
        requestId: string | null;
        cacheStatus: string | null;
        rateLimitRemaining: string | null;
      };
      parsedJson: {
        echoedMethod: string;
        echoedUrl: string;
        receivedApiKey: string;
        receivedCustom: string;
      };
    };

    expect(json.status).toBe(200);
    expect(json.latencyMs).toBeGreaterThanOrEqual(0);
    expect(json.gatewayMeta.requestId).toBe("req-playground-trace-1");
    expect(json.gatewayMeta.cacheStatus).toBe("MISS");
    expect(json.gatewayMeta.rateLimitRemaining).toBe("59");
    expect(json.parsedJson.echoedMethod).toBe("POST");
    expect(json.parsedJson.echoedUrl).toBe("/v1/orders/42?mode=fast");
    expect(json.parsedJson.receivedApiKey).toBe("gw_live_test_playground");
    expect(json.parsedJson.receivedCustom).toBe("m9-03");
  });

  it("renders TryItPlayground, ApisView Try It button, and AnalyticsView Live Request Trace Viewer", () => {
    const sampleApi: ApiRecord = {
      id: "api_pg",
      name: "Playground API",
      slug: "playground-api",
      version: "v1",
      protocol: "REST",
      basePath: "/v1/orders",
      status: "ACTIVE",
    };
    const sampleRoute: RouteRecord = {
      id: "rt_pg_1",
      apiId: "api_pg",
      method: "GET",
      pathPattern: "/v1/orders/{id}",
      mockEnabled: false,
      mockResponseJson: null,
    };

    const pgHtml = renderToStaticMarkup(
      React.createElement(TryItPlayground, {
        open: true,
        routes: [sampleRoute],
        apps: [],
        initialRoute: sampleRoute,
        activeActor: "admin",
        onClose: () => {},
      })
    );
    expect(pgHtml).toContain("Gateway Playground");
    expect(pgHtml).toContain("X-API-Key");
    expect(pgHtml).toContain("/v1/orders/1");

    const apisHtml = renderToStaticMarkup(
      React.createElement(ApisView, {
        apis: [sampleApi],
        routes: [sampleRoute],
        selectedApiId: sampleApi.id,
        busy: false,
        onSelectApi: () => {},
        onCreateApi: async () => {},
        onDeleteApi: async () => {},
        onImportOpenApi: async () => {},
        onCreateRoute: async () => {},
        onToggleRouteMock: async () => {},
        onDeleteRoute: async () => {},
        onOpenPolicyDesigner: () => {},
        onOpenPlayground: () => {},
      })
    );
    expect(apisHtml).toContain(">Try It<");

    const analytics: AnalyticsSummaryState = {
      totalRequests: 1,
      count4xx: 0,
      count5xx: 0,
      errorRate4xxPct: 0,
      errorRate5xxPct: 0,
      latencyPercentiles: { p50Ms: 12, p95Ms: 12, p99Ms: 12, avgMs: 12 },
      topApis: [],
      consumerQuotas: [],
      recentTraces: [
        {
          api_id: "api_pg",
          route_id: "rt_pg_1",
          consumer_id: "app_demo",
          method: "GET",
          path: "/v1/orders/42",
          status: 200,
          latency_ms: 12,
          timestamp_ms: Date.now(),
        },
      ],
    };

    const analyticsHtml = renderToStaticMarkup(
      React.createElement(AnalyticsView, {
        analytics,
        busy: false,
        onRefresh: async () => {},
      })
    );
    expect(analyticsHtml).toContain("Live Request Trace Viewer");
    expect(analyticsHtml).toContain("/v1/orders/42");
    expect(analyticsHtml).toContain("app_demo");
  });
});
