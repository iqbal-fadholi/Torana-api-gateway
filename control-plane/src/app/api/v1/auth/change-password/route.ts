import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, users } from "@/db";
import { parseJsonBody, recordAuditLog } from "@/lib/api-helpers";
import { resolveRequestIdentity } from "@/lib/session-auth";
import {
  findUserByUsername,
  hashPassword,
  sanitizeUser,
  verifyPassword,
} from "@/lib/user-auth";
import { changePasswordSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const identity = resolveRequestIdentity(request);
  if (!identity.ok || identity.mode !== "session") {
    return NextResponse.json(
      { error: "Unauthorized: active sign-in session required to change password" },
      { status: 401 }
    );
  }

  const parsed = await parseJsonBody(request, changePasswordSchema);
  if (!parsed.ok) return parsed.response;

  await ensureDatabaseSchema();
  const dbUser = await findUserByUsername(identity.actor);
  if (!dbUser) {
    return NextResponse.json(
      { error: "User account not found in database" },
      { status: 404 }
    );
  }

  if (dbUser.status !== "ACTIVE") {
    return NextResponse.json(
      { error: "Account is disabled" },
      { status: 403 }
    );
  }

  const validCurrent = await verifyPassword(
    parsed.data.currentPassword,
    dbUser.passwordHash
  );
  if (!validCurrent) {
    return NextResponse.json(
      { error: "Current password is incorrect" },
      { status: 401 }
    );
  }

  const newHash = await hashPassword(parsed.data.newPassword);
  const db = getDb();
  const [updated] = await db
    .update(users)
    .set({
      passwordHash: newHash,
      mustChangePassword: false,
      failedLoginAttempts: 0,
      lockedUntil: null,
      updatedAt: new Date(),
    })
    .where(eq(users.id, dbUser.id))
    .returning();

  await recordAuditLog({
    actor: dbUser.username,
    teamId: identity.teamId,
    action: "CHANGE_PASSWORD",
    resourceType: "user",
    resourceId: dbUser.id,
    details: { wasForced: dbUser.mustChangePassword },
  });

  return NextResponse.json({
    ok: true,
    user: sanitizeUser(updated ?? dbUser),
  });
}
