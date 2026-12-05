import { NextResponse } from "next/server";
import { rollbackSnapshotFromDatabase } from "@/compiler";
import { handleDbError } from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";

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
  try {
    const text = await request.text();
    if (text.trim().length > 0) {
      const body = JSON.parse(text) as { publishedBy?: unknown };
      if (typeof body.publishedBy === "string" && body.publishedBy.trim().length > 0) {
        publishedBy = body.publishedBy.trim();
      }
    }
  } catch {
    // Allow empty body on 1-click rollback POST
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
