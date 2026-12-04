import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, policyTemplates } from "@/db";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import {
  ALL_FUNCTIONAL_PRIVILEGES,
  isSecuritySensitivePolicy,
  requirePrivilege,
} from "@/lib/rbac";
import { createPolicyTemplateSchema } from "@/lib/validation";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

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

  const hasSecurity = parsed.data.policiesJson.some((p) =>
    isSecuritySensitivePolicy({ stage: p.stage, policyType: p.policy_type })
  );
  const auth = await requirePrivilege(
    request,
    hasSecurity ? "MANAGE_SECURITY" : "MANAGE_POLICIES"
  );
  if (!auth.ok) return auth.response;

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
      actor: auth.actor,
      teamId: auth.teamId,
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
