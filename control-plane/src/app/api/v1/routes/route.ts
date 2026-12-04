import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, routes } from "@/db";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { createRouteSchema } from "@/lib/validation";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const { searchParams } = new URL(request.url);
    const apiId = searchParams.get("apiId");

    const rows = apiId
      ? await db
          .select()
          .from(routes)
          .where(eq(routes.apiId, apiId))
          .orderBy(desc(routes.createdAt))
      : await db.select().from(routes).orderBy(desc(routes.createdAt));

    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, "MANAGE_APIS");
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, createRouteSchema);
  if (!parsed.ok) return parsed.response;

  const id = parsed.data.id ?? newId("rt");

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const [created] = await db
      .insert(routes)
      .values({
        id,
        apiId: parsed.data.apiId,
        method: parsed.data.method,
        pathPattern: parsed.data.pathPattern,
        mockEnabled: parsed.data.mockEnabled,
        mockResponseJson: parsed.data.mockResponseJson ?? null,
      })
      .returning();

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "CREATE_ROUTE",
      resourceType: "route",
      resourceId: created.id,
      details: {
        apiId: created.apiId,
        method: created.method,
        pathPattern: created.pathPattern,
      },
    });

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    return handleDbError(err);
  }
}
