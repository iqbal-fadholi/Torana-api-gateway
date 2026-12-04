import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, teamMembers, teams } from "@/db";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { createTeamSchema } from "@/lib/validation";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const teamRows = await db.select().from(teams).orderBy(desc(teams.createdAt));
    const memberRows = await db.select().from(teamMembers);

    const membersByTeam = new Map<string, string[]>();
    for (const m of memberRows) {
      const list = membersByTeam.get(m.teamId) ?? [];
      list.push(m.actorId);
      membersByTeam.set(m.teamId, list);
    }

    return NextResponse.json({
      data: teamRows.map((t) => ({
        ...t,
        members: membersByTeam.get(t.id) ?? [],
      })),
    });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, createTeamSchema);
  if (!parsed.ok) return parsed.response;

  await ensureDatabaseSchema();
  const db = getDb();

  try {
    const id = parsed.data.id ?? newId("team");
    const [created] = await db
      .insert(teams)
      .values({
        id,
        name: parsed.data.name,
        privileges: parsed.data.privileges,
      })
      .returning();

    const uniqueMembers = Array.from(new Set(parsed.data.members ?? []));
    if (uniqueMembers.length > 0) {
      await db.insert(teamMembers).values(
        uniqueMembers.map((actorId) => ({
          id: newId("tm"),
          teamId: created.id,
          actorId,
        }))
      );
    }

    const members = await db
      .select()
      .from(teamMembers)
      .where(eq(teamMembers.teamId, created.id));

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "CREATE_TEAM",
      resourceType: "team",
      resourceId: created.id,
      details: {
        name: created.name,
        privileges: created.privileges,
        members: members.map((m) => m.actorId),
      },
    });

    return NextResponse.json(
      {
        data: {
          ...created,
          members: members.map((m) => m.actorId),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return handleDbError(err);
  }
}
