import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChildProcess, execSync, spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import Redis from "ioredis";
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
} from "@/db";
import { POST as postApi } from "@/app/api/v1/apis/route";
import { POST as postRoute } from "@/app/api/v1/routes/route";
import { POST as postPolicy } from "@/app/api/v1/policies/route";
import { POST as postApp } from "@/app/api/v1/applications/route";
import {
  GET as getPackages,
  POST as postPackage,
} from "@/app/api/v1/packages/route";
import {
  DELETE as deletePackage,
  PATCH as patchPackage,
} from "@/app/api/v1/packages/[id]/route";
import { GET as getPlans, POST as postPlan } from "@/app/api/v1/plans/route";
import { PATCH as patchPlan } from "@/app/api/v1/plans/[id]/route";
import {
  GET as getSubscriptions,
  POST as postSubscription,
} from "@/app/api/v1/subscriptions/route";
import {
  DELETE as deleteSubscription,
  PATCH as patchSubscription,
} from "@/app/api/v1/subscriptions/[id]/route";
import { POST as publishSnapshot } from "@/app/api/v1/snapshots/publish/route";
import { GET as getInternalSnapshot } from "@/app/internal/config/snapshot/route";

process.env.DATABASE_URL ??=
  "postgresql://gateway:gateway_dev_password@127.0.0.1:5432/gateway_cp";
process.env.REDIS_URL ??= "redis://127.0.0.1:6379";

function makeReq(url: string, method = "GET", body?: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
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

async function resetDb() {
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
}

describe("M6-01 Monetization Module (Packages, Plans, Subscriptions & Runtime Quota)", () => {
  let internalServer: http.Server;
  let internalUrl = "";
  let gwProcess: ChildProcess | null = null;
  let gwPort = 0;

  beforeAll(async () => {
    await ensureDatabaseSchema();
    await resetDb();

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
    if (!addr || typeof addr === "string") throw new Error("Bind error");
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
    await resetDb();
  });

  it("supports full CRUD lifecycle for Packages, Plans, and Subscriptions with Zod validation", async () => {
    const invalidPkg = await postPackage(
      makeReq("http://localhost/api/v1/packages", "POST", { name: "" })
    );
    expect(invalidPkg.status).toBe(400);

    const pkgRes = await postPackage(
      makeReq("http://localhost/api/v1/packages", "POST", {
        name: "Core Commerce Package",
        description: "Orders and catalog APIs",
        apiIds: ["api_demo"],
      })
    );
    expect(pkgRes.status).toBe(201);
    const pkgId = ((await pkgRes.json()) as { data: { id: string } }).data.id;

    expect(
      (await patchPackage(makeReq(`http://localhost/api/v1/packages/${pkgId}`, "PATCH", { description: "Updated desc" }), {
        params: Promise.resolve({ id: pkgId }),
      })).status
    ).toBe(200);
    expect(((await (await getPackages(makeReq("http://localhost/api/v1/packages"))).json()) as { data: unknown[] }).data.length).toBeGreaterThanOrEqual(1);

    const planRes = await postPlan(
      makeReq("http://localhost/api/v1/plans", "POST", {
        packageId: pkgId,
        name: "Starter Plan",
        rateLimitRpm: 60,
        monthlyQuota: 10000,
        priceMonthlyCents: 2900,
      })
    );
    expect(planRes.status).toBe(201);
    const planId = ((await planRes.json()) as { data: { id: string } }).data.id;

    expect(
      (await patchPlan(makeReq(`http://localhost/api/v1/plans/${planId}`, "PATCH", { rateLimitRpm: 120 }), {
        params: Promise.resolve({ id: planId }),
      })).status
    ).toBe(200);
    expect(
      ((await (await getPlans(makeReq(`http://localhost/api/v1/plans?packageId=${pkgId}`))).json()) as { data: unknown[] }).data.length
    ).toBe(1);

    const appRes = await postApp(
      makeReq("http://localhost/api/v1/applications", "POST", {
        name: "Monetized App",
        apiKey: "monetize-crud-key-01",
      })
    );
    const appId = ((await appRes.json()) as { data: { id: string } }).data.id;

    const subRes = await postSubscription(
      makeReq("http://localhost/api/v1/subscriptions", "POST", {
        applicationId: appId,
        planId,
        status: "ACTIVE",
      })
    );
    expect(subRes.status).toBe(201);
    const subId = ((await subRes.json()) as { data: { id: string } }).data.id;

    expect(
      (await patchSubscription(makeReq(`http://localhost/api/v1/subscriptions/${subId}`, "PATCH", { status: "SUSPENDED" }), {
        params: Promise.resolve({ id: subId }),
      })).status
    ).toBe(200);
    expect(
      ((await (await getSubscriptions(makeReq(`http://localhost/api/v1/subscriptions?applicationId=${appId}`))).json()) as { data: unknown[] }).data.length
    ).toBe(1);

    expect(
      (await deleteSubscription(makeReq(`http://localhost/api/v1/subscriptions/${subId}`, "DELETE"), {
        params: Promise.resolve({ id: subId }),
      })).status
    ).toBe(200);
    expect(
      (await deletePackage(makeReq(`http://localhost/api/v1/packages/${pkgId}`, "DELETE"), {
        params: Promise.resolve({ id: pkgId }),
      })).status
    ).toBe(200);
  });

  it("syncs subscription plan limits to ConfigSnapshot and enforces 429 on Rust Data Plane at runtime", async () => {
    const apiRes = await postApi(
      makeReq("http://localhost/api/v1/apis", "POST", {
        name: "Billing API",
        slug: "billing-api",
        basePath: "/billing",
        status: "ACTIVE",
      })
    );
    expect(apiRes.status).toBe(201);
    const apiId = ((await apiRes.json()) as { data: { id: string } }).data.id;

    expect(
      (await postRoute(
        makeReq("http://localhost/api/v1/routes", "POST", {
          apiId,
          method: "GET",
          pathPattern: "/billing/invoices",
          mockEnabled: true,
          mockResponseJson: { status_code: 200, body: { invoices: [] } },
        })
      )).status
    ).toBe(201);

    const apiKeySecret = "billing-plan-key-9999";
    const appRes = await postApp(
      makeReq("http://localhost/api/v1/applications", "POST", {
        name: "Billing Consumer",
        apiKey: apiKeySecret,
        status: "ACTIVE",
      })
    );
    const appId = ((await appRes.json()) as { data: { id: string } }).data.id;

    // Clear any stale Redis bucket/quota keys for deterministic count
    const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
    await redis.del(`gw:rl:plan:${appId}`, `gw:quota:${appId}:current`);
    redis.disconnect();

    expect(
      (await postPolicy(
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
      )).status
    ).toBe(201);

    const pkgId = ((await (await postPackage(
      makeReq("http://localhost/api/v1/packages", "POST", {
        name: "Billing Tiers",
        apiIds: [apiId],
      })
    )).json()) as { data: { id: string } }).data.id;

    const planId = ((await (await postPlan(
      makeReq("http://localhost/api/v1/plans", "POST", {
        packageId: pkgId,
        name: "Micro Plan",
        rateLimitRpm: 3,
        monthlyQuota: 100,
      })
    )).json()) as { data: { id: string } }).data.id;

    await postSubscription(
      makeReq("http://localhost/api/v1/subscriptions", "POST", {
        applicationId: appId,
        planId,
        status: "ACTIVE",
      })
    );

    const pubRes = await publishSnapshot(
      makeReq("http://localhost/api/v1/snapshots/publish", "POST", {
        env: "DEV",
        publishedBy: "monetization-test",
      })
    );
    expect(pubRes.status).toBe(201);
    const pubBody = (await pubRes.json()) as {
      snapshot: {
        applications: Record<
          string,
          { plan_rate_limit_rpm?: number; plan_monthly_quota?: number }
        >;
      };
    };
    expect(pubBody.snapshot.applications[appId]?.plan_rate_limit_rpm).toBe(3);
    expect(pubBody.snapshot.applications[appId]?.plan_monthly_quota).toBe(100);

    // Wait for Data Plane to pick up synced snapshot
    let firstRespStatus = 0;
    for (let i = 0; i < 40; i++) {
      const resp = await fetch(`http://127.0.0.1:${gwPort}/billing/invoices`, {
        headers: { "X-API-Key": apiKeySecret },
      });
      if (resp.status === 200) {
        firstRespStatus = 200;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(firstRespStatus).toBe(200);

    // Remaining 2 allowed requests succeed (total 3 within 1 minute window), 4th hits 429
    const r2 = await fetch(`http://127.0.0.1:${gwPort}/billing/invoices`, {
      headers: { "X-API-Key": apiKeySecret },
    });
    const r3 = await fetch(`http://127.0.0.1:${gwPort}/billing/invoices`, {
      headers: { "X-API-Key": apiKeySecret },
    });
    const r4 = await fetch(`http://127.0.0.1:${gwPort}/billing/invoices`, {
      headers: { "X-API-Key": apiKeySecret },
    });

    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);
    expect(r4.status).toBe(429);
    expect(r4.headers.get("content-type")).toContain("application/problem+json");
  }, 30000);
});
