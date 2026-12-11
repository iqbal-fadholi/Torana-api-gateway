import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as listApis } from "@/app/api/v1/apis/route";
import { POST as changePassword } from "@/app/api/v1/auth/change-password/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as getSession } from "@/app/api/v1/auth/session/route";
import { POST as setupAdmin } from "@/app/api/v1/auth/setup/route";
import { GET as getAuthStatus } from "@/app/api/v1/auth/status/route";
import {
  DELETE as deleteUser,
  PATCH as patchUser,
} from "@/app/api/v1/users/[id]/route";
import { GET as listUsers, POST as createUser } from "@/app/api/v1/users/route";
import { ensureDatabaseSchema, getDb, teamMembers, teams, users } from "@/db";
import { hashPassword, verifyPassword } from "@/lib/user-auth";

describe("Per-User PostgreSQL Auth, First-Run Setup, Brute-Force Lockout & User Management", () => {
  const viewerTeamId = "team_user_auth_test_viewer";
  const createdUsernames: string[] = [];
  const originalDevSwitcher = process.env.DEV_ACTOR_SWITCHER;

  beforeAll(async () => {
    await ensureDatabaseSchema();
    const db = getDb();
    await db.delete(teamMembers).where(eq(teamMembers.teamId, viewerTeamId));
    await db.delete(teams).where(eq(teams.id, viewerTeamId));
    await db.insert(teams).values({
      id: viewerTeamId,
      name: "User Auth Test Viewers",
      privileges: ["VIEW_ANALYTICS"],
    });
  });

  afterAll(async () => {
    const db = getDb();
    for (const uname of createdUsernames) {
      await db.delete(teamMembers).where(eq(teamMembers.actorId, uname));
      await db.delete(users).where(eq(users.username, uname));
    }
    await db.delete(teamMembers).where(eq(teamMembers.teamId, viewerTeamId));
    await db.delete(teams).where(eq(teams.id, viewerTeamId));

    if (originalDevSwitcher === undefined) delete process.env.DEV_ACTOR_SWITCHER;
    else process.env.DEV_ACTOR_SWITCHER = originalDevSwitcher;
  });

  it("hashes and verifies passwords with per-user salted scrypt", async () => {
    const h1 = await hashPassword("MyS3curePass!");
    const h2 = await hashPassword("MyS3curePass!");
    expect(h1).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(h1).not.toBe(h2); // Unique random salt
    expect(await verifyPassword("MyS3curePass!", h1)).toBe(true);
    expect(await verifyPassword("WrongPass!", h1)).toBe(false);
    expect(await verifyPassword("MyS3curePass!", "malformed-hash")).toBe(false);
  });

  it("supports first-run /setup, username/email login, rememberMe, brute-force lockout, mustChangePassword, and user CRUD", async () => {
    const db = getDb();
    const existingUsers = await db.select().from(users);
    const hadPreexistingUsers = existingUsers.length > 0;

    let adminToken = "";
    let adminUserId = "";
    const setupUsername = `setupadmin_${Date.now().toString(36)}`;
    const setupEmail = `${setupUsername}@example.test`;

    if (!hadPreexistingUsers) {
      createdUsernames.push(setupUsername);

      const statusBefore = await getAuthStatus();
      const statusBeforeJson = (await statusBefore.json()) as {
        setupRequired: boolean;
      };
      expect(statusBeforeJson.setupRequired).toBe(true);

      const setupRes = await setupAdmin(
        new Request("http://localhost/api/v1/auth/setup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            username: setupUsername,
            email: setupEmail,
            displayName: "Initial Platform Admin",
            password: "InitialAdminPassword123!",
          }),
        })
      );
      expect(setupRes.status).toBe(201);
      const setupJson = (await setupRes.json()) as {
        authenticated: boolean;
        actor: string;
        token: string;
        user: { id: string; username: string };
      };
      expect(setupJson.authenticated).toBe(true);
      expect(setupJson.actor).toBe(setupUsername);
      expect(setupJson.token).toMatch(/^gw_sess_v1\./);
      adminToken = setupJson.token;
      adminUserId = setupJson.user.id;

      // Second /setup call must be permanently rejected with 403
      const secondSetup = await setupAdmin(
        new Request("http://localhost/api/v1/auth/setup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            username: "attacker",
            email: "attacker@example.test",
            displayName: "Attacker",
            password: "AttackerPassword123!",
          }),
        })
      );
      expect(secondSetup.status).toBe(403);
    } else {
      // Create a temporary admin user via DEV_ACTOR_SWITCHER when DB already has users
      process.env.DEV_ACTOR_SWITCHER = "true";
      createdUsernames.push(setupUsername);
      const createAdminRes = await createUser(
        new Request("http://localhost/api/v1/users", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-actor-id": "admin",
          },
          body: JSON.stringify({
            username: setupUsername,
            email: setupEmail,
            displayName: "Temp Platform Admin",
            password: "InitialAdminPassword123!",
            teamIds: ["team_platform_admin"],
            mustChangePassword: false,
          }),
        })
      );
      expect(createAdminRes.status).toBe(201);
      const createdAdminJson = (await createAdminRes.json()) as {
        data: { id: string };
      };
      adminUserId = createdAdminJson.data.id;

      const adminLoginRes = await login(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            identifier: setupEmail.toUpperCase(),
            password: "InitialAdminPassword123!",
            rememberMe: true,
          }),
        })
      );
      expect(adminLoginRes.status).toBe(200);
      const adminLoginJson = (await adminLoginRes.json()) as { token: string };
      adminToken = adminLoginJson.token;
      expect(adminLoginRes.headers.get("set-cookie") ?? "").toContain("Max-Age=604800");
    }

    // Strict mode: no DEV_ACTOR_SWITCHER fallback
    process.env.DEV_ACTOR_SWITCHER = "false";

    // Login by email (case-insensitive) with rememberMe=true -> 7-day Max-Age
    const emailLoginRes = await login(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          identifier: setupEmail.toUpperCase(),
          password: "InitialAdminPassword123!",
          rememberMe: true,
        }),
      })
    );
    expect(emailLoginRes.status).toBe(200);
    expect(emailLoginRes.headers.get("set-cookie") ?? "").toContain("Max-Age=604800");

    // Admin creates a new viewer user with mustChangePassword=true
    const aliceUsername = `alice_${Date.now().toString(36)}`;
    const aliceEmail = `${aliceUsername}@example.test`;
    createdUsernames.push(aliceUsername);

    const createAliceRes = await createUser(
      new Request("http://localhost/api/v1/users", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          username: aliceUsername,
          email: aliceEmail,
          displayName: "Alice Viewer",
          password: "TempPassword123!",
          teamIds: [viewerTeamId],
          mustChangePassword: true,
        }),
      })
    );
    expect(createAliceRes.status).toBe(201);
    const aliceJson = (await createAliceRes.json()) as {
      data: { id: string; username: string; mustChangePassword: boolean; passwordHash?: string };
    };
    expect(aliceJson.data.mustChangePassword).toBe(true);
    expect(aliceJson.data.passwordHash).toBeUndefined();
    const aliceId = aliceJson.data.id;

    // Brute-force lockout: 5 consecutive wrong passwords -> 423 Locked
    for (let attempt = 1; attempt <= 4; attempt++) {
      const failRes = await login(
        new Request("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            identifier: aliceUsername,
            password: "wrong-password",
          }),
        })
      );
      expect(failRes.status).toBe(401);
    }
    const fifthFail = await login(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          identifier: aliceUsername,
          password: "wrong-password",
        }),
      })
    );
    expect(fifthFail.status).toBe(423);

    // Even the correct password is rejected while locked
    const lockedAttempt = await login(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          identifier: aliceUsername,
          password: "TempPassword123!",
        }),
      })
    );
    expect(lockedAttempt.status).toBe(423);

    // Admin unlocks Alice
    const unlockRes = await patchUser(
      new Request(`http://localhost/api/v1/users/${aliceId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ unlock: true }),
      }),
      { params: Promise.resolve({ id: aliceId }) }
    );
    expect(unlockRes.status).toBe(200);

    // Alice signs in and receives mustChangePassword=true
    const aliceLoginRes = await login(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          identifier: aliceUsername,
          password: "TempPassword123!",
        }),
      })
    );
    expect(aliceLoginRes.status).toBe(200);
    const aliceLoginJson = (await aliceLoginRes.json()) as {
      token: string;
      mustChangePassword: boolean;
    };
    expect(aliceLoginJson.mustChangePassword).toBe(true);
    const aliceToken = aliceLoginJson.token;

    // Alice lacks MANAGE_SECURITY -> GET /api/v1/users returns 403
    const forbiddenUsers = await listUsers(
      new Request("http://localhost/api/v1/users", {
        headers: { authorization: `Bearer ${aliceToken}` },
      })
    );
    expect(forbiddenUsers.status).toBe(403);

    // Alice changes her password -> clears mustChangePassword
    const changePwRes = await changePassword(
      new Request("http://localhost/api/v1/auth/change-password", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({
          currentPassword: "TempPassword123!",
          newPassword: "NewPersonalPassword456!",
        }),
      })
    );
    expect(changePwRes.status).toBe(200);

    const aliceSessRes = await getSession(
      new Request("http://localhost/api/v1/auth/session", {
        headers: { authorization: `Bearer ${aliceToken}` },
      })
    );
    const aliceSessJson = (await aliceSessRes.json()) as {
      authenticated: boolean;
      mustChangePassword: boolean;
    };
    expect(aliceSessJson.authenticated).toBe(true);
    expect(aliceSessJson.mustChangePassword).toBe(false);

    // Admin disables Alice -> active token immediately gets 401 on API calls
    const disableRes = await patchUser(
      new Request(`http://localhost/api/v1/users/${aliceId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ status: "DISABLED" }),
      }),
      { params: Promise.resolve({ id: aliceId }) }
    );
    expect(disableRes.status).toBe(200);

    const revokedApiRes = await listApis(
      new Request("http://localhost/api/v1/apis", {
        headers: { authorization: `Bearer ${aliceToken}` },
      })
    );
    expect(revokedApiRes.status).toBe(401);

    // Admin cannot disable or delete self
    const selfDisableRes = await patchUser(
      new Request(`http://localhost/api/v1/users/${adminUserId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ status: "DISABLED" }),
      }),
      { params: Promise.resolve({ id: adminUserId }) }
    );
    expect(selfDisableRes.status).toBe(400);

    // Admin deletes Alice cleanly
    const delAliceRes = await deleteUser(
      new Request(`http://localhost/api/v1/users/${aliceId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      { params: Promise.resolve({ id: aliceId }) }
    );
    expect(delAliceRes.status).toBe(200);
  });
});
