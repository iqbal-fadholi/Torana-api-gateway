import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { compileFromDatabase, PolicyCompileError, type AliasEnv } from "@/compiler";
import { configSnapshots, ensureDatabaseSchema, getDb } from "@/db";
import { handleDbError } from "@/lib/api-helpers";
import { computeJsonLineDiff } from "@/lib/policy-designer-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";

const VALID_ENVS: Set<AliasEnv> = new Set(["DEV", "STAGING", "PROD"]);

function sanitizePayloadForDiff(payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return payload ?? null;
  const clone = { ...(payload as Record<string, unknown>) };
  delete clone.generated_at;
  delete clone.checksum;
  delete clone.version;
  return clone;
}

export async function GET(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  try {
    await ensureDatabaseSchema();
    const db = getDb();

    const url = new URL(request.url);
    const fromParam = url.searchParams.get("from");
    const toParam = url.searchParams.get("to") ?? "draft";
    const envRaw = (url.searchParams.get("env") ?? "DEV").toUpperCase() as AliasEnv;
    const env: AliasEnv = VALID_ENVS.has(envRaw) ? envRaw : "DEV";

    let fromLabel = "empty";
    let fromVersion: number | null = null;
    let fromPayload: unknown = null;

    if (fromParam !== null && fromParam.trim().length > 0) {
      const parsedFrom = Number(fromParam);
      if (!Number.isInteger(parsedFrom) || parsedFrom < 1) {
        return NextResponse.json(
          { error: "Invalid 'from' version query parameter" },
          { status: 400 }
        );
      }
      const rows = await db
        .select()
        .from(configSnapshots)
        .where(eq(configSnapshots.version, parsedFrom))
        .limit(1);
      if (!rows[0]) {
        return NextResponse.json(
          { error: `Snapshot v${parsedFrom} not found` },
          { status: 404 }
        );
      }
      fromVersion = rows[0].version;
      fromLabel = `v${rows[0].version}`;
      fromPayload = rows[0].payloadJson;
    } else {
      const latest = await db
        .select()
        .from(configSnapshots)
        .orderBy(desc(configSnapshots.version))
        .limit(1);
      if (latest[0]) {
        fromVersion = latest[0].version;
        fromLabel = `v${latest[0].version}`;
        fromPayload = latest[0].payloadJson;
      }
    }

    let toLabel = `draft (${env})`;
    let toVersion: number | null = null;
    let toPayload: unknown = null;

    if (toParam === "draft") {
      try {
        const compiled = await compileFromDatabase({ env });
        toVersion = compiled.version;
        toPayload = compiled;
      } catch (err) {
        if (err instanceof PolicyCompileError) {
          return NextResponse.json(
            { error: "Draft compilation failed", errors: err.errors },
            { status: 422 }
          );
        }
        throw err;
      }
    } else {
      const parsedTo = Number(toParam);
      if (!Number.isInteger(parsedTo) || parsedTo < 1) {
        return NextResponse.json(
          { error: "Invalid 'to' version query parameter (expected positive integer or 'draft')" },
          { status: 400 }
        );
      }
      const rows = await db
        .select()
        .from(configSnapshots)
        .where(eq(configSnapshots.version, parsedTo))
        .limit(1);
      if (!rows[0]) {
        return NextResponse.json(
          { error: `Snapshot v${parsedTo} not found` },
          { status: 404 }
        );
      }
      toVersion = rows[0].version;
      toLabel = `v${rows[0].version}`;
      toPayload = rows[0].payloadJson;
    }

    const diff = computeJsonLineDiff(
      sanitizePayloadForDiff(fromPayload),
      sanitizePayloadForDiff(toPayload)
    );

    return NextResponse.json({
      from: { label: fromLabel, version: fromVersion },
      to: { label: toLabel, version: toVersion },
      summary: {
        added: diff.added,
        removed: diff.removed,
        hasChanges: diff.hasChanges,
      },
      lines: diff.lines,
      fromPayload,
      toPayload,
    });
  } catch (err) {
    return handleDbError(err);
  }
}
