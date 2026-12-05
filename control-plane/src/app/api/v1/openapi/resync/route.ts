import { NextResponse } from "next/server";
import { handleDbError, parseJsonBody } from "@/lib/api-helpers";
import { resyncOpenApiApi } from "@/lib/gitops";
import { requirePrivilege } from "@/lib/rbac";
import { openApiResyncSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, "MANAGE_APIS");
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, openApiResyncSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await resyncOpenApiApi({
      apiId: parsed.data.apiId,
      spec: parsed.data.spec,
      basePath: parsed.data.basePath,
      upstreamUrl: parsed.data.upstreamUrl,
      pruneRemovedRoutes: parsed.data.pruneRemovedRoutes,
      actor: auth.actor,
      teamId: auth.teamId,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ data: result.data }, { status: 200 });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Invalid OpenAPI")) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return handleDbError(err);
  }
}
