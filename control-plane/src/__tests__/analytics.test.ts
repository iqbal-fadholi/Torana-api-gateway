import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChildProcess, execSync, spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import Redis from "ioredis";
import { ne } from "drizzle-orm";
import { NextRequest } from "next/server";
import {
  apis,
  applications,
  auditLogs,
  configSnapshots,
  ensureDatabaseSchema,
  getDb,
  packages,
  plans,
  policies,
  routes,
  subscriptions,
  teams,
} from "@/db";
import { POST as postApi } from "@/app/api/v1/apis/route";
import { POST as postRoute } from "@/app/api/v1/routes/route";
import { POST as postPolicy } from "@/app/api/v1/policies/route";
import { POST as postApp } from "@/app/api/v1/applications/route";
import { POST as postPackage } from "@/app/api/v1/packages/route";
import { POST as postPlan } from "@/app/api/v1/plans/route";
import { POST as postSubscription } from "@/app/api/v1/subscriptions/route";
import { POST as postTeam } from "@/app/api/v1/teams/route";
import { POST as publishSnapshot } from "@/app/api/v1/snapshots/publish/route";
import { GET as getAnalyticsSummary } from "@/app/api/v1/analytics/summary/route";
import { POST as ingestAnalytics } from "@/app/api/v1/analytics/ingest/route";
import { GET as getInternalSnapshot } from "@/app/internal/config/snapshot/route";

process.env.DATABASE_URL ??=
  "postgresql://gateway:gateway_dev_password@127.0.0.1:5432/gateway_cp";
process.env.REDIS_URL ??= "redis://127.0.0.1:6379";

function makeReq(
  url: string,
  method = "GET",
  body?: unknown,
  actorId?: string
): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (actorId) headers["x-actor-id"] = actorId;
  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Port alloc failed")));
        return;
      }
      const p = addr.port;
      srv.close(() => resolve(p));
    });
  });
}

async function waitForPort(port: number, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ host: "127.0.0.1", port });
      sock.once("connect", () => {
        sock.destroy();
        resolve(true);
      });
      sock.once("error", () => {
        sock.destroy();
        resolve(false);
      });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for port ${port}`);
}

async function resetState() {
  const db = getDb();
  await db.delete(subscriptions);
  await db.delete(plans);
  await db.delete(packages);
  await db.delete(policies);
  await db.delete(routes);
  await db.delete(apis);
  await db.delete(applications);
  await db.delete(configSnapshots);
  await db.delete(auditLogs);
  await db.delete(teams).where(ne(teams.id, "team_platform_admin"));

  const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  await redis.del("gw:analytics:events");
  redis.disconnect();
}

describe("M6-03 Observability & Usage Analytics Dashboard", () => {
  let internalServer: http.Server;
  let internalUrl = "";
  let gwProcess: ChildProcess | null = null;
  let gwPort = 0;

  beforeAll(async () => {
    await ensureDatabaseSchema();
    await resetState();

    internalServer = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        if (reqUrl.pathname === "/internal/config/snapshot") {
          const nextRes = await getInternalSnapshot(
            makeReq(`${internalUrl}${reqUrl.pathname}${reqUrl.search}`)
          );
          const text = await nextRes.text();
          res.writeHead(nextRes.status, {
            "content-type": nextRes.headers.get("content-type") ?? "application/json",
          });
          res.end(text);
          return;
        }
        res.writeHead(404);
        res.end("Not Found");
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });

    await new Promise<void>((resolve) =>
      internalServer.listen(0, "127.0.0.1", () => resolve())
    );
    const addr = internalServer.address();
    if (!addr || typeof addr === "string") throw new Error("Bind failed");
    internalUrl = `http://127.0.0.1:${addr.port}`;

    const dataPlaneDir = path.resolve(process.cwd(), "../data-plane");
    const binPath = path.join(dataPlaneDir, "target/debug/gateway-data-plane");
    execSync("cargo build --bin gateway-data-plane", {
      cwd: dataPlaneDir,
      stdio: "pipe",
      env: process.env,
    });

    gwPort = await getFreePort();
    gwProcess = spawn(binPath, [], {
      env: {
        ...process.env,
        GATEWAY_CONFIG_PATH: "",
        GATEWAY_LISTEN_ADDR: `127.0.0.1:${gwPort}`,
        CONTROL_PLANE_URL: internalUrl,
        REDIS_URL: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
        CONFIG_POLL_INTERVAL_SECS: "30",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForPort(gwPort);
    await new Promise((r) => setTimeout(r, 350));
  }, 30000);

  afterAll(async () => {
    if (gwProcess && !gwProcess.killed) {
      gwProcess.kill("SIGKILL");
    }
    if (internalServer) {
      await new Promise<void>((resolve) => internalServer.close(() => resolve()));
    }
    await resetState();
  });

  it("collects live Rust Data Plane request telemetry & quota usage and aggregates top APIs, 4xx/5xx error rates, p50/p95/p99 latency, and RBAC checks", async () => {
    const apiRes = await postApi(
      makeReq("http://localhost/api/v1/apis", "POST", {
        name: "Analytics Orders API",
        slug: "analytics-orders",
        basePath: "/analytics-orders",
        status: "ACTIVE",
      })
    );
    expect(apiRes.status).toBe(201);
    const apiId = ((await apiRes.json()) as { data: { id: string } }).data.id;

    await postRoute(
      makeReq("http://localhost/api/v1/routes", "POST", {
        apiId,
        method: "GET",
        pathPattern: "/analytics-orders",
        mockEnabled: true,
        mockResponseJson: { status_code: 200, body: { ok: true } },
      })
    );

    const apiKey = "analytics-consumer-key-123";
    const appRes = await postApp(
      makeReq("http://localhost/api/v1/applications", "POST", {
        name: "Analytics Mobile Client",
        apiKey,
      })
    );
    const appId = ((await appRes.json()) as { data: { id: string } }).data.id;

    const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
    await redis.del(`gw:rl:plan:${appId}`, `gw:quota:${appId}:current`);
    redis.disconnect();

    await postPolicy(
      makeReq("http://localhost/api/v1/policies", "POST", {
        scopeType: "API",
        scopeId: apiId,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: {
          methods: ["API_KEY"],
          lookup_mode: "REGISTERED_APPS",
          api_key_header: "X-API-Key",
          allowed_app_ids: [appId],
        },
        enabled: true,
      })
    );

    const pkgId = ((await (await postPackage(
      makeReq("http://localhost/api/v1/packages", "POST", {
        name: "Analytics Package",
        apiIds: [apiId],
      })
    )).json()) as { data: { id: string } }).data.id;

    const planId = ((await (await postPlan(
      makeReq("http://localhost/api/v1/plans", "POST", {
        packageId: pkgId,
        name: "Pro Analytics Plan",
        rateLimitRpm: 100,
        monthlyQuota: 200,
      })
    )).json()) as { data: { id: string } }).data.id;

    await postSubscription(
      makeReq("http://localhost/api/v1/subscriptions", "POST", {
        applicationId: appId,
        planId,
      })
    );

    expect(
      (await publishSnapshot(
        makeReq("http://localhost/api/v1/snapshots/publish", "POST", {
          env: "DEV",
          publishedBy: "analytics-test",
        })
      )).status
    ).toBe(201);

    // Wait for hot-reload, then trigger live 200 OK & 401 unauthorized requests
    let live200 = false;
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`http://127.0.0.1:${gwPort}/analytics-orders`, {
        headers: { "X-API-Key": apiKey },
      });
      if (r.status === 200) {
        live200 = true;
        break;
      }
      await new Promise((res) => setTimeout(res, 25));
    }
    expect(live200).toBe(true);

    // Second 200 + an unauthorized 401
    expect(
      (await fetch(`http://127.0.0.1:${gwPort}/analytics-orders`, {
        headers: { "X-API-Key": apiKey },
      })).status
    ).toBe(200);
    expect((await fetch(`http://127.0.0.1:${gwPort}/analytics-orders`)).status).toBe(401);

    // Ingest additional latency distribution & 502 error sample to verify p50/p95/p99 + 5xx rate math
    const ingestRes = await ingestAnalytics(
      makeReq("http://localhost/api/v1/analytics/ingest", "POST", {
        prefix: "gw",
        events: [
          { api_id: apiId, consumer_id: appId, status: 200, latency_ms: 10 },
          { api_id: apiId, consumer_id: appId, status: 200, latency_ms: 20 },
          { api_id: apiId, consumer_id: appId, status: 502, latency_ms: 150 },
        ],
      })
    );
    expect(ingestRes.status).toBe(201);

    // Give Data Plane logging() task a tiny margin to flush LPUSH to Redis
    await new Promise((r) => setTimeout(r, 150));

    // RBAC check: actor lacking VIEW_ANALYTICS gets 403
    await postTeam(
      makeReq("http://localhost/api/v1/teams", "POST", {
        name: "No Analytics Team",
        privileges: ["MANAGE_APIS"],
        members: ["no-analytics-user"],
      })
    );
    expect(
      (
        await getAnalyticsSummary(
          makeReq("http://localhost/api/v1/analytics/summary", "GET", undefined, "no-analytics-user")
        )
      ).status
    ).toBe(403);

    // Admin with VIEW_ANALYTICS reads full analytics summary
    const summaryRes = await getAnalyticsSummary(
      makeReq("http://localhost/api/v1/analytics/summary")
    );
    expect(summaryRes.status).toBe(200);
    const { data: summary } = (await summaryRes.json()) as {
      data: {
        totalRequests: number;
        count4xx: number;
        count5xx: number;
        errorRate4xxPct: number;
        errorRate5xxPct: number;
        latencyPercentiles: { p50Ms: number; p95Ms: number; p99Ms: number; avgMs: number };
        topApis: Array<{ apiId: string; apiName: string; requestCount: number }>;
        consumerQuotas: Array<{
          applicationId: string;
          usedMonthlyQuota: number;
          planMonthlyQuota: number | null;
        }>;
      };
    };

    expect(summary.totalRequests).toBeGreaterThanOrEqual(6);
    expect(summary.count4xx).toBeGreaterThanOrEqual(1);
    expect(summary.count5xx).toBeGreaterThanOrEqual(1);
    expect(summary.errorRate4xxPct).toBeGreaterThan(0);
    expect(summary.errorRate5xxPct).toBeGreaterThan(0);
    expect(summary.latencyPercentiles.p99Ms).toBeGreaterThanOrEqual(
      summary.latencyPercentiles.p95Ms
    );
    expect(summary.latencyPercentiles.p95Ms).toBeGreaterThanOrEqual(
      summary.latencyPercentiles.p50Ms
    );
    expect(summary.topApis[0]?.apiName).toBe("Analytics Orders API");

    const quotaRow = summary.consumerQuotas.find((q) => q.applicationId === appId);
    expect(quotaRow).toBeDefined();
    expect(quotaRow?.planMonthlyQuota).toBe(200);
    expect(quotaRow?.usedMonthlyQuota).toBeGreaterThanOrEqual(2);
  }, 30000);
});
