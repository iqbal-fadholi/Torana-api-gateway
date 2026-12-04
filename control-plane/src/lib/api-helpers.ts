import crypto from "node:crypto";
import { NextResponse } from "next/server";
import type { ZodSchema } from "zod";
import { auditLogs, ensureDatabaseSchema, getDb } from "@/db";

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export async function parseJsonBody<T>(
  request: Request,
  schema: ZodSchema<T>
): Promise<
  | { ok: true; data: T }
  | { ok: false; response: NextResponse }
> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid JSON request body" },
        { status: 400 }
      ),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Validation failed",
          issues: parsed.error.issues,
        },
        { status: 400 }
      ),
    };
  }

  return { ok: true, data: parsed.data };
}

export async function recordAuditLog(params: {
  actor?: string;
  teamId?: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  details?: Record<string, unknown> | null;
}): Promise<void> {
  await ensureDatabaseSchema();
  const db = getDb();
  await db.insert(auditLogs).values({
    id: newId("aud"),
    actor: params.actor ?? "admin",
    teamId: params.teamId ?? null,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    detailsJson: params.details ?? null,
  });
}

export function getActorFromRequest(request: Request): {
  actor: string;
  teamId: string | null;
} {
  const actor = request.headers.get("x-actor-id")?.trim() || "admin";
  const teamId = request.headers.get("x-team-id")?.trim() || null;
  return { actor, teamId };
}

export function handleDbError(err: unknown): NextResponse {
  const pgCode =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code)
      : "";
  if (pgCode === "23505") {
    return NextResponse.json(
      { error: "Resource already exists (unique constraint violation)" },
      { status: 409 }
    );
  }
  if (pgCode === "23503") {
    return NextResponse.json(
      { error: "Referenced parent resource does not exist" },
      { status: 400 }
    );
  }
  console.error("[control-plane] DB error:", err);
  return NextResponse.json(
    { error: "Internal server error" },
    { status: 500 }
  );
}
