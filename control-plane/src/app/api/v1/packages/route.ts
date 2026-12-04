import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, packages } from "@/db";
import {
  getActorFromRequest,
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { createPackageSchema } from "@/lib/validation";

export async function GET() {
  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const rows = await db.select().from(packages).orderBy(desc(packages.createdAt));
    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  await ensureDatabaseSchema();
  const parsed = await parseJsonBody(request, createPackageSchema);
  if (!parsed.ok) return parsed.response;

  const { actor, teamId } = getActorFromRequest(request);
  const db = getDb();

  try {
    const id = parsed.data.id ?? newId("pkg");
    const [created] = await db
      .insert(packages)
      .values({
        id,
        name: parsed.data.name,
        description: parsed.data.description ?? "",
        apiIds: parsed.data.apiIds ?? [],
        status: parsed.data.status ?? "ACTIVE",
      })
      .returning();

    await recordAuditLog({
      actor,
      teamId,
      action: "CREATE_PACKAGE",
      resourceType: "package",
      resourceId: created.id,
      details: { name: created.name, apiIds: created.apiIds },
    });

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    return handleDbError(err);
  }
}
