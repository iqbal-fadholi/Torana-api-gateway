import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, policies } from "@/db";
import {
  getActorFromRequest,
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { createPolicySchema } from "@/lib/validation";

export async function GET() {
  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const rows = await db.select().from(policies).orderBy(desc(policies.createdAt));
    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, createPolicySchema);
  if (!parsed.ok) return parsed.response;

  const { actor, teamId } = getActorFromRequest(request);
  const id = parsed.data.id ?? newId("pol");

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const [created] = await db
      .insert(policies)
      .values({
        id,
        scopeType: parsed.data.scopeType,
        scopeId: parsed.data.scopeId ?? null,
        stage: parsed.data.stage,
        policyType: parsed.data.policyType,
        configJson: parsed.data.configJson,
        enabled: parsed.data.enabled,
        priority: parsed.data.priority,
      })
      .returning();

    await recordAuditLog({
      actor,
      teamId,
      action: "CREATE_POLICY",
      resourceType: "policy",
      resourceId: created.id,
      details: {
        scopeType: created.scopeType,
        stage: created.stage,
        policyType: created.policyType,
      },
    });

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    return handleDbError(err);
  }
}
