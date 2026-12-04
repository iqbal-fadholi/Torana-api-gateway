import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, policies } from "@/db";
import {
  handleDbError,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import {
  ALL_FUNCTIONAL_PRIVILEGES,
  isSecuritySensitivePolicy,
  requirePrivilege,
} from "@/lib/rbac";
import { updatePolicySchema } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [row] = await db.select().from(policies).where(eq(policies.id, id));
    if (!row) {
      return NextResponse.json({ error: "Policy not found" }, { status: 404 });
    }
    return NextResponse.json({ data: row });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const parsed = await parseJsonBody(request, updatePolicySchema);
  if (!parsed.ok) return parsed.response;

  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [existing] = await db.select().from(policies).where(eq(policies.id, id));
    if (!existing) {
      return NextResponse.json({ error: "Policy not found" }, { status: 404 });
    }

    const requiresSecurity =
      isSecuritySensitivePolicy(existing) || isSecuritySensitivePolicy(parsed.data);
    const auth = await requirePrivilege(
      request,
      requiresSecurity ? "MANAGE_SECURITY" : "MANAGE_POLICIES"
    );
    if (!auth.ok) return auth.response;

    const [updated] = await db
      .update(policies)
      .set({
        ...parsed.data,
        updatedAt: new Date(),
      })
      .where(eq(policies.id, id))
      .returning();

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "UPDATE_POLICY",
      resourceType: "policy",
      resourceId: updated.id,
      details: parsed.data,
    });

    return NextResponse.json({ data: updated });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [existing] = await db.select().from(policies).where(eq(policies.id, id));
    if (!existing) {
      return NextResponse.json({ error: "Policy not found" }, { status: 404 });
    }

    const auth = await requirePrivilege(
      request,
      isSecuritySensitivePolicy(existing) ? "MANAGE_SECURITY" : "MANAGE_POLICIES"
    );
    if (!auth.ok) return auth.response;

    const [deleted] = await db
      .delete(policies)
      .where(eq(policies.id, id))
      .returning();

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "DELETE_POLICY",
      resourceType: "policy",
      resourceId: id,
    });

    return NextResponse.json({ data: deleted });
  } catch (err) {
    return handleDbError(err);
  }
}
