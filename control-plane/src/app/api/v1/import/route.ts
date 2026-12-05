import { NextResponse } from "next/server";
import { handleDbError } from "@/lib/api-helpers";
import { importGitOpsBundle } from "@/lib/gitops";
import { isSecuritySensitivePolicy, requirePrivilege } from "@/lib/rbac";

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, [
    "MANAGE_APIS",
    "MANAGE_POLICIES",
    "MANAGE_SECURITY",
  ]);
  if (!auth.ok) return auth.response;

  const contentType = request.headers.get("content-type") ?? "";
  let rawInput: unknown;
  try {
    if (contentType.includes("application/json")) {
      rawInput = (await request.json()) as unknown;
    } else {
      rawInput = await request.text();
    }
  } catch {
    return NextResponse.json(
      { error: "Invalid request body for GitOps import" },
      { status: 400 }
    );
  }

  // Enforce MANAGE_SECURITY if bundle touches aliases with plaintext values or Stage 1 Threat Protection
  const strRepr = typeof rawInput === "string" ? rawInput : JSON.stringify(rawInput);
  if (
    (strRepr.includes("THREAT_PROTECTION") || strRepr.includes("aliases")) &&
    typeof rawInput === "object" &&
    rawInput !== null
  ) {
    const obj = rawInput as Record<string, unknown>;
    const policiesArr = Array.isArray(obj.policies) ? obj.policies : [];
    const hasStage1 = policiesArr.some(
      (p) =>
        typeof p === "object" &&
        p !== null &&
        isSecuritySensitivePolicy(p as { stage?: number; policyType?: string })
    );
    const hasAliasValues =
      Array.isArray(obj.aliases) &&
      obj.aliases.some(
        (a) =>
          typeof a === "object" &&
          a !== null &&
          typeof (a as { value?: unknown }).value === "string"
      );
    if (hasStage1 || hasAliasValues) {
      const secAuth = await requirePrivilege(request, "MANAGE_SECURITY");
      if (!secAuth.ok) return secAuth.response;
    }
  }

  try {
    const result = await importGitOpsBundle({
      rawInput,
      actor: auth.actor,
      teamId: auth.teamId,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: "Invalid GitOps bundle", details: result.errors },
        { status: 400 }
      );
    }
    return NextResponse.json({ summary: result.summary }, { status: 200 });
  } catch (err) {
    return handleDbError(err);
  }
}
