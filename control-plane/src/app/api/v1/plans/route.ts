import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, plans } from "@/db";
import {
  getActorFromRequest,
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { createPlanSchema } from "@/lib/validation";

export async function GET(request: Request) {
  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const { searchParams } = new URL(request.url);
    const packageId = searchParams.get("packageId");
    const rows = packageId
      ? await db
          .select()
          .from(plans)
          .where(eq(plans.packageId, packageId))
          .orderBy(desc(plans.createdAt))
      : await db.select().from(plans).orderBy(desc(plans.createdAt));

    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  await ensureDatabaseSchema();
  const parsed = await parseJsonBody(request, createPlanSchema);
  if (!parsed.ok) return parsed.response;

  const { actor, teamId } = getActorFromRequest(request);
  const db = getDb();

  try {
    const id = parsed.data.id ?? newId("pln");
    const [created] = await db
      .insert(plans)
      .values({
        id,
        packageId: parsed.data.packageId,
        name: parsed.data.name,
        rateLimitRpm: parsed.data.rateLimitRpm,
        monthlyQuota: parsed.data.monthlyQuota,
        priceMonthlyCents: parsed.data.priceMonthlyCents ?? 0,
        status: parsed.data.status ?? "ACTIVE",
      })
      .returning();

    await recordAuditLog({
      actor,
      teamId,
      action: "CREATE_PLAN",
      resourceType: "plan",
      resourceId: created.id,
      details: {
        packageId: created.packageId,
        name: created.name,
        rateLimitRpm: created.rateLimitRpm,
        monthlyQuota: created.monthlyQuota,
      },
    });

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    return handleDbError(err);
  }
}
