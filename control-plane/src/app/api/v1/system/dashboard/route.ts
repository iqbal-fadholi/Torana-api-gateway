import { NextResponse } from "next/server";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { collectSystemHealth } from "@/lib/system-health";

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const adminUrl = searchParams.get("adminUrl")?.trim() || undefined;
    const summary = await collectSystemHealth(adminUrl);
    return NextResponse.json({ data: summary });
  } catch (err) {
    console.error("[control-plane] System dashboard probe error:", err);
    return NextResponse.json(
      { error: "Failed to collect system dashboard data" },
      { status: 500 }
    );
  }
}
