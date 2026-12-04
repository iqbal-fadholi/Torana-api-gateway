import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { applications, ensureDatabaseSchema, getDb } from "@/db";
import {
  handleDbError,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { generateApiKey, hashApiKey } from "@/lib/crypto";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { updateApplicationSchema } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [row] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, id));
    if (!row) {
      return NextResponse.json(
        { error: "Application not found" },
        { status: 404 }
      );
    }
    return NextResponse.json({ data: row });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, ["MANAGE_APIS", "MANAGE_SECURITY"]);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, updateApplicationSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();

    let rotatedKey: string | undefined;
    const updateValues: Partial<typeof applications.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (parsed.data.name !== undefined) updateValues.name = parsed.data.name;
    if (parsed.data.ownerTeamId !== undefined) {
      updateValues.ownerTeamId = parsed.data.ownerTeamId;
    }
    if (parsed.data.oauthClientId !== undefined) {
      updateValues.oauthClientId = parsed.data.oauthClientId;
    }
    if (parsed.data.allowedIps !== undefined) {
      updateValues.allowedIps = parsed.data.allowedIps;
    }
    if (parsed.data.status !== undefined) updateValues.status = parsed.data.status;
    if (parsed.data.rotateApiKey) {
      rotatedKey = generateApiKey();
      updateValues.apiKeyHash = hashApiKey(rotatedKey);
    }

    const [updated] = await db
      .update(applications)
      .set(updateValues)
      .where(eq(applications.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json(
        { error: "Application not found" },
        { status: 404 }
      );
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "UPDATE_APPLICATION",
      resourceType: "application",
      resourceId: updated.id,
      details: { rotatedApiKey: Boolean(rotatedKey), status: updated.status },
    });

    return NextResponse.json({
      data: rotatedKey ? { ...updated, apiKey: rotatedKey } : updated,
    });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requirePrivilege(request, ["MANAGE_APIS", "MANAGE_SECURITY"]);
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    await ensureDatabaseSchema();
    const db = getDb();
    const [deleted] = await db
      .delete(applications)
      .where(eq(applications.id, id))
      .returning();
    if (!deleted) {
      return NextResponse.json(
        { error: "Application not found" },
        { status: 404 }
      );
    }

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "DELETE_APPLICATION",
      resourceType: "application",
      resourceId: id,
    });

    return NextResponse.json({ data: deleted });
  } catch (err) {
    return handleDbError(err);
  }
}
