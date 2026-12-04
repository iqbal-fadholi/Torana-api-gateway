import { NextResponse } from "next/server";
import { PolicyCompileError, publishSnapshotFromDatabase } from "@/compiler";
import { getActorFromRequest, parseJsonBody } from "@/lib/api-helpers";
import { publishSnapshotSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, publishSnapshotSchema);
  if (!parsed.ok) return parsed.response;

  const { actor, teamId } = getActorFromRequest(request);

  try {
    const result = await publishSnapshotFromDatabase({
      env: parsed.data.env ?? "DEV",
      publishedBy: parsed.data.publishedBy ?? "admin",
      actor,
      teamId,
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
