import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, teamMembers, teams } from "@/db";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { updateTeamSchema } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [team] = await db.select().from(teams).where(eq(teams.id, id)).limit(1);
    if (!team) {
      return NextResponse.json({ error: "Team not found" }, { status: 404 });
    }
    const members = await db
      .select()
      .from(teamMembers)
      .where(eq(teamMembers.teamId, id));

    return NextResponse.json({
      data: {
        ...team,
        members: members.map((m) => m.actorId),
      },
    });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, updateTeamSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();

    const updateValues: Partial<typeof teams.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (parsed.data.name !== undefined) updateValues.name = parsed.data.name;
    if (parsed.data.privileges !== undefined) {
      updateValues.privileges = parsed.data.privileges;
    }

    const [updated] = await db
      .update(teams)
      .set(updateValues)
      .where(eq(teams.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "Team not found" }, { status: 404 });
    }

    if (parsed.data.members !== undefined) {
      await db.delete(teamMembers).where(eq(teamMembers.teamId, id));
      const uniqueMembers = Array.from(new Set(parsed.data.members));
      if (uniqueMembers.length > 0) {
        await db.insert(teamMembers).values(
          uniqueMembers.map((actorId) => ({
            id: newId("tm"),
            teamId: id,
            actorId,
          }))
        );
      }
    }

    const members = await db
      .select()
      .from(teamMembers)
      .where(eq(teamMembers.teamId, id));

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "UPDATE_TEAM",
      resourceType: "team",
      resourceId: updated.id,
      details: {
        name: updated.name,
        privileges: updated.privileges,
        members: members.map((m) => m.actorId),
      },
    });

    return NextResponse.json({
      data: {
        ...updated,
        members: members.map((m) => m.actorId),
      },
    });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    if (id === "team_platform_admin") {
      return NextResponse.json(
        { error: "Cannot delete built-in platform admin team" },
        { status: 400 }
      );
    }
    await ensureDatabaseSchema();
    const db = getDb();
    const [deleted] = await db.delete(teams).where(eq(teams.id, id)).returning();
    if (!deleted) {
      return NextResponse.json({ error: "Team not found" }, { status: 404 });
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "DELETE_TEAM",
      resourceType: "team",
      resourceId: deleted.id,
      details: { name: deleted.name },
    });

    return NextResponse.json({ deleted: true, id: deleted.id });
  } catch (err) {
    return handleDbError(err);
  }
}
