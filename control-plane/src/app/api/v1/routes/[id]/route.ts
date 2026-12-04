import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, routes } from "@/db";
import {
  getActorFromRequest,
  handleDbError,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { updateRouteSchema } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [row] = await db.select().from(routes).where(eq(routes.id, id));
    if (!row) {
      return NextResponse.json({ error: "Route not found" }, { status: 404 });
    }
    return NextResponse.json({ data: row });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const parsed = await parseJsonBody(request, updateRouteSchema);
  if (!parsed.ok) return parsed.response;

  const { actor, teamId } = getActorFromRequest(request);
  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [updated] = await db
      .update(routes)
      .set({
        ...parsed.data,
        updatedAt: new Date(),
      })
      .where(eq(routes.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "Route not found" }, { status: 404 });
    }

    await recordAuditLog({
      actor,
      teamId,
      action: "UPDATE_ROUTE",
      resourceType: "route",
      resourceId: updated.id,
      details: parsed.data,
    });

    return NextResponse.json({ data: updated });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const { actor, teamId } = getActorFromRequest(request);
  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [deleted] = await db.delete(routes).where(eq(routes.id, id)).returning();
    if (!deleted) {
      return NextResponse.json({ error: "Route not found" }, { status: 404 });
    }

    await recordAuditLog({
      actor,
      teamId,
      action: "DELETE_ROUTE",
      resourceType: "route",
      resourceId: id,
    });

    return NextResponse.json({ data: deleted });
  } catch (err) {
    return handleDbError(err);
  }
}
