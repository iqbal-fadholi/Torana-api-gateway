import { NextResponse } from "next/server";
import { z } from "zod";
import { rollbackSnapshotFromDatabase } from "@/compiler";
import { handleDbError } from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";

const rollbackBodySchema = z.object({
  publishedBy: z.string().trim().min(1).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ version: string }> }
) {
  const auth = await requirePrivilege(request, [
    "MANAGE_POLICIES",
    "MANAGE_APIS",
    "MANAGE_SECURITY",
    "MANAGE_PLANS",
  ]);
  if (!auth.ok) return auth.response;

  const { version: rawVersion } = await context.params;
  const targetVersion = Number(rawVersion);
  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    return NextResponse.json(
      { error: "Invalid snapshot version parameter" },
      { status: 400 }
    );
  }

  let publishedBy = auth.actor;
  const text = await request.text();
  if (text.trim().length > 0) {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(text) as unknown;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body for snapshot rollback" },
        { status: 400 }
      );
    }
    const parsedBody = rollbackBodySchema.safeParse(rawJson);
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          error: "Validation failed",
          issues: parsedBody.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 }
      );
    }
    if (parsedBody.data.publishedBy) {
      publishedBy = parsedBody.data.publishedBy;
    }
  }

  try {
    const result = await rollbackSnapshotFromDatabase({
      targetVersion,
      publishedBy,
      actor: auth.actor,
      teamId: auth.teamId,
    });
    if (!result) {
      return NextResponse.json(
        { error: `Snapshot v${targetVersion} not found` },
        { status: 404 }
      );
    }
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleDbError(err);
  }
}
