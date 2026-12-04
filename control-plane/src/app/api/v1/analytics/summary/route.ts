import { NextResponse } from "next/server";
import { fetchAnalyticsSummary } from "@/lib/analytics";
import { requirePrivilege } from "@/lib/rbac";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, "VIEW_ANALYTICS");
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const prefix = searchParams.get("prefix")?.trim() || "gw";
    const summary = await fetchAnalyticsSummary(prefix);
    return NextResponse.json({ data: summary });
  } catch (err) {
    console.error("[control-plane] Analytics summary error:", err);
    return NextResponse.json(
      { error: "Failed to load analytics summary" },
      { status: 500 }
    );
  }
}
