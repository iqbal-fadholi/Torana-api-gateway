import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apis, ensureDatabaseSchema, getDb } from "@/db";
import {
  getActorFromRequest,
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { createApiSchema } from "@/lib/validation";

export async function GET() {
  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const rows = await db.select().from(apis).orderBy(desc(apis.createdAt));
    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, createApiSchema);
  if (!parsed.ok) return parsed.response;

  const { actor, teamId } = getActorFromRequest(request);
  const id = parsed.data.id ?? newId("api");

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const [created] = await db
      .insert(apis)
      .values({
        id,
        name: parsed.data.name,
        slug: parsed.data.slug,
        version: parsed.data.version,
        protocol: parsed.data.protocol,
        basePath: parsed.data.basePath,
        status: parsed.data.status,
        openapiSpecJson: parsed.data.openapiSpecJson ?? null,
        tags: parsed.data.tags,
      })
      .returning();

    await recordAuditLog({
      actor,
      teamId,
      action: "CREATE_API",
      resourceType: "api",
      resourceId: created.id,
      details: { slug: created.slug, version: created.version },
    });

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    return handleDbError(err);
  }
}
