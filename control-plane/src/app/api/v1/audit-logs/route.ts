import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { auditLogs, ensureDatabaseSchema, getDb } from "@/db";
import { handleDbError } from "@/lib/api-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const rows = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(100);
    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}
