import { NextResponse } from "next/server";
import { ingestAnalyticsEvents } from "@/lib/analytics";
import { parseJsonBody } from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";
import { ingestAnalyticsSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, ["VIEW_ANALYTICS", "MANAGE_APIS"]);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, ingestAnalyticsSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const nowMs = Date.now();
    const normalized = parsed.data.events.map((ev) => ({
      api_id: ev.api_id,
      route_id: ev.route_id ?? "rt_custom",
      consumer_id: ev.consumer_id ?? "anonymous",
      method: ev.method ?? "GET",
      path: ev.path ?? "/",
      status: ev.status,
      latency_ms: ev.latency_ms,
      timestamp_ms: ev.timestamp_ms ?? nowMs,
    }));

    const ingested = await ingestAnalyticsEvents(normalized, parsed.data.prefix ?? "gw");
    return NextResponse.json({ ingested }, { status: 201 });
  } catch (err) {
    console.error("[control-plane] Analytics ingest error:", err);
    return NextResponse.json(
      { error: "Failed to ingest analytics events" },
      { status: 500 }
    );
  }
}
