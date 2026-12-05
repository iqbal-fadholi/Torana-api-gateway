import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { applications, ensureDatabaseSchema, getDb } from "@/db";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { generateApiKey, hashApiKey } from "@/lib/crypto";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { createApplicationSchema } from "@/lib/validation";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const rows = await db
      .select()
      .from(applications)
      .orderBy(desc(applications.createdAt));
    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, ["MANAGE_APIS", "MANAGE_SECURITY"]);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, createApplicationSchema);
  if (!parsed.ok) return parsed.response;

  const id = parsed.data.id ?? newId("app");
  const rawApiKey = parsed.data.apiKey ?? generateApiKey();
  const apiKeyHash = hashApiKey(rawApiKey);
  const nowIso = new Date().toISOString();
  const initialKeyEntry = {
    id: newId("key"),
    hash: apiKeyHash,
    createdAt: nowIso,
    expiresAt: null,
  };

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const [created] = await db
      .insert(applications)
      .values({
        id,
        name: parsed.data.name,
        ownerTeamId: parsed.data.ownerTeamId ?? null,
        apiKeyHash,
        apiKeyEntries: [initialKeyEntry],
        oauthClientId: parsed.data.oauthClientId ?? null,
        allowedIps: parsed.data.allowedIps,
        status: parsed.data.status,
      })
      .returning();

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "CREATE_APPLICATION",
      resourceType: "application",
      resourceId: created.id,
      details: { name: created.name },
    });

    return NextResponse.json(
      {
        data: {
          ...created,
          apiKey: rawApiKey,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return handleDbError(err);
  }
}
