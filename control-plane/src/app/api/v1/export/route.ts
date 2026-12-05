import { NextResponse } from "next/server";
import { handleDbError } from "@/lib/api-helpers";
import { exportGitOpsBundle } from "@/lib/gitops";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const rawFormat = (url.searchParams.get("format") ?? "json").toLowerCase();
  const format: "json" | "yaml" = rawFormat === "yaml" || rawFormat === "yml" ? "yaml" : "json";

  try {
    const { bundle, serialized } = await exportGitOpsBundle(format);
    if (format === "yaml") {
      return new NextResponse(serialized, {
        status: 200,
        headers: {
          "Content-Type": "application/yaml; charset=utf-8",
          "Content-Disposition": 'attachment; filename="gateway-bundle.yaml"',
        },
      });
    }
    return NextResponse.json(bundle);
  } catch (err) {
    return handleDbError(err);
  }
}
