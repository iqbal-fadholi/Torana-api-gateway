import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { configSnapshots, ensureDatabaseSchema, getDb } from "@/db";
import { handleDbError } from "@/lib/api-helpers";

export async function GET(request: Request) {
  const configuredToken = process.env.INTERNAL_CONFIG_TOKEN?.trim();
  if (configuredToken) {
    const provided = request.headers.get("x-internal-token")?.trim();
    if (provided !== configuredToken) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const { searchParams } = new URL(request.url);
    const versionParam = searchParams.get("version");

    const rows = versionParam
      ? await db
          .select()
          .from(configSnapshots)
          .where(eq(configSnapshots.version, Number(versionParam)))
          .limit(1)
      : await db
          .select()
          .from(configSnapshots)
          .orderBy(desc(configSnapshots.version))
          .limit(1);

    const snapshot = rows[0];
    if (!snapshot) {
      return NextResponse.json(
        { error: "No config snapshot published" },
        { status: 404 }
      );
    }

    return NextResponse.json(snapshot.payloadJson);
  } catch (err) {
    return handleDbError(err);
  }
}
