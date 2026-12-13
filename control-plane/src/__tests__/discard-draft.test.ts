import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as discardDraft } from "@/app/api/v1/snapshots/discard/route";
import { compileFromDatabase, publishSnapshotFromDatabase } from "@/compiler";
import {
  aliases,
  apis,
  applications,
  auditLogs,
  configSnapshots,
  ensureDatabaseSchema,
  getDb,
  policies,
  routes,
  teamMembers,
  teams,
} from "@/db";
import { encryptAliasValue } from "@/lib/crypto";
import { buildPublishReviewSummary } from "@/lib/publish-review";

describe("POST /api/v1/snapshots/discard — Discard Unpublished Draft Changes", () => {
  const apiId = "api_discard_test";
  const tempApiId = "api_discard_temp_draft";
  const routeId = "rt_discard_test";
  const tempRouteId = "rt_discard_temp_draft";
  const tempAppId = "app_discard_temp_draft";
  const polRoutingId = "pol_discard_routing";
  const polReqId = "pol_discard_req_draft";
  const polThreatDraftId = "pol_discard_threat_draft";
  const aliasId = "al_discard_backend";
  const tempAliasId = "al_discard_temp_secret";
  const nonSecTeamId = "team_discard_nonsec";
  const nonSecActor = "discard_policy_editor";

  let baselineVersion = 0;

  beforeAll(async () => {
    await ensureDatabaseSchema();
    const db = getDb();

    // Clean any leftover test rows from a previous aborted run
    await db.delete(policies).where(eq(policies.id, polThreatDraftId));
    await db.delete(policies).where(eq(policies.id, polReqId));
    await db.delete(policies).where(eq(policies.id, polRoutingId));
    await db.delete(applications).where(eq(applications.id, tempAppId));
    await db.delete(routes).where(eq(routes.id, tempRouteId));
    await db.delete(routes).where(eq(routes.id, routeId));
    await db.delete(apis).where(eq(apis.id, tempApiId));
    await db.delete(apis).where(eq(apis.id, apiId));
    await db.delete(aliases).where(eq(aliases.id, tempAliasId));
    await db.delete(aliases).where(eq(aliases.id, aliasId));
    await db.delete(teamMembers).where(eq(teamMembers.actorId, nonSecActor));
    await db.delete(teams).where(eq(teams.id, nonSecTeamId));

    // Seed non-security team & actor for RBAC check
    await db.insert(teams).values({
      id: nonSecTeamId,
      name: "Discard Test Policy Editors",
      privileges: ["MANAGE_POLICIES", "MANAGE_APIS"],
    });
    await db.insert(teamMembers).values({
      id: "tm_discard_nonsec",
      teamId: nonSecTeamId,
      actorId: nonSecActor,
    });

    await db.insert(aliases).values({
      id: aliasId,
      env: "DEV",
      name: "DISCARD_TEST_BACKEND",
      valueEncrypted: encryptAliasValue("http://127.0.0.1:9000"),
      isSecret: false,
    });

    await db.insert(apis).values({
      id: apiId,
      name: "Discard Test API",
      slug: "discard-test-api",
      version: "v1",
      basePath: "/v1/discard-test",
      status: "ACTIVE",
      tags: ["test"],
    });

    await db.insert(routes).values({
      id: routeId,
      apiId,
      method: "GET",
      pathPattern: "/v1/discard-test/items",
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
        upstreams: [{ url: "${alias.DISCARD_TEST_BACKEND}", weight: 1 }],
      },
      enabled: true,
      priority: 0,
    });

    const pub = await publishSnapshotFromDatabase({
      env: "DEV",
      publishedBy: "test-discard",
      skipRedisPublish: true,
    });
    baselineVersion = pub.snapshot.version;
  });

  afterAll(async () => {
    const db = getDb();
    // Restore exact pre-test state first if baseline still exists, then delete test artifacts
    if (baselineVersion > 0) {
      await db.delete(configSnapshots).where(eq(configSnapshots.version, baselineVersion));
    }
    await db.delete(policies).where(eq(policies.id, polThreatDraftId));
    await db.delete(policies).where(eq(policies.id, polReqId));
    await db.delete(policies).where(eq(policies.id, polRoutingId));
    await db.delete(applications).where(eq(applications.id, tempAppId));
    await db.delete(routes).where(eq(routes.id, tempRouteId));
    await db.delete(routes).where(eq(routes.id, routeId));
    await db.delete(apis).where(eq(apis.id, tempApiId));
    await db.delete(apis).where(eq(apis.id, apiId));
    await db.delete(aliases).where(eq(aliases.id, tempAliasId));
    await db.delete(aliases).where(eq(aliases.id, aliasId));
    await db.delete(teamMembers).where(eq(teamMembers.actorId, nonSecActor));
    await db.delete(teams).where(eq(teams.id, nonSecTeamId));
  });

  it("validates request body with Zod and enforces RBAC for security-sensitive alias/threat changes", async () => {
    const badJsonRes = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "x-actor-id": "admin" },
        body: "{bad-json",
      })
    );
    expect(badJsonRes.status).toBe(400);

    const badEnvRes = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({ env: "INVALID_ENV" }),
      })
    );
    expect(badEnvRes.status).toBe(400);

    // Add a draft alias change — non-security actor must receive 403
    const db = getDb();
    await db.insert(aliases).values({
      id: tempAliasId,
      env: "DEV",
      name: "DISCARD_TEMP_SECRET",
      valueEncrypted: encryptAliasValue("top-secret"),
      isSecret: true,
    });

    const forbiddenRes = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": nonSecActor },
        body: JSON.stringify({ env: "DEV" }),
      })
    );
    expect(forbiddenRes.status).toBe(403);

    // Clean up temp alias
    await db.delete(aliases).where(eq(aliases.id, tempAliasId));
  });

  it("reverts unpublished API, route, and policy changes exactly to the latest published snapshot", async () => {
    const db = getDb();

    // Create unpublished draft changes: new API, new route, new Stage 4 policy
    await db.insert(apis).values({
      id: tempApiId,
      name: "Temporary Draft API",
      slug: "temp-draft-api",
      version: "v1",
      basePath: "/v1/temp-draft",
      status: "ACTIVE",
      tags: [],
    });
    await db.insert(routes).values({
      id: tempRouteId,
      apiId: tempApiId,
      method: "POST",
      pathPattern: "/v1/temp-draft/ping",
      mockEnabled: true,
      mockResponseJson: { status_code: 200, body: { ok: true } },
    });
    await db.insert(policies).values({
      id: polReqId,
      scopeType: "METHOD",
      scopeId: routeId,
      stage: 4,
      policyType: "REQUEST_PROCESSING",
      configJson: { set_headers: { "X-Draft-Only": "yes" } },
      enabled: true,
      priority: 0,
    });

    const [latestSnap] = await db
      .select()
      .from(configSnapshots)
      .where(eq(configSnapshots.version, baselineVersion))
      .limit(1);
    expect(latestSnap).toBeDefined();
    expect(latestSnap.sourceStateJson).not.toBeNull();

    const draftBefore = await compileFromDatabase({ env: "DEV" });
    const reviewBefore = buildPublishReviewSummary({
      publishedSnapshot: latestSnap.payloadJson,
      draftSnapshot: draftBefore,
    });
    expect(reviewBefore.counts.totalChanged).toBeGreaterThan(0);

    // Discard changes
    const res = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({ env: "DEV" }),
      })
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      restoredVersion: number;
      mode: string;
    };
    expect(json.restoredVersion).toBe(baselineVersion);
    expect(json.mode).toBe("exact");

    // Draft changes should be gone and review summary should show 0 changes
    const tempApis = await db.select().from(apis).where(eq(apis.id, tempApiId));
    const tempPolicies = await db.select().from(policies).where(eq(policies.id, polReqId));
    expect(tempApis).toHaveLength(0);
    expect(tempPolicies).toHaveLength(0);

    const draftAfter = await compileFromDatabase({ env: "DEV" });
    const reviewAfter = buildPublishReviewSummary({
      publishedSnapshot: latestSnap.payloadJson,
      draftSnapshot: draftAfter,
    });
    expect(reviewAfter.counts.totalChanged).toBe(0);

    // Audit log recorded
    const recentAudits = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(10);
    expect(
      recentAudits.some(
        (a) =>
          a.action === "DISCARD_DRAFT_CHANGES" &&
          a.resourceId === String(baselineVersion)
      )
    ).toBe(true);
  });

  it("falls back to payload reconstruction when a legacy snapshot has null source_state_json", async () => {
    const db = getDb();

    // Save the real sourceStateJson so we can restore it cleanly after testing the legacy path
    const [snapRow] = await db
      .select()
      .from(configSnapshots)
      .where(eq(configSnapshots.version, baselineVersion))
      .limit(1);
    const savedSourceState = snapRow.sourceStateJson;

    try {
      await db
        .update(configSnapshots)
        .set({ sourceStateJson: null })
        .where(eq(configSnapshots.version, baselineVersion));

      // Introduce an unpublished policy change
      await db.insert(policies).values({
        id: polReqId,
        scopeType: "METHOD",
        scopeId: routeId,
        stage: 4,
        policyType: "REQUEST_PROCESSING",
        configJson: { set_headers: { "X-Legacy-Draft": "true" } },
        enabled: true,
        priority: 0,
      });

      const res = await discardDraft(
        new Request("http://localhost/api/v1/snapshots/discard", {
          method: "POST",
          headers: { "content-type": "application/json", "x-actor-id": "admin" },
          body: JSON.stringify({ env: "DEV" }),
        })
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as { restoredVersion: number; mode: string };
      expect(json.restoredVersion).toBe(baselineVersion);
      expect(json.mode).toBe("reconstructed");

      const draftAfter = await compileFromDatabase({ env: "DEV" });
      const reviewAfter = buildPublishReviewSummary({
        publishedSnapshot: snapRow.payloadJson,
        draftSnapshot: draftAfter,
      });
      expect(reviewAfter.counts.totalChanged).toBe(0);
    } finally {
      // Restore original sourceStateJson and run exact discard to leave pre-existing DB untouched
      await db
        .update(configSnapshots)
        .set({ sourceStateJson: savedSourceState })
        .where(eq(configSnapshots.version, baselineVersion));
      await discardDraft(
        new Request("http://localhost/api/v1/snapshots/discard", {
          method: "POST",
          headers: { "content-type": "application/json", "x-actor-id": "admin" },
          body: JSON.stringify({ env: "DEV" }),
        })
      );
    }
  });

  it("supports per-item discard (ADDED/MODIFIED/REMOVED route, application, and global security) without touching other draft items", async () => {
    const db = getDb();

    // Introduce 3 independent unpublished draft changes:
    // 1) A new draft route (ADDED)
    // 2) A Stage 4 policy modification on existing routeId (MODIFIED)
    // 3) A new draft consumer application (ADDED)
    await db.insert(routes).values({
      id: tempRouteId,
      apiId,
      method: "POST",
      pathPattern: "/v1/discard-test/temp-only",
      mockEnabled: true,
      mockResponseJson: { status_code: 200, body: { temp: true } },
    });
    await db.insert(policies).values({
      id: polReqId,
      scopeType: "METHOD",
      scopeId: routeId,
      stage: 4,
      policyType: "REQUEST_PROCESSING",
      configJson: { set_headers: { "X-Keep-Me": "1" } },
      enabled: true,
      priority: 0,
    });
    await db.insert(applications).values({
      id: tempAppId,
      name: "Temp Draft Consumer App",
      apiKeyHash: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      apiKeyEntries: [
        {
          id: "k_temp",
          hash: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
          createdAt: new Date().toISOString(),
          expiresAt: null,
        },
      ],
      allowedIps: [],
      status: "ACTIVE",
    });

    // 1. Discard ONLY the newly added route -> tempRouteId removed, polReqId & tempAppId remain!
    const discardAddedRouteRes = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({
          env: "DEV",
          target: { kind: "ROUTE", routeId: tempRouteId },
        }),
      })
    );
    expect(discardAddedRouteRes.status).toBe(200);
    const discardAddedJson = (await discardAddedRouteRes.json()) as {
      action: string;
      mode: string;
    };
    expect(discardAddedJson.action).toBe("removed");
    expect(await db.select().from(routes).where(eq(routes.id, tempRouteId))).toHaveLength(0);
    expect(await db.select().from(policies).where(eq(policies.id, polReqId))).toHaveLength(1);
    expect(await db.select().from(applications).where(eq(applications.id, tempAppId))).toHaveLength(
      1
    );

    // 2. Revert ONLY the modified routeId -> polReqId removed, tempAppId STILL remains!
    const revertModifiedRouteRes = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({
          env: "DEV",
          target: { kind: "ROUTE", routeId },
        }),
      })
    );
    expect(revertModifiedRouteRes.status).toBe(200);
    const revertModJson = (await revertModifiedRouteRes.json()) as { action: string };
    expect(revertModJson.action).toBe("reverted");
    expect(await db.select().from(policies).where(eq(policies.id, polReqId))).toHaveLength(0);
    expect(await db.select().from(applications).where(eq(applications.id, tempAppId))).toHaveLength(
      1
    );

    // 3. Delete existing published routeId in draft, then RESTORE it via per-item discard
    await db.delete(routes).where(eq(routes.id, routeId));
    expect(await db.select().from(routes).where(eq(routes.id, routeId))).toHaveLength(0);

    const restoreRemovedRouteRes = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({
          env: "DEV",
          target: { kind: "ROUTE", routeId },
        }),
      })
    );
    expect(restoreRemovedRouteRes.status).toBe(200);
    const restoreJson = (await restoreRemovedRouteRes.json()) as { action: string };
    expect(restoreJson.action).toBe("restored");
    expect(await db.select().from(routes).where(eq(routes.id, routeId))).toHaveLength(1);

    // 4. Discard ONLY the draft application
    const discardAppRes = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({
          env: "DEV",
          target: { kind: "APPLICATION", appId: tempAppId },
        }),
      })
    );
    expect(discardAppRes.status).toBe(200);
    expect(await db.select().from(applications).where(eq(applications.id, tempAppId))).toHaveLength(
      0
    );

    // 5. Modify Global Security and verify RBAC 403 for non-security actor + 200 revert for admin
    await db.insert(policies).values({
      id: polThreatDraftId,
      scopeType: "GLOBAL",
      scopeId: null,
      stage: 1,
      policyType: "THREAT_PROTECTION",
      configJson: { global_rps_limit: 99, max_body_bytes: 512000 },
      enabled: true,
      priority: 100,
    });

    const secForbiddenRes = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": nonSecActor },
        body: JSON.stringify({
          env: "DEV",
          target: { kind: "GLOBAL_SECURITY" },
        }),
      })
    );
    expect(secForbiddenRes.status).toBe(403);

    const secRevertRes = await discardDraft(
      new Request("http://localhost/api/v1/snapshots/discard", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({
          env: "DEV",
          target: { kind: "GLOBAL_SECURITY" },
        }),
      })
    );
    expect(secRevertRes.status).toBe(200);
    expect(
      await db.select().from(policies).where(eq(policies.id, polThreatDraftId))
    ).toHaveLength(0);

    // Verify DISCARD_DRAFT_ITEM audit log recorded
    const recentAudits = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(10);
    expect(recentAudits.some((a) => a.action === "DISCARD_DRAFT_ITEM")).toBe(true);
  });
});
