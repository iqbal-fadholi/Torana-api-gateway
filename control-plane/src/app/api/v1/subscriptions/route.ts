import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, subscriptions } from "@/db";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { createSubscriptionSchema } from "@/lib/validation";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const { searchParams } = new URL(request.url);
    const applicationId = searchParams.get("applicationId");
    const rows = applicationId
      ? await db
          .select()
          .from(subscriptions)
          .where(eq(subscriptions.applicationId, applicationId))
          .orderBy(desc(subscriptions.startedAt))
      : await db.select().from(subscriptions).orderBy(desc(subscriptions.startedAt));

    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, ["MANAGE_PLANS", "MANAGE_APIS"]);
  if (!auth.ok) return auth.response;

  await ensureDatabaseSchema();
  const parsed = await parseJsonBody(request, createSubscriptionSchema);
  if (!parsed.ok) return parsed.response;

  const db = getDb();

  try {
    const id = parsed.data.id ?? newId("sub");
    const [created] = await db
      .insert(subscriptions)
      .values({
        id,
        applicationId: parsed.data.applicationId,
        planId: parsed.data.planId,
        status: parsed.data.status ?? "ACTIVE",
      })
      .returning();

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "CREATE_SUBSCRIPTION",
      resourceType: "subscription",
      resourceId: created.id,
      details: {
        applicationId: created.applicationId,
        planId: created.planId,
        status: created.status,
      },
    });

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    return handleDbError(err);
  }
}
