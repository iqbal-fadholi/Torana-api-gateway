import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChildProcess, execSync, spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { NextRequest } from "next/server";
import { ensureDatabaseSchema, getDb } from "@/db";
import {
  aliases,
  apis,
  applications,
  auditLogs,
  configSnapshots,
  policies,
  routes,
} from "@/db/schema";
import { POST as importOpenApi } from "@/app/api/v1/openapi/import/route";
import { POST as createPolicy } from "@/app/api/v1/policies/route";
import { POST as createApplication } from "@/app/api/v1/applications/route";
import { POST as previewCompiler } from "@/app/api/v1/compiler/preview/route";
import { POST as publishSnapshot } from "@/app/api/v1/snapshots/publish/route";
import { GET as getInternalSnapshot } from "@/app/internal/config/snapshot/route";

process.env.DATABASE_URL ??=
  "postgresql://gateway:gateway_dev_password@127.0.0.1:5432/gateway_cp";
process.env.REDIS_URL ??= "redis://127.0.0.1:6379";

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to allocate TCP port")));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForPort(port: number, timeoutMs = 10000): Promise<void> {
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
  throw new Error(`Timed out waiting for 127.0.0.1:${port}`);
}

function makeNextRequest(url: string, body?: unknown): NextRequest {
  return new NextRequest(url, {
    method: body !== undefined ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function resetDb() {
  const db = getDb();
  await db.delete(policies);
  await db.delete(routes);
  await db.delete(apis);
  await db.delete(aliases);
  await db.delete(applications);
  await db.delete(configSnapshots);
  await db.delete(auditLogs);
}

function ensureDataPlaneBinary(): string {
  const dataPlaneDir = path.resolve(process.cwd(), "../data-plane");
  const binPath = path.join(dataPlaneDir, "target/debug/gateway-data-plane");
  execSync("cargo build --bin gateway-data-plane", {
    cwd: dataPlaneDir,
    stdio: "pipe",
    env: process.env,
  });
  return binPath;
}

describe("M5-03 OpenAPI 3.0 Import & Control-Plane -> Data-Plane <1s E2E Sync", () => {
  let internalServer: http.Server;
  let internalUrl = "";
  let gwProcess: ChildProcess | null = null;
  let gwPort = 0;
  let gwLogs = "";

  beforeAll(async () => {
    await ensureDatabaseSchema();
    await resetDb();

    // Host Control Plane internal snapshot pull endpoint
    internalServer = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        if (reqUrl.pathname === "/internal/config/snapshot") {
          const nextReq = makeNextRequest(`${internalUrl}${reqUrl.pathname}${reqUrl.search}`);
          const nextRes = await getInternalSnapshot(nextReq);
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

    await new Promise<void>((resolve) => {
      internalServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = internalServer.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Internal snapshot server failed to bind");
    }
    internalUrl = `http://127.0.0.1:${addr.port}`;

    gwPort = await getFreePort();
    const binPath = ensureDataPlaneBinary();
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
    gwProcess.stdout?.on("data", (chunk: Buffer) => {
      gwLogs += chunk.toString("utf8");
    });
    gwProcess.stderr?.on("data", (chunk: Buffer) => {
      gwLogs += chunk.toString("utf8");
    });

    try {
      await waitForPort(gwPort, 15000);
    } catch (err) {
      throw new Error(`${String(err)}\nData Plane logs:\n${gwLogs}`);
    }
    // Allow Redis Pub/Sub background subscription task a brief moment to subscribe
    await new Promise((r) => setTimeout(r, 400));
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

  it("imports OpenAPI 3.0, previews policy JSON, publishes via Redis Pub/Sub and updates Rust Data Plane in <1s", async () => {
    // 1. Import OpenAPI 3.0 spec with open /e2e-orders route pointing to mock-upstream (9000)
    const importRes = await importOpenApi(
      makeNextRequest("http://localhost/api/v1/openapi/import", {
        upstreamUrl: "http://127.0.0.1:9000",
        status: "ACTIVE",
        spec: {
          openapi: "3.0.3",
          info: { title: "E2E Orders", version: "1.0.0" },
          servers: [{ url: "http://127.0.0.1:9000/e2e-orders" }],
          paths: {
            "/": {
              get: { summary: "List E2E orders" },
            },
          },
        },
      })
    );
    expect(importRes.status).toBe(201);
    const importedJson = (await importRes.json()) as {
      data: { api: { id: string }; routes: Array<{ id: string; pathPattern: string }> };
    };
    const apiId = importedJson.data.api.id;
    expect(importedJson.data.routes.some((r) => r.pathPattern === "/e2e-orders")).toBe(true);

    // 2. Preview Effective Policy JSON before publishing
    const previewRes = await previewCompiler(
      makeNextRequest("http://localhost/api/v1/compiler/preview", { env: "DEV" })
    );
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      valid: boolean;
      snapshot: { routes: Array<{ path_pattern: string }> };
    };
    expect(previewBody.valid).toBe(true);
    expect(previewBody.snapshot.routes.some((r) => r.path_pattern === "/e2e-orders")).toBe(true);

    // 3. Initial publish (no API Key policy yet) -> Data Plane serves 200 OK
    const firstPublish = await publishSnapshot(
      makeNextRequest("http://localhost/api/v1/snapshots/publish", {
        env: "DEV",
        publishedBy: "e2e-admin",
      })
    );
    expect(firstPublish.status).toBe(201);

    let openOk = false;
    let lastStatus = 0;
    let lastBody = "";
    for (let i = 0; i < 60; i++) {
      const resp = await fetch(`http://127.0.0.1:${gwPort}/e2e-orders`);
      lastStatus = resp.status;
      if (resp.status === 200) {
        openOk = true;
        break;
      }
      lastBody = await resp.text();
      await new Promise((r) => setTimeout(r, 25));
    }
    if (!openOk) {
      throw new Error(`Expected 200 OK from gateway, got ${lastStatus}: ${lastBody}\nData Plane logs:\n${gwLogs}`);
    }

    // 4. Add Consumer Application + Stage 3 IDENTIFY_AND_AUTHORIZE policy, then publish & measure <1s hot-reload
    const apiKeySecret = "e2e-orders-key-2026";
    const appRes = await createApplication(
      makeNextRequest("http://localhost/api/v1/applications", {
        name: "E2E Orders Client",
        apiKey: apiKeySecret,
        status: "ACTIVE",
      })
    );
    expect(appRes.status).toBe(201);
    const appBody = (await appRes.json()) as { data: { id: string } };

    const polRes = await createPolicy(
      makeNextRequest("http://localhost/api/v1/policies", {
        scopeType: "API",
        scopeId: apiId,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: {
          methods: ["API_KEY"],
          lookup_mode: "REGISTERED_APPS",
          api_key_header: "X-API-Key",
          allowed_app_ids: [appBody.data.id],
        },
        enabled: true,
        priority: 0,
      })
    );
    expect(polRes.status).toBe(201);

    const t0 = performance.now();
    const secondPublish = await publishSnapshot(
      makeNextRequest("http://localhost/api/v1/snapshots/publish", {
        env: "DEV",
        publishedBy: "e2e-admin",
      })
    );
    expect(secondPublish.status).toBe(201);

    let lockedStatus = 0;
    let lockedContentType = "";
    let elapsedMs = Number.POSITIVE_INFINITY;
    while (performance.now() - t0 < 2000) {
      const resp = await fetch(`http://127.0.0.1:${gwPort}/e2e-orders`);
      if (resp.status === 401) {
        elapsedMs = performance.now() - t0;
        lockedStatus = resp.status;
        lockedContentType = resp.headers.get("content-type") ?? "";
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(lockedStatus).toBe(401);
    expect(lockedContentType).toContain("application/problem+json");
    expect(elapsedMs).toBeLessThan(1000);

    // 5. Authorized request with valid X-API-Key succeeds (200 OK)
    const authedResp = await fetch(`http://127.0.0.1:${gwPort}/e2e-orders`, {
      headers: { "X-API-Key": apiKeySecret },
    });
    expect(authedResp.status).toBe(200);
  }, 30000);
});
