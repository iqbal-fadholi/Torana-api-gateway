import { NextResponse } from "next/server";
import { PolicyCompileError, publishSnapshotFromDatabase } from "@/compiler";
import { parseJsonBody } from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";
import { publishSnapshotSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, ["MANAGE_POLICIES", "MANAGE_APIS", "MANAGE_SECURITY", "MANAGE_PLANS"]);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, publishSnapshotSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await publishSnapshotFromDatabase({
      env: parsed.data.env ?? "DEV",
      publishedBy: parsed.data.publishedBy ?? auth.actor,
      actor: auth.actor,
      teamId: auth.teamId,
      releaseNote: parsed.data.releaseNote || undefined,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof PolicyCompileError) {
      return NextResponse.json(
        { error: "Policy compilation failed", errors: err.errors },
        { status: 422 }
      );
    }
    console.error("[control-plane] Publish error:", err);
    return NextResponse.json(
      { error: "Failed to publish snapshot" },
      { status: 500 }
    );
  }
}
