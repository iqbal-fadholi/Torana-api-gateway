import { NextResponse } from "next/server";
import { isSetupRequired } from "@/lib/user-auth";

async function probeDataPlaneStatus(): Promise<"ONLINE" | "OFFLINE"> {
  const adminUrl = (
    process.env.GATEWAY_ADMIN_URL?.trim() || "http://127.0.0.1:9090"
  ).replace(/\/$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`${adminUrl}/health`, {
      cache: "no-store",
      signal: controller.signal,
    });
    return res.ok ? "ONLINE" : "OFFLINE";
  } catch {
    return "OFFLINE";
  } finally {
    clearTimeout(timer);
  }
}

export async function GET() {
  try {
    const [setupRequired, gatewayStatus] = await Promise.all([
      isSetupRequired(),
      probeDataPlaneStatus(),
    ]);
    return NextResponse.json({
      controlPlaneOk: true,
      setupRequired,
      gatewayStatus,
    });
  } catch (err) {
    console.error("[control-plane] auth status probe failed:", err);
    return NextResponse.json(
      {
        controlPlaneOk: false,
        setupRequired: false,
        gatewayStatus: "OFFLINE",
        error: "Control Plane database unavailable",
      },
      { status: 503 }
    );
  }
}
