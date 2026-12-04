import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { aliases, ensureDatabaseSchema, getDb } from "@/db";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { decryptAliasValue, encryptAliasValue } from "@/lib/crypto";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { createAliasSchema } from "@/lib/validation";

function presentAlias(row: typeof aliases.$inferSelect) {
  return {
    id: row.id,
    env: row.env,
    name: row.name,
    isSecret: row.isSecret,
    value: row.isSecret ? "********" : decryptAliasValue(row.valueEncrypted),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const { searchParams } = new URL(request.url);
    const env = searchParams.get("env");

    const rows = env
      ? await db
          .select()
          .from(aliases)
          .where(eq(aliases.env, env))
          .orderBy(desc(aliases.createdAt))
      : await db.select().from(aliases).orderBy(desc(aliases.createdAt));

    return NextResponse.json({ data: rows.map(presentAlias) });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, createAliasSchema);
  if (!parsed.ok) return parsed.response;

  const id = parsed.data.id ?? newId("al");

  try {
    await ensureDatabaseSchema();
    const db = getDb();
    const [created] = await db
      .insert(aliases)
      .values({
        id,
        env: parsed.data.env,
        name: parsed.data.name,
        valueEncrypted: encryptAliasValue(parsed.data.value),
        isSecret: parsed.data.isSecret,
      })
      .returning();

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "CREATE_ALIAS",
      resourceType: "alias",
      resourceId: created.id,
      details: { env: created.env, name: created.name, isSecret: created.isSecret },
    });

    return NextResponse.json({ data: presentAlias(created) }, { status: 201 });
  } catch (err) {
    return handleDbError(err);
  }
}
