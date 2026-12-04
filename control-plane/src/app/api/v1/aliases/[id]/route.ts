import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { aliases, ensureDatabaseSchema, getDb } from "@/db";
import {
  handleDbError,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { decryptAliasValue, encryptAliasValue } from "@/lib/crypto";
import { requirePrivilege } from "@/lib/rbac";
import { updateAliasSchema } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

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

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, updateAliasSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();

    const updateValues: Partial<typeof aliases.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (parsed.data.env !== undefined) updateValues.env = parsed.data.env;
    if (parsed.data.name !== undefined) updateValues.name = parsed.data.name;
    if (parsed.data.isSecret !== undefined) updateValues.isSecret = parsed.data.isSecret;
    if (parsed.data.value !== undefined) {
      updateValues.valueEncrypted = encryptAliasValue(parsed.data.value);
    }

    const [updated] = await db
      .update(aliases)
      .set(updateValues)
      .where(eq(aliases.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "Alias not found" }, { status: 404 });
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "UPDATE_ALIAS",
      resourceType: "alias",
      resourceId: updated.id,
      details: { env: updated.env, name: updated.name },
    });

    return NextResponse.json({ data: presentAlias(updated) });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, "MANAGE_SECURITY");
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [deleted] = await db
      .delete(aliases)
      .where(eq(aliases.id, id))
      .returning();
    if (!deleted) {
      return NextResponse.json({ error: "Alias not found" }, { status: 404 });
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "DELETE_ALIAS",
      resourceType: "alias",
      resourceId: id,
    });

    return NextResponse.json({ data: presentAlias(deleted) });
  } catch (err) {
    return handleDbError(err);
  }
}
