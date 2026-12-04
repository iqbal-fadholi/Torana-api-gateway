import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, packages } from "@/db";
import {
  handleDbError,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { updatePackageSchema } from "@/lib/validation";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const { id } = await context.params;
    const db = getDb();
    const [row] = await db.select().from(packages).where(eq(packages.id, id)).limit(1);
    if (!row) {
      return NextResponse.json({ error: "Package not found" }, { status: 404 });
    }
    return NextResponse.json({ data: row });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requirePrivilege(request, "MANAGE_PLANS");
  if (!auth.ok) return auth.response;

  await ensureDatabaseSchema();
  const { id } = await context.params;
  const parsed = await parseJsonBody(request, updatePackageSchema);
  if (!parsed.ok) return parsed.response;

  const db = getDb();

  try {
    const [updated] = await db
      .update(packages)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(packages.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "Package not found" }, { status: 404 });
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "UPDATE_PACKAGE",
      resourceType: "package",
      resourceId: updated.id,
      details: parsed.data,
    });

    return NextResponse.json({ data: updated });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requirePrivilege(request, "MANAGE_PLANS");
  if (!auth.ok) return auth.response;

  await ensureDatabaseSchema();
  const { id } = await context.params;
  const db = getDb();

  try {
    const [deleted] = await db
      .delete(packages)
      .where(eq(packages.id, id))
      .returning();

    if (!deleted) {
      return NextResponse.json({ error: "Package not found" }, { status: 404 });
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "DELETE_PACKAGE",
      resourceType: "package",
      resourceId: deleted.id,
      details: { name: deleted.name },
    });

    return NextResponse.json({ deleted: true, id: deleted.id });
  } catch (err) {
    return handleDbError(err);
  }
}
