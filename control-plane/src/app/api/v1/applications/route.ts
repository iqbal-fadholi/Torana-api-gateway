import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { applications, ensureDatabaseSchema, getDb } from "@/db";
import {
  getActorFromRequest,
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { generateApiKey, hashApiKey } from "@/lib/crypto";
import { createApplicationSchema } from "@/lib/validation";

export async function GET() {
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
  const parsed = await parseJsonBody(request, createApplicationSchema);
  if (!parsed.ok) return parsed.response;

  const { actor, teamId } = getActorFromRequest(request);
  const id = parsed.data.id ?? newId("app");
  const rawApiKey = parsed.data.apiKey ?? generateApiKey();
  const apiKeyHash = hashApiKey(rawApiKey);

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
        oauthClientId: parsed.data.oauthClientId ?? null,
        allowedIps: parsed.data.allowedIps,
        status: parsed.data.status,
      })
      .returning();

    await recordAuditLog({
      actor,
      teamId,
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
