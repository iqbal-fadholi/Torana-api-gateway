import { desc, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, teamMembers, teams, users } from "@/db";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";
import { hashPassword, sanitizeUser } from "@/lib/user-auth";
import { createUserSchema } from "@/lib/validation";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const [userRows, teamRows, memberRows] = await Promise.all([
      db.select().from(users).orderBy(desc(users.createdAt)),
      db.select().from(teams),
      db.select().from(teamMembers),
    ]);

    const teamMap = new Map(teamRows.map((t) => [t.id, t]));
    const membershipsByActor = new Map<
      string,
      Array<{ id: string; name: string; privileges: string[] }>
    >();

    for (const m of memberRows) {
      const team = teamMap.get(m.teamId);
      if (!team) continue;
      const list = membershipsByActor.get(m.actorId) ?? [];
      list.push({ id: team.id, name: team.name, privileges: team.privileges });
      membershipsByActor.set(m.actorId, list);
    }

    return NextResponse.json({
      data: userRows.map((u) => {
        const userTeams = membershipsByActor.get(u.username) ?? [];
        return {
          ...sanitizeUser(u),
          teamIds: userTeams.map((t) => t.id),
          teams: userTeams,
        };
      }),
    });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, createUserSchema);
  if (!parsed.ok) return parsed.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();

    const uniqueTeamIds = Array.from(new Set(parsed.data.teamIds));
    const existingTeams = await db
      .select()
      .from(teams)
      .where(inArray(teams.id, uniqueTeamIds));

    if (existingTeams.length !== uniqueTeamIds.length) {
      return NextResponse.json(
        { error: "One or more selected RBAC teams do not exist" },
        { status: 400 }
      );
    }

    const username = parsed.data.username.trim().toLowerCase();
    const email = parsed.data.email.trim().toLowerCase();
    const displayName = parsed.data.displayName.trim();
    const passwordHash = await hashPassword(parsed.data.password);

    const [created] = await db
      .insert(users)
      .values({
        id: newId("usr"),
        username,
        email,
        displayName,
        passwordHash,
        status: parsed.data.status,
        mustChangePassword: parsed.data.mustChangePassword,
        failedLoginAttempts: 0,
        lockedUntil: null,
      })
      .returning();

    for (const teamId of uniqueTeamIds) {
      await db
        .insert(teamMembers)
        .values({
          id: newId("tm"),
          teamId,
          actorId: username,
        })
        .onConflictDoNothing();
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "CREATE_USER",
      resourceType: "user",
      resourceId: created.id,
      details: {
        username,
        email,
        displayName,
        teamIds: uniqueTeamIds,
        mustChangePassword: parsed.data.mustChangePassword,
        status: parsed.data.status,
      },
    });

    return NextResponse.json(
      {
        data: {
          ...sanitizeUser(created),
          teamIds: uniqueTeamIds,
          teams: existingTeams.map((t) => ({
            id: t.id,
            name: t.name,
            privileges: t.privileges,
          })),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return handleDbError(err);
  }
}
