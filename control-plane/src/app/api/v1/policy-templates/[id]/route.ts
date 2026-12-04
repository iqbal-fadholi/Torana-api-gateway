import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, policyTemplates } from "@/db";
import { getActorFromRequest, handleDbError, recordAuditLog } from "@/lib/api-helpers";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, context: RouteContext) {
  const { actor, teamId } = getActorFromRequest(request);
  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [deleted] = await db
      .delete(policyTemplates)
      .where(eq(policyTemplates.id, id))
      .returning();
    if (!deleted) {
      return NextResponse.json(
        { error: "Policy template not found" },
        { status: 404 }
      );
    }

    await recordAuditLog({
      actor,
      teamId,
      action: "DELETE_POLICY_TEMPLATE",
      resourceType: "policy_template",
      resourceId: id,
    });

    return NextResponse.json({ data: deleted });
  } catch (err) {
    return handleDbError(err);
  }
}
