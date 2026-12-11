import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, users } from "@/db";
import { parseJsonBody, recordAuditLog } from "@/lib/api-helpers";
import { resolveActorPrivileges } from "@/lib/rbac";
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  verifyControlPlanePassword,
} from "@/lib/session-auth";
import {
  DEFAULT_SESSION_TTL_SECS,
  LOCKOUT_DURATION_MS,
  MAX_FAILED_LOGIN_ATTEMPTS,
  REMEMBER_ME_SESSION_TTL_SECS,
  findUserByIdentifier,
  isUserLocked,
  sanitizeUser,
  shouldUseSecureCookie,
  verifyPassword,
} from "@/lib/user-auth";
import { loginAuthSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, loginAuthSchema);
  if (!parsed.ok) return parsed.response;

  const rawIdentifier = (parsed.data.identifier ?? parsed.data.actorId ?? "").trim();
  const teamId = parsed.data.teamId ?? null;
  const ttlSecs =
    parsed.data.ttlSecs ??
    (parsed.data.rememberMe
      ? REMEMBER_ME_SESSION_TTL_SECS
      : DEFAULT_SESSION_TTL_SECS);

  await ensureDatabaseSchema();
  const db = getDb();
  const dbUser = await findUserByIdentifier(rawIdentifier);

  // Path 1: Per-user PostgreSQL authentication
  if (dbUser) {
    if (dbUser.status !== "ACTIVE") {
      await recordAuditLog({
        actor: dbUser.username,
        action: "LOGIN_DISABLED_ACCOUNT",
        resourceType: "user",
        resourceId: dbUser.id,
        details: { identifier: rawIdentifier },
      });
      return NextResponse.json(
        { error: "Account is disabled. Please contact a platform administrator." },
        { status: 403 }
      );
    }

    if (isUserLocked(dbUser)) {
      const retryAfterSecs = Math.max(
        1,
        Math.ceil(((dbUser.lockedUntil?.getTime() ?? Date.now()) - Date.now()) / 1000)
      );
      await recordAuditLog({
        actor: dbUser.username,
        action: "LOGIN_LOCKED_OUT",
        resourceType: "user",
        resourceId: dbUser.id,
        details: {
          lockedUntil: dbUser.lockedUntil?.toISOString() ?? null,
          retryAfterSecs,
        },
      });
      return NextResponse.json(
        {
          error: `Account temporarily locked due to repeated failed attempts. Try again in ${Math.ceil(retryAfterSecs / 60)} minute(s).`,
          code: "ACCOUNT_LOCKED",
          lockedUntil: dbUser.lockedUntil?.toISOString() ?? null,
          retryAfterSecs,
        },
        { status: 423 }
      );
    }

    const passwordValid = await verifyPassword(parsed.data.password, dbUser.passwordHash);
    if (!passwordValid) {
      const nextAttempts = dbUser.failedLoginAttempts + 1;
      const shouldLock = nextAttempts >= MAX_FAILED_LOGIN_ATTEMPTS;
      const lockedUntil = shouldLock
        ? new Date(Date.now() + LOCKOUT_DURATION_MS)
        : null;

      await db
        .update(users)
        .set({
          failedLoginAttempts: nextAttempts,
          lockedUntil,
          updatedAt: new Date(),
        })
        .where(eq(users.id, dbUser.id));

      await recordAuditLog({
        actor: dbUser.username,
        action: shouldLock ? "LOGIN_ACCOUNT_LOCKED" : "LOGIN_FAILED",
        resourceType: "user",
        resourceId: dbUser.id,
        details: {
          failedAttempts: nextAttempts,
          lockedUntil: lockedUntil ? lockedUntil.toISOString() : null,
        },
      });

      if (shouldLock && lockedUntil) {
        return NextResponse.json(
          {
            error: `Too many failed sign-in attempts. Account locked for 15 minutes.`,
            code: "ACCOUNT_LOCKED",
            lockedUntil: lockedUntil.toISOString(),
            retryAfterSecs: Math.ceil(LOCKOUT_DURATION_MS / 1000),
          },
          { status: 423 }
        );
      }

      const attemptsRemaining = Math.max(0, MAX_FAILED_LOGIN_ATTEMPTS - nextAttempts);
      return NextResponse.json(
        {
          error: "Invalid username/email or password.",
          attemptsRemaining,
        },
        { status: 401 }
      );
    }

    const privileges = await resolveActorPrivileges(dbUser.username, teamId);
    if (privileges.size === 0) {
      return NextResponse.json(
        { error: `User '${dbUser.username}' has no active team privileges.` },
        { status: 403 }
      );
    }

    const now = new Date();
    const [updatedUser] = await db
      .update(users)
      .set({
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: now,
        updatedAt: now,
      })
      .where(eq(users.id, dbUser.id))
      .returning();

    const { token, expiresAt } = createSessionToken({
      actor: dbUser.username,
      uid: dbUser.id,
      teamId,
      ttlSecs,
    });

    await recordAuditLog({
      actor: dbUser.username,
      teamId,
      action: "LOGIN_SESSION",
      resourceType: "control_plane_session",
      resourceId: dbUser.id,
      details: {
        rememberMe: Boolean(parsed.data.rememberMe),
        mustChangePassword: dbUser.mustChangePassword,
        expiresAt,
      },
    });

    const response = NextResponse.json({
      authenticated: true,
      actor: dbUser.username,
      user: sanitizeUser(updatedUser ?? dbUser),
      teamId,
      privileges: Array.from(privileges),
      mustChangePassword: dbUser.mustChangePassword,
      token,
      expiresAt,
    });

    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: shouldUseSecureCookie(request),
      maxAge: ttlSecs,
    });

    return response;
  }

  // Path 2: Backward-compatible fallback for legacy env-based API actors not registered in `users`
  const hasExplicitEnvPassword = Boolean(
    process.env.CONTROL_PLANE_ADMIN_PASSWORD?.trim()
  );
  if (!hasExplicitEnvPassword || !verifyControlPlanePassword(parsed.data.password)) {
    return NextResponse.json(
      { error: "Invalid username/email or password." },
      { status: 401 }
    );
  }

  const privileges = await resolveActorPrivileges(rawIdentifier, teamId);
  if (privileges.size === 0) {
    return NextResponse.json(
      { error: `Actor '${rawIdentifier}' has no active team privileges` },
      { status: 403 }
    );
  }

  const { token, expiresAt } = createSessionToken({
    actor: rawIdentifier,
    teamId,
    ttlSecs,
  });

  await recordAuditLog({
    actor: rawIdentifier,
    teamId,
    action: "LOGIN_SESSION",
    resourceType: "control_plane_session",
    resourceId: rawIdentifier,
    details: { expiresAt, authSource: "legacy_env" },
  });

  const response = NextResponse.json({
    authenticated: true,
    actor: rawIdentifier,
    teamId,
    privileges: Array.from(privileges),
    mustChangePassword: false,
    token,
    expiresAt,
  });

  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: shouldUseSecureCookie(request),
    maxAge: ttlSecs,
  });

  return response;
}
