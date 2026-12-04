import { NextResponse } from "next/server";
import { compileFromDatabase, PolicyCompileError } from "@/compiler";
import { parseJsonBody } from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";
import { publishSnapshotSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, ["MANAGE_POLICIES", "MANAGE_APIS", "MANAGE_SECURITY"]);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, publishSnapshotSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const snapshot = await compileFromDatabase({ env: parsed.data.env ?? "DEV" });
    return NextResponse.json({ valid: true, snapshot });
  } catch (err) {
    if (err instanceof PolicyCompileError) {
      return NextResponse.json(
        { valid: false, errors: err.errors },
        { status: 422 }
      );
    }
    console.error("[control-plane] Preview compile error:", err);
    return NextResponse.json(
      { error: "Internal compiler error" },
      { status: 500 }
    );
  }
}
