import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, teamMembers, users } from "@/db";
import { handleDbError, newId, parseJsonBody, recordAuditLog } from "@/lib/api-helpers";
import { resolveActorPrivileges } from "@/lib/rbac";
import { SESSION_COOKIE_NAME, createSessionToken } from "@/lib/session-auth";
import {
  DEFAULT_SESSION_TTL_SECS,
  countUsers,
  hashPassword,
  sanitizeUser,
  shouldUseSecureCookie,
} from "@/lib/user-auth";
import { setupAdminSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, setupAdminSchema);
  if (!parsed.ok) return parsed.response;

  try {
    await ensureDatabaseSchema();
    const existingCount = await countUsers();
    if (existingCount > 0) {
      return NextResponse.json(
        { error: "Initial setup is already completed. Please sign in instead." },
        { status: 403 }
      );
    }

    const db = getDb();
    const username = parsed.data.username.trim().toLowerCase();
    const email = parsed.data.email.trim().toLowerCase();
    const displayName = parsed.data.displayName.trim();
    const passwordHash = await hashPassword(parsed.data.password);
    const userId = newId("usr");
    const now = new Date();

    const [created] = await db
      .insert(users)
      .values({
        id: userId,
        username,
        email,
        displayName,
        passwordHash,
        status: "ACTIVE",
        mustChangePassword: false,
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: now,
      })
      .returning();

    // Ensure the first admin is a member of the seeded Platform Admin team
    await db
      .insert(teamMembers)
      .values({
        id: newId("tm"),
        teamId: "team_platform_admin",
        actorId: username,
      })
      .onConflictDoNothing();

    const privileges = await resolveActorPrivileges(username, null);
    const { token, expiresAt } = createSessionToken({
      actor: username,
      uid: created.id,
      teamId: null,
      ttlSecs: DEFAULT_SESSION_TTL_SECS,
    });

    await recordAuditLog({
      actor: username,
      teamId: "team_platform_admin",
      action: "INITIAL_ADMIN_SETUP",
      resourceType: "user",
      resourceId: created.id,
      details: { username, email, displayName },
    });

    const response = NextResponse.json(
      {
        authenticated: true,
        actor: username,
        user: sanitizeUser(created),
        privileges: Array.from(privileges),
        mustChangePassword: false,
        token,
        expiresAt,
      },
      { status: 201 }
    );

    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: shouldUseSecureCookie(request),
      maxAge: DEFAULT_SESSION_TTL_SECS,
    });

    return response;
  } catch (err) {
    return handleDbError(err);
  }
}
