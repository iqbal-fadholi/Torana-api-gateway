import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GET as listApis } from "@/app/api/v1/apis/route";
import {
  GET as getApplication,
  PATCH as patchApplication,
} from "@/app/api/v1/applications/[id]/route";
import { POST as createApplication } from "@/app/api/v1/applications/route";
import { POST as loginSession } from "@/app/api/v1/auth/login/route";
import { POST as logoutSession } from "@/app/api/v1/auth/logout/route";
import { GET as getSession } from "@/app/api/v1/auth/session/route";
import { compileFromDatabase } from "@/compiler";
import { applications, ensureDatabaseSchema, getDb, teamMembers, teams } from "@/db";
import { hashApiKey } from "@/lib/crypto";

describe("M10-02 Control Plane Session Auth & Multi-Key Rotation with Grace Period", () => {
  const originalDevSwitcher = process.env.DEV_ACTOR_SWITCHER;
  const originalSessionSecret = process.env.CONTROL_PLANE_SESSION_SECRET;
  const originalAdminPassword = process.env.CONTROL_PLANE_ADMIN_PASSWORD;

  const createdAppIds: string[] = [];
  const restrictedTeamId = "team_m10_02_viewer";
  const envAdminActorId = "m10_02_env_admin";

  beforeAll(async () => {
    await ensureDatabaseSchema();
    const db = getDb();
    await db.delete(teamMembers).where(eq(teamMembers.actorId, envAdminActorId));
    await db.delete(teamMembers).where(eq(teamMembers.teamId, restrictedTeamId));
    await db.delete(teams).where(eq(teams.id, restrictedTeamId));
    await db.insert(teams).values({
      id: restrictedTeamId,
      name: "M10-02 ReadOnly Viewers",
      privileges: ["VIEW_ANALYTICS"],
    });
    await db.insert(teamMembers).values({
      id: "tm_m10_02_admin",
      teamId: "team_platform_admin",
      actorId: envAdminActorId,
      role: "ADMIN",
    });
    await db.insert(teamMembers).values({
      id: "tm_m10_02_bob",
      teamId: restrictedTeamId,
      actorId: "viewer-bob",
      role: "VIEWER",
    });
  });

  afterEach(() => {
    if (originalDevSwitcher === undefined) delete process.env.DEV_ACTOR_SWITCHER;
    else process.env.DEV_ACTOR_SWITCHER = originalDevSwitcher;

    if (originalSessionSecret === undefined) delete process.env.CONTROL_PLANE_SESSION_SECRET;
    else process.env.CONTROL_PLANE_SESSION_SECRET = originalSessionSecret;

    if (originalAdminPassword === undefined) delete process.env.CONTROL_PLANE_ADMIN_PASSWORD;
    else process.env.CONTROL_PLANE_ADMIN_PASSWORD = originalAdminPassword;
  });

  afterAll(async () => {
    const db = getDb();
    for (const id of createdAppIds) {
      await db.delete(applications).where(eq(applications.id, id));
    }
    await db.delete(teamMembers).where(eq(teamMembers.actorId, envAdminActorId));
    await db.delete(teamMembers).where(eq(teamMembers.teamId, restrictedTeamId));
    await db.delete(teams).where(eq(teams.id, restrictedTeamId));
  });

  it("enforces signed session tokens when DEV_ACTOR_SWITCHER=false and preserves dev fallback when enabled", async () => {
    process.env.CONTROL_PLANE_SESSION_SECRET = "test-session-secret-m10-02";
    process.env.CONTROL_PLANE_ADMIN_PASSWORD = "super-secret-admin-pass";

    // Wrong password -> 401
    const badLogin = await loginSession(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ actorId: envAdminActorId, password: "wrong-password" }),
      })
    );
    expect(badLogin.status).toBe(401);

    // Valid password -> 200 + token + HttpOnly cookie
    const goodLogin = await loginSession(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ actorId: envAdminActorId, password: "super-secret-admin-pass" }),
      })
    );
    expect(goodLogin.status).toBe(200);
    const loginJson = (await goodLogin.json()) as {
      authenticated: boolean;
      actor: string;
      token: string;
      privileges: string[];
    };
    expect(loginJson.authenticated).toBe(true);
    expect(loginJson.actor).toBe(envAdminActorId);
    expect(loginJson.token).toMatch(/^gw_sess_v1\./);
    expect(loginJson.privileges).toContain("MANAGE_APIS");
    const setCookieHeader = goodLogin.headers.get("set-cookie") ?? "";
    expect(setCookieHeader).toContain("gw_session=");

    // Disable DEV_ACTOR_SWITCHER (production mode)
    process.env.DEV_ACTOR_SWITCHER = "false";

    // Unauthenticated x-actor-id alone is rejected with 401
    const unauthApis = await listApis(
      new Request("http://localhost/api/v1/apis", {
        headers: { "x-actor-id": "admin" },
      })
    );
    expect(unauthApis.status).toBe(401);

    // Tampered Bearer token -> 401
    const forgedApis = await listApis(
      new Request("http://localhost/api/v1/apis", {
        headers: { authorization: "Bearer gw_sess_v1.forged.payload" },
      })
    );
    expect(forgedApis.status).toBe(401);

    // Session endpoint shows unauthenticated in strict mode
    const sessUnauth = await getSession(new Request("http://localhost/api/v1/auth/session"));
    const sessUnauthJson = (await sessUnauth.json()) as {
      authenticated: boolean;
      devActorSwitcherEnabled: boolean;
    };
    expect(sessUnauthJson.authenticated).toBe(false);
    expect(sessUnauthJson.devActorSwitcherEnabled).toBe(false);

    // Valid Bearer session token succeeds
    const authBearerRes = await listApis(
      new Request("http://localhost/api/v1/apis", {
        headers: { authorization: `Bearer ${loginJson.token}` },
      })
    );
    expect(authBearerRes.status).toBe(200);

    // Valid Cookie session token succeeds + /session reflects authenticated admin
    const sessAuthRes = await getSession(
      new Request("http://localhost/api/v1/auth/session", {
        headers: { cookie: `gw_session=${encodeURIComponent(loginJson.token)}` },
      })
    );
    const sessAuthJson = (await sessAuthRes.json()) as {
      authenticated: boolean;
      mode: string;
      actor: string;
    };
    expect(sessAuthJson.authenticated).toBe(true);
    expect(sessAuthJson.mode).toBe("session");
    expect(sessAuthJson.actor).toBe(envAdminActorId);

    // Viewer RBAC enforcement even with valid session token
    const viewerLogin = await loginSession(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ actorId: "viewer-bob", password: "super-secret-admin-pass" }),
      })
    );
    expect(viewerLogin.status).toBe(200);
    const viewerJson = (await viewerLogin.json()) as { token: string };
    const forbiddenCreate = await createApplication(
      new Request("http://localhost/api/v1/applications", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${viewerJson.token}`,
        },
        body: JSON.stringify({ name: "Should Be Forbidden" }),
      })
    );
    expect(forbiddenCreate.status).toBe(403);

    // Logout clears session cookie
    const logoutRes = await logoutSession(
      new Request("http://localhost/api/v1/auth/logout", { method: "POST" })
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie") ?? "").toContain("Max-Age=0");

    // Enable DEV_ACTOR_SWITCHER -> header fallback works again
    process.env.DEV_ACTOR_SWITCHER = "true";
    const devRes = await listApis(
      new Request("http://localhost/api/v1/apis", {
        headers: { "x-actor-id": "admin" },
      })
    );
    expect(devRes.status).toBe(200);
  });

  it("rotates consumer API keys with zero-downtime grace period, filters expired hashes in ConfigSnapshot, and supports revocation", async () => {
    process.env.DEV_ACTOR_SWITCHER = "true";

    const key1 = "gw_live_m10_02_initial_key_0001";
    const createRes = await createApplication(
      new Request("http://localhost/api/v1/applications", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({ name: "M10-02 Rotating Consumer", apiKey: key1, status: "ACTIVE" }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      data: {
        id: string;
        apiKeyHash: string;
        apiKeyEntries?: Array<{ id: string; hash: string; expiresAt: string | null }>;
      };
    };
    const appId = createdJson.data.id;
    createdAppIds.push(appId);

    const hash1 = hashApiKey(key1);
    expect(createdJson.data.apiKeyHash).toBe(hash1);
    expect(createdJson.data.apiKeyEntries?.length).toBe(1);
    const firstKeyId = createdJson.data.apiKeyEntries![0].id;

    // Rotate with 24-hour grace period -> both hash1 (expiring) and hash2 (active) kept
    const rotateRes = await patchApplication(
      new Request(`http://localhost/api/v1/applications/${appId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({ rotateApiKey: true, gracePeriodHours: 24 }),
      }),
      { params: Promise.resolve({ id: appId }) }
    );
    expect(rotateRes.status).toBe(200);
    const rotatedJson = (await rotateRes.json()) as {
      data: {
        apiKey: string;
        apiKeyHash: string;
        apiKeyEntries: Array<{ id: string; hash: string; createdAt: string; expiresAt: string | null }>;
      };
    };
    const key2 = rotatedJson.data.apiKey;
    const hash2 = hashApiKey(key2);
    expect(key2).not.toBe(key1);
    expect(rotatedJson.data.apiKeyHash).toBe(hash2);
    expect(rotatedJson.data.apiKeyEntries.length).toBe(2);

    const oldEntry = rotatedJson.data.apiKeyEntries.find((e) => e.hash === hash1);
    const newEntry = rotatedJson.data.apiKeyEntries.find((e) => e.hash === hash2);
    expect(oldEntry?.expiresAt).toBeTruthy();
    expect(newEntry?.expiresAt).toBeNull();

    // Compiled ConfigSnapshot includes BOTH active hashes & api_key_entries
    const compiledDuringGrace = await compileFromDatabase({ env: "DEV" });
    const appInSnap1 = compiledDuringGrace.applications[appId];
    expect(appInSnap1).toBeDefined();
    expect(appInSnap1!.api_key_hashes).toContain(hash1);
    expect(appInSnap1!.api_key_hashes).toContain(hash2);
    expect(appInSnap1!.api_key_entries?.length).toBe(2);

    // Simulate expired grace entry -> compileFromDatabase automatically drops expired hash
    const db = getDb();
    await db
      .update(applications)
      .set({
        apiKeyEntries: [
          {
            id: firstKeyId,
            hash: hash1,
            createdAt: "2024-01-01T00:00:00.000Z",
            expiresAt: "2024-01-02T00:00:00.000Z",
          },
          newEntry!,
        ],
      })
      .where(eq(applications.id, appId));

    const compiledAfterExpiry = await compileFromDatabase({ env: "DEV" });
    const appInSnap2 = compiledAfterExpiry.applications[appId];
    expect(appInSnap2!.api_key_hashes).not.toContain(hash1);
    expect(appInSnap2!.api_key_hashes).toContain(hash2);

    // Restore valid grace entry then explicitly revoke via revokeKeyId
    await db
      .update(applications)
      .set({ apiKeyEntries: [oldEntry!, newEntry!] })
      .where(eq(applications.id, appId));

    const revokeRes = await patchApplication(
      new Request(`http://localhost/api/v1/applications/${appId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-actor-id": "admin" },
        body: JSON.stringify({ revokeKeyId: firstKeyId }),
      }),
      { params: Promise.resolve({ id: appId }) }
    );
    expect(revokeRes.status).toBe(200);

    const getRes = await getApplication(
      new Request(`http://localhost/api/v1/applications/${appId}`, {
        headers: { "x-actor-id": "admin" },
      }),
      { params: Promise.resolve({ id: appId }) }
    );
    const getJson = (await getRes.json()) as {
      data: { apiKeyEntries: Array<{ hash: string }> };
    };
    expect(getJson.data.apiKeyEntries.map((e) => e.hash)).toEqual([hash2]);
  });
});
