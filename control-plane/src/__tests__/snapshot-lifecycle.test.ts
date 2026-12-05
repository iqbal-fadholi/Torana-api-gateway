import { desc, eq } from "drizzle-orm";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getSnapshotDiff } from "@/app/api/v1/snapshots/diff/route";
import { POST as rollbackSnapshot } from "@/app/api/v1/snapshots/[version]/rollback/route";
import { POST as promoteEnvironment } from "@/app/api/v1/snapshots/promote/route";
import { publishSnapshotFromDatabase } from "@/compiler";
import {
  aliases,
  apis,
  auditLogs,
  ensureDatabaseSchema,
  getDb,
  policies,
  routes,
} from "@/db";
import { encryptAliasValue } from "@/lib/crypto";
import { CONFIG_UPDATED_CHANNEL } from "@/lib/redis";

describe("M9-02 Snapshot Diff, 1-Click Rollback & Cross-Environment Promotion", () => {
  const apiId = "api_m9_02_test";
  const routeId = "rt_m9_02_test";
  const polRoutingId = "pol_m9_02_routing";
  const polReqId = "pol_m9_02_req";
  const devAliasId = "al_m9_02_dev";
  const stagingAliasId = "al_m9_02_staging";
  let v1 = 0;
  let v2 = 0;

  beforeAll(async () => {
    await ensureDatabaseSchema();
    const db = getDb();

    await db.delete(policies).where(eq(policies.id, polReqId));
    await db.delete(policies).where(eq(policies.id, polRoutingId));
    await db.delete(routes).where(eq(routes.id, routeId));
    await db.delete(apis).where(eq(apis.id, apiId));
    await db.delete(aliases).where(eq(aliases.name, "M9_02_BACKEND"));

    await db.insert(aliases).values({
      id: devAliasId,
      env: "DEV",
      name: "M9_02_BACKEND",
      valueEncrypted: encryptAliasValue("http://127.0.0.1:9000"),
      isSecret: false,
    });

    await db.insert(apis).values({
      id: apiId,
      name: "M9-02 Snapshot Lifecycle API",
      slug: "m9-02-lifecycle",
      version: "v1",
      basePath: "/v1/m9-02",
      status: "ACTIVE",
      tags: [],
    });

    await db.insert(routes).values({
      id: routeId,
      apiId,
      method: "GET",
      pathPattern: "/v1/m9-02/items",
      mockEnabled: false,
    });

    await db.insert(policies).values({
      id: polRoutingId,
      scopeType: "METHOD",
      scopeId: routeId,
      stage: 5,
      policyType: "ROUTING",
      configJson: {
        strategy: "STRAIGHT_THROUGH",
        connect_timeout_ms: 2000,
        read_timeout_ms: 5000,
        upstreams: [{ url: "${alias.M9_02_BACKEND}", weight: 1 }],
      },
      enabled: true,
      priority: 0,
    });

    const pub1 = await publishSnapshotFromDatabase({
      env: "DEV",
      publishedBy: "test-m9-02",
      skipRedisPublish: true,
    });
    v1 = pub1.snapshot.version;

    await db.insert(policies).values({
      id: polReqId,
      scopeType: "METHOD",
      scopeId: routeId,
      stage: 4,
      policyType: "REQUEST_PROCESSING",
      configJson: {
        set_headers: { "X-Env-Tag": "v2-feature" },
      },
      enabled: true,
      priority: 0,
    });

    const pub2 = await publishSnapshotFromDatabase({
      env: "DEV",
      publishedBy: "test-m9-02",
      skipRedisPublish: true,
    });
    v2 = pub2.snapshot.version;
  });

  afterAll(async () => {
    const db = getDb();
    await db.delete(policies).where(eq(policies.id, polReqId));
    await db.delete(policies).where(eq(policies.id, polRoutingId));
    await db.delete(routes).where(eq(routes.id, routeId));
    await db.delete(apis).where(eq(apis.id, apiId));
    await db.delete(aliases).where(eq(aliases.name, "M9_02_BACKEND"));
  });

  it("compares two published snapshot versions and draft vs active via GET /api/v1/snapshots/diff", async () => {
    const diffVersionsRes = await getSnapshotDiff(
      new Request(`http://localhost/api/v1/snapshots/diff?from=${v1}&to=${v2}`)
    );
    expect(diffVersionsRes.status).toBe(200);
    const diffVersionsJson = (await diffVersionsRes.json()) as {
      from: { version: number };
      to: { version: number };
      summary: { added: number; removed: number; hasChanges: boolean };
      lines: Array<{ kind: string; text: string }>;
    };
    expect(diffVersionsJson.from.version).toBe(v1);
    expect(diffVersionsJson.to.version).toBe(v2);
    expect(diffVersionsJson.summary.hasChanges).toBe(true);
    expect(
      diffVersionsJson.lines.some(
        (l) => l.kind === "add" && l.text.includes("X-Env-Tag")
      )
    ).toBe(true);

    // Modify draft policy without publishing yet, then compare active v2 vs draft
    const db = getDb();
    await db
      .update(policies)
      .set({ configJson: { set_headers: { "X-Env-Tag": "draft-v3" } } })
      .where(eq(policies.id, polReqId));

    const diffDraftRes = await getSnapshotDiff(
      new Request(`http://localhost/api/v1/snapshots/diff?from=${v2}&to=draft&env=DEV`)
    );
    expect(diffDraftRes.status).toBe(200);
    const diffDraftJson = (await diffDraftRes.json()) as {
      summary: { hasChanges: boolean };
      lines: Array<{ kind: string; text: string }>;
    };
    expect(diffDraftJson.summary.hasChanges).toBe(true);
    expect(
      diffDraftJson.lines.some(
        (l) => l.kind === "add" && l.text.includes("draft-v3")
      )
    ).toBe(true);
  });

  it("rolls back to an older snapshot, publishes to Redis Pub/Sub, and records audit_logs", async () => {
    const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
    const sub = new Redis(redisUrl);
    const receivedVersions: number[] = [];

    await new Promise<void>((resolve, reject) => {
      sub.subscribe(CONFIG_UPDATED_CHANNEL, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    const msgPromise = new Promise<void>((resolve) => {
      sub.on("message", (_channel, payload) => {
        const parsed = JSON.parse(payload) as { version?: number };
        if (typeof parsed.version === "number") {
          receivedVersions.push(parsed.version);
          resolve();
        }
      });
    });

    const invalidRbRes = await rollbackSnapshot(
      new Request(`http://localhost/api/v1/snapshots/${v1}/rollback`, {
        method: "POST",
        headers: { "x-actor-id": "admin" },
        body: JSON.stringify({ publishedBy: "" }),
      }),
      { params: Promise.resolve({ version: String(v1) }) }
    );
    expect(invalidRbRes.status).toBe(400);

    const rbRes = await rollbackSnapshot(
      new Request(`http://localhost/api/v1/snapshots/${v1}/rollback`, {
        method: "POST",
        headers: { "x-actor-id": "admin" },
        body: JSON.stringify({ publishedBy: "release-operator" }),
      }),
      { params: Promise.resolve({ version: String(v1) }) }
    );
    expect(rbRes.status).toBe(201);
    const rbJson = (await rbRes.json()) as {
      rolledBackFromVersion: number;
      snapshot: {
        version: number;
        routes: Array<{
          route_id: string;
          effective_policy: { request_processing?: unknown };
        }>;
      };
    };

    expect(rbJson.rolledBackFromVersion).toBe(v1);
    expect(rbJson.snapshot.version).toBeGreaterThan(v2);
    const rolledBackRoute = rbJson.snapshot.routes.find((r) => r.route_id === routeId);
    expect(rolledBackRoute?.effective_policy.request_processing).toBeUndefined();

    await Promise.race([
      msgPromise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Timed out waiting for rollback Redis message")), 3000)
      ),
    ]);
    sub.disconnect();
    expect(receivedVersions).toContain(rbJson.snapshot.version);

    const db = getDb();
    const recentAudits = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(10);
    expect(
      recentAudits.some(
        (a) =>
          a.action === "ROLLBACK_CONFIG_SNAPSHOT" &&
          a.resourceId === String(rbJson.snapshot.version)
      )
    ).toBe(true);
  });

  it("enforces target env ${alias.*} pre-flight checks during environment promotion", async () => {
    // 1) Pre-flight DEV -> STAGING while M9_02_BACKEND is missing in STAGING
    const preflightFailRes = await promoteEnvironment(
      new Request("http://localhost/api/v1/snapshots/promote", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({
          sourceEnv: "DEV",
          targetEnv: "STAGING",
          action: "preflight",
        }),
      })
    );
    expect(preflightFailRes.status).toBe(200);
    const preflightFailJson = (await preflightFailRes.json()) as {
      preflight: {
        ready: boolean;
        missingAliases: Array<{ name: string; existsInSource: boolean }>;
      };
    };
    expect(preflightFailJson.preflight.ready).toBe(false);
    expect(preflightFailJson.preflight.missingAliases).toContainEqual({
      name: "M9_02_BACKEND",
      existsInSource: true,
    });

    // Attempting promote while missing aliases returns 422
    const blockedPromoteRes = await promoteEnvironment(
      new Request("http://localhost/api/v1/snapshots/promote", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({
          sourceEnv: "DEV",
          targetEnv: "STAGING",
          action: "promote",
        }),
      })
    );
    expect(blockedPromoteRes.status).toBe(422);

    // 2) Configure M9_02_BACKEND in STAGING -> promote succeeds & writes audit log
    const db = getDb();
    await db.insert(aliases).values({
      id: stagingAliasId,
      env: "STAGING",
      name: "M9_02_BACKEND",
      valueEncrypted: encryptAliasValue("http://127.0.0.1:9000"),
      isSecret: false,
    });

    const promoteOkRes = await promoteEnvironment(
      new Request("http://localhost/api/v1/snapshots/promote", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({
          sourceEnv: "DEV",
          targetEnv: "STAGING",
          action: "promote",
        }),
      })
    );
    expect(promoteOkRes.status).toBe(201);
    const promoteOkJson = (await promoteOkRes.json()) as {
      preflight: { ready: boolean };
      snapshot: { version: number };
    };
    expect(promoteOkJson.preflight.ready).toBe(true);
    expect(promoteOkJson.snapshot.version).toBeGreaterThan(v2);

    const recentAudits = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(10);
    expect(
      recentAudits.some(
        (a) =>
          a.action === "PROMOTE_ENVIRONMENT" &&
          a.resourceId === String(promoteOkJson.snapshot.version)
      )
    ).toBe(true);
  });
});
