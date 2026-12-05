import { NextResponse } from "next/server";
import {
  PolicyCompileError,
  preflightPromoteEnvironment,
  publishSnapshotFromDatabase,
} from "@/compiler";
import { handleDbError, parseJsonBody, recordAuditLog } from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";
import { promoteSnapshotSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, [
    "MANAGE_POLICIES",
    "MANAGE_APIS",
    "MANAGE_SECURITY",
    "MANAGE_PLANS",
  ]);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, promoteSnapshotSchema);
  if (!parsed.ok) return parsed.response;

  const sourceEnv = parsed.data.sourceEnv ?? "DEV";
  const targetEnv = parsed.data.targetEnv;
  const action = parsed.data.action ?? "preflight";

  try {
    const preflight = await preflightPromoteEnvironment({
      sourceEnv,
      targetEnv,
    });

    if (action === "preflight") {
      return NextResponse.json({ preflight });
    }

    if (!preflight.ready) {
      return NextResponse.json(
        {
          error: `Pre-flight check failed for target environment ${targetEnv}`,
          preflight,
        },
        { status: 422 }
      );
    }

    const publishedBy = parsed.data.publishedBy ?? auth.actor;
    const result = await publishSnapshotFromDatabase({
      env: targetEnv,
      publishedBy,
      actor: auth.actor,
      teamId: auth.teamId,
    });

    await recordAuditLog({
      actor: auth.actor,
      teamId: auth.teamId,
      action: "PROMOTE_ENVIRONMENT",
      resourceType: "config_snapshot",
      resourceId: String(result.snapshot.version),
      details: {
        sourceEnv,
        targetEnv,
        requiredAliases: preflight.requiredAliases,
      },
    });

    return NextResponse.json({ preflight, ...result }, { status: 201 });
  } catch (err) {
    if (err instanceof PolicyCompileError) {
      return NextResponse.json(
        { error: "Policy compilation failed", errors: err.errors },
        { status: 422 }
      );
    }
    return handleDbError(err);
  }
}
