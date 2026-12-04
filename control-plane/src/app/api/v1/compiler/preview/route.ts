import { NextResponse } from "next/server";
import { compileFromDatabase, PolicyCompileError } from "@/compiler";
import { parseJsonBody } from "@/lib/api-helpers";
import { publishSnapshotSchema } from "@/lib/validation";

export async function POST(request: Request) {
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
