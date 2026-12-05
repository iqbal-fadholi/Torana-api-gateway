import { NextResponse } from "next/server";
import { fetchAnalyticsSummary } from "@/lib/analytics";
import { requirePrivilege } from "@/lib/rbac";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, "VIEW_ANALYTICS");
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const prefix = searchParams.get("prefix")?.trim() || "gw";
    const apiId = searchParams.get("apiId")?.trim() || undefined;
    const consumerId = searchParams.get("consumerId")?.trim() || undefined;
    const bucketSecondsRaw = searchParams.get("bucketSeconds");
    const bucketSeconds = bucketSecondsRaw ? Number(bucketSecondsRaw) : undefined;
    const summary = await fetchAnalyticsSummary(prefix, undefined, {
      apiId,
      consumerId,
      bucketSeconds:
        bucketSeconds && Number.isFinite(bucketSeconds) ? bucketSeconds : undefined,
    });
    return NextResponse.json({ data: summary });
  } catch (err) {
    console.error("[control-plane] Analytics summary error:", err);
    return NextResponse.json(
      { error: "Failed to load analytics summary" },
      { status: 500 }
    );
  }
}
