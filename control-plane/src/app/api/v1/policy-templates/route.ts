import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, policyTemplates } from "@/db";
import {
  getActorFromRequest,
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { createPolicyTemplateSchema } from "@/lib/validation";

export async function GET() {
  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const rows = await db
      .select()
      .from(policyTemplates)
      .orderBy(desc(policyTemplates.createdAt));
    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, createPolicyTemplateSchema);
  if (!parsed.ok) return parsed.response;

  const { actor, teamId } = getActorFromRequest(request);
  const id = parsed.data.id ?? newId("tpl");

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const [created] = await db
      .insert(policyTemplates)
      .values({
        id,
        name: parsed.data.name,
        description: parsed.data.description,
        policiesJson: parsed.data.policiesJson,
      })
      .returning();

    await recordAuditLog({
      actor,
      teamId,
      action: "CREATE_POLICY_TEMPLATE",
      resourceType: "policy_template",
      resourceId: created.id,
      details: { name: created.name },
    });

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    return handleDbError(err);
  }
}
