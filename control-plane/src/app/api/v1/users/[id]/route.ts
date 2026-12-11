import { eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, teamMembers, teams, users } from "@/db";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";
import { findUserById, hashPassword, sanitizeUser } from "@/lib/user-auth";
import { updateUserSchema } from "@/lib/validation";

async function countActiveSecurityAdmins(excludeUserId?: string): Promise<number> {
  const db = getDb();
  const [userRows, teamRows, memberRows] = await Promise.all([
    db.select().from(users),
    db.select().from(teams),
    db.select().from(teamMembers),
  ]);

  const secTeamIds = new Set(
    teamRows
      .filter((t) => t.privileges.includes("MANAGE_SECURITY"))
      .map((t) => t.id)
  );
  const secActors = new Set(
    memberRows.filter((m) => secTeamIds.has(m.teamId)).map((m) => m.actorId)
  );

  return userRows.filter(
    (u) =>
      u.id !== excludeUserId &&
      u.status === "ACTIVE" &&
      secActors.has(u.username)
  ).length;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, updateUserSchema);
  if (!parsed.ok) return parsed.response;

  try {
    await ensureDatabaseSchema();
    const { id } = await context.params;
    const target = await findUserById(id);
    if (!target) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const db = getDb();
    const isSelf = target.username === auth.actor;

    if (parsed.data.status === "DISABLED" && isSelf) {
      return NextResponse.json(
        { error: "You cannot disable your own administrator account" },
        { status: 400 }
      );
    }

    if (parsed.data.status === "DISABLED") {
      const remainingAdmins = await countActiveSecurityAdmins(target.id);
      if (remainingAdmins === 0) {
        return NextResponse.json(
          { error: "Cannot disable the last active security administrator" },
          { status: 400 }
        );
      }
    }

    let validatedTeams: Array<typeof teams.$inferSelect> | null = null;
    if (parsed.data.teamIds) {
      const uniqueTeamIds = Array.from(new Set(parsed.data.teamIds));
      validatedTeams = await db
        .select()
        .from(teams)
        .where(inArray(teams.id, uniqueTeamIds));
      if (validatedTeams.length !== uniqueTeamIds.length) {
        return NextResponse.json(
          { error: "One or more selected RBAC teams do not exist" },
          { status: 400 }
        );
      }

      const keepsSecurity = validatedTeams.some((t) =>
        t.privileges.includes("MANAGE_SECURITY")
      );
      if (!keepsSecurity) {
        const remainingAdmins = await countActiveSecurityAdmins(target.id);
        if (remainingAdmins === 0) {
          return NextResponse.json(
            {
              error:
                "Cannot remove MANAGE_SECURITY privilege from the last active administrator",
            },
            { status: 400 }
          );
        }
      }
    }

    const updates: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date(),
    };
    const auditActions: string[] = [];

    if (parsed.data.displayName !== undefined) {
      updates.displayName = parsed.data.displayName.trim();
    }
    if (parsed.data.email !== undefined) {
      updates.email = parsed.data.email.trim().toLowerCase();
    }
    if (parsed.data.status !== undefined) {
      updates.status = parsed.data.status;
    }
    if (parsed.data.mustChangePassword !== undefined) {
      updates.mustChangePassword = parsed.data.mustChangePassword;
    }
    if (parsed.data.resetPassword !== undefined) {
      updates.passwordHash = await hashPassword(parsed.data.resetPassword);
      updates.mustChangePassword = parsed.data.mustChangePassword ?? true;
      updates.failedLoginAttempts = 0;
      updates.lockedUntil = null;
      auditActions.push("RESET_USER_PASSWORD");
    }
    if (parsed.data.unlock) {
      updates.failedLoginAttempts = 0;
      updates.lockedUntil = null;
      auditActions.push("UNLOCK_USER");
    }

    const [updated] = await db
      .update(users)
      .set(updates)
      .where(eq(users.id, target.id))
      .returning();

    if (validatedTeams) {
      await db
        .delete(teamMembers)
        .where(eq(teamMembers.actorId, target.username));
      for (const t of validatedTeams) {
        await db
          .insert(teamMembers)
          .values({
            id: newId("tm"),
            teamId: t.id,
            actorId: target.username,
          })
          .onConflictDoNothing();
      }
    }

    const currentMemberships = await db
      .select({
        id: teams.id,
        name: teams.name,
        privileges: teams.privileges,
      })
      .from(teamMembers)
      .innerJoin(teams, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.actorId, target.username));

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: auditActions[0] ?? "UPDATE_USER",
      resourceType: "user",
      resourceId: target.id,
      details: {
        username: target.username,
        status: updated.status,
        unlocked: Boolean(parsed.data.unlock),
        passwordReset: Boolean(parsed.data.resetPassword),
        teamIds: currentMemberships.map((t) => t.id),
      },
    });

    return NextResponse.json({
      data: {
        ...sanitizeUser(updated),
        teamIds: currentMemberships.map((t) => t.id),
        teams: currentMemberships,
      },
    });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const { id } = await context.params;
    const target = await findUserById(id);
    if (!target) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    if (target.username === auth.actor) {
      return NextResponse.json(
        { error: "You cannot delete your own account" },
        { status: 400 }
      );
    }

    const remainingAdmins = await countActiveSecurityAdmins(target.id);
    if (remainingAdmins === 0) {
      return NextResponse.json(
        { error: "Cannot delete the last active security administrator" },
        { status: 400 }
      );
    }

    const db = getDb();
    await db
      .delete(teamMembers)
      .where(eq(teamMembers.actorId, target.username));
    await db.delete(users).where(eq(users.id, target.id));

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "DELETE_USER",
      resourceType: "user",
      resourceId: target.id,
      details: { username: target.username, email: target.email },
    });

    return NextResponse.json({ deleted: true, id: target.id });
  } catch (err) {
    return handleDbError(err);
  }
}
