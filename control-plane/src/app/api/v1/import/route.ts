import { NextResponse } from "next/server";
import { handleDbError } from "@/lib/api-helpers";
import { importGitOpsBundle, parseGitOpsBundleInput } from "@/lib/gitops";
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

  // Parse and validate JSON, YAML, or { bundle } wrapper uniformly before RBAC & DB writes
  let parsedBundle: ReturnType<typeof parseGitOpsBundleInput>;
  try {
    parsedBundle = parseGitOpsBundleInput(rawInput);
  } catch {
    return NextResponse.json(
      { error: "Malformed YAML or JSON GitOps bundle" },
      { status: 400 }
    );
  }
  if (!parsedBundle.ok) {
    return NextResponse.json(
      { error: "Invalid GitOps bundle", details: parsedBundle.errors },
      { status: 400 }
    );
  }

  // Enforce MANAGE_SECURITY uniformly across JSON, YAML, and wrapped { bundle } payloads
  const bundle = parsedBundle.bundle;
  const hasStage1Policy = bundle.policies.some((p) =>
    isSecuritySensitivePolicy({ stage: p.stage, policyType: p.policyType })
  );
  const hasSecurityTemplate = bundle.policyTemplates.some((tpl) =>
    tpl.policiesJson.some((item) =>
      isSecuritySensitivePolicy({ stage: item.stage, policyType: item.policy_type })
    )
  );
  const hasAliasValues = bundle.aliases.some((a) => typeof a.value === "string");

  if (hasStage1Policy || hasSecurityTemplate || hasAliasValues) {
    const secAuth = await requirePrivilege(request, "MANAGE_SECURITY");
    if (!secAuth.ok) return secAuth.response;
  }

  try {
    const result = await importGitOpsBundle({
      rawInput: bundle,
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
