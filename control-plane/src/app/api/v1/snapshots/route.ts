import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { configSnapshots, ensureDatabaseSchema, getDb } from "@/db";
import { handleDbError } from "@/lib/api-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const rows = await db
      .select({
        version: configSnapshots.version,
        checksumSha256: configSnapshots.checksumSha256,
        payloadJson: configSnapshots.payloadJson,
        publishedBy: configSnapshots.publishedBy,
        createdAt: configSnapshots.createdAt,
      })
      .from(configSnapshots)
      .orderBy(desc(configSnapshots.version))
      .limit(25);
    return NextResponse.json({ data: rows });
  } catch (err) {
    return handleDbError(err);
  }
}
