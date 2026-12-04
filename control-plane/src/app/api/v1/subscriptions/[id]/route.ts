import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, subscriptions } from "@/db";
import {
  handleDbError,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { updateSubscriptionSchema } from "@/lib/validation";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const { id } = await context.params;
    const db = getDb();
    const [row] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.id, id))
      .limit(1);
    if (!row) {
      return NextResponse.json({ error: "Subscription not found" }, { status: 404 });
    }
    return NextResponse.json({ data: row });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requirePrivilege(request, ["MANAGE_PLANS", "MANAGE_APIS"]);
  if (!auth.ok) return auth.response;

  await ensureDatabaseSchema();
  const { id } = await context.params;
  const parsed = await parseJsonBody(request, updateSubscriptionSchema);
  if (!parsed.ok) return parsed.response;

  const db = getDb();

  try {
    const [updated] = await db
      .update(subscriptions)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(subscriptions.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "Subscription not found" }, { status: 404 });
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "UPDATE_SUBSCRIPTION",
      resourceType: "subscription",
      resourceId: updated.id,
      details: parsed.data,
    });

    return NextResponse.json({ data: updated });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requirePrivilege(request, ["MANAGE_PLANS", "MANAGE_APIS"]);
  if (!auth.ok) return auth.response;

  await ensureDatabaseSchema();
  const { id } = await context.params;
  const db = getDb();

  try {
    const [deleted] = await db
      .delete(subscriptions)
      .where(eq(subscriptions.id, id))
      .returning();

    if (!deleted) {
      return NextResponse.json({ error: "Subscription not found" }, { status: 404 });
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "DELETE_SUBSCRIPTION",
      resourceType: "subscription",
      resourceId: deleted.id,
      details: { applicationId: deleted.applicationId, planId: deleted.planId },
    });

    return NextResponse.json({ deleted: true, id: deleted.id });
  } catch (err) {
    return handleDbError(err);
  }
}
