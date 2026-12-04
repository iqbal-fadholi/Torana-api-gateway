import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, policyTemplates } from "@/db";
import { handleDbError, recordAuditLog } from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, ["MANAGE_POLICIES", "MANAGE_SECURITY"]);
  if (!auth.ok) return auth.response;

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
      actor: auth.actor,
      teamId: auth.teamId,
      action: "DELETE_POLICY_TEMPLATE",
      resourceType: "policy_template",
      resourceId: id,
    });

    return NextResponse.json({ data: deleted });
  } catch (err) {
    return handleDbError(err);
  }
}
