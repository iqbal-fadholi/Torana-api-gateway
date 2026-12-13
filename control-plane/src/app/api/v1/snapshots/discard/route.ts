import { NextResponse } from "next/server";
import {
  DiscardPermissionError,
  discardDraftChangesFromDatabase,
  discardDraftItemFromDatabase,
  type AliasEnv,
  type DiscardDraftTarget,
} from "@/compiler";
import { handleDbError } from "@/lib/api-helpers";
import { requirePrivilege } from "@/lib/rbac";
import { discardDraftSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, [
    "MANAGE_POLICIES",
    "MANAGE_APIS",
    "MANAGE_SECURITY",
    "MANAGE_PLANS",
  ]);
  if (!auth.ok) return auth.response;

  let env: AliasEnv | undefined;
  let target: DiscardDraftTarget | undefined;

  const rawText = await request.text();
  if (rawText.trim().length > 0) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText) as unknown;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body for discard request" },
        { status: 400 }
      );
    }
    const validated = discardDraftSchema.safeParse(parsedJson);
    if (!validated.success) {
      return NextResponse.json(
        {
          error: "Validation failed",
          issues: validated.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 }
      );
    }
    env = validated.data.env;
    target = validated.data.target;
  }

  try {
    if (target) {
      if (
        target.kind === "ROUTE" &&
        !auth.privileges.has("MANAGE_POLICIES") &&
        !auth.privileges.has("MANAGE_APIS") &&
        !auth.privileges.has("MANAGE_SECURITY")
      ) {
        return NextResponse.json(
          {
            error:
              "Forbidden: discarding route changes requires MANAGE_POLICIES or MANAGE_APIS privilege",
          },
          { status: 403 }
        );
      }
      if (
        target.kind === "APPLICATION" &&
        !auth.privileges.has("MANAGE_APIS") &&
        !auth.privileges.has("MANAGE_PLANS") &&
        !auth.privileges.has("MANAGE_SECURITY")
      ) {
        return NextResponse.json(
          {
            error:
              "Forbidden: discarding consumer application changes requires MANAGE_APIS or MANAGE_PLANS privilege",
          },
          { status: 403 }
        );
      }

      const itemResult = await discardDraftItemFromDatabase({
        target,
        env,
        actor: auth.actor,
        teamId: auth.teamId,
        canManageSecurity: auth.privileges.has("MANAGE_SECURITY"),
      });
      return NextResponse.json(itemResult, { status: 200 });
    }

    const result = await discardDraftChangesFromDatabase({
      actor: auth.actor,
      teamId: auth.teamId,
      canManageSecurity: auth.privileges.has("MANAGE_SECURITY"),
    });
    if (!result) {
      return NextResponse.json(
        { error: "No published snapshot exists to revert draft changes to" },
        { status: 409 }
      );
    }
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof DiscardPermissionError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return handleDbError(err);
  }
}
