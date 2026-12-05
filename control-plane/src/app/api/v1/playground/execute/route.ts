import { NextResponse } from "next/server";
import { parseJsonBody } from "@/lib/api-helpers";
import { ALL_FUNCTIONAL_PRIVILEGES, requirePrivilege } from "@/lib/rbac";
import { executePlaygroundSchema } from "@/lib/validation";

const DEFAULT_GATEWAY_PUBLIC_URL = "http://127.0.0.1:8080";

export async function POST(request: Request) {
  const auth = await requirePrivilege(request, ALL_FUNCTIONAL_PRIVILEGES);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, executePlaygroundSchema);
  if (!parsed.ok) return parsed.response;

  const baseRaw =
    parsed.data.targetUrl ??
    process.env.GATEWAY_PUBLIC_URL ??
    DEFAULT_GATEWAY_PUBLIC_URL;

  let baseUrl: URL;
  try {
    baseUrl = new URL(baseRaw);
    if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
      return NextResponse.json(
        { error: "Only http:// and https:// gateway targets are supported" },
        { status: 400 }
      );
    }
  } catch {
    return NextResponse.json(
      { error: "Invalid gateway targetUrl" },
      { status: 400 }
    );
  }

  const normalizedPath = parsed.data.path.startsWith("/")
    ? parsed.data.path
    : `/${parsed.data.path}`;
  const fullUrl = new URL(normalizedPath, baseUrl).toString();

  const outgoingHeaders: Record<string, string> = {};
  if (parsed.data.headers) {
    for (const [k, v] of Object.entries(parsed.data.headers)) {
      if (k.trim().length > 0) {
        outgoingHeaders[k.trim()] = v;
      }
    }
  }
  const hasHeader = (targetKey: string) =>
    Object.keys(outgoingHeaders).some(
      (k) => k.toLowerCase() === targetKey.toLowerCase()
    );

  if (parsed.data.apiKey && parsed.data.apiKey.trim().length > 0 && !hasHeader("x-api-key")) {
    outgoingHeaders["X-API-Key"] = parsed.data.apiKey.trim();
  }
  if (
    parsed.data.bearerToken &&
    parsed.data.bearerToken.trim().length > 0 &&
    !hasHeader("authorization")
  ) {
    const rawToken = parsed.data.bearerToken.trim();
    outgoingHeaders["Authorization"] = rawToken.toLowerCase().startsWith("bearer ")
      ? rawToken
      : `Bearer ${rawToken}`;
  }

  const method = parsed.data.method.toUpperCase();
  const canHaveBody = method !== "GET" && method !== "HEAD";
  const bodyPayload =
    canHaveBody && parsed.data.body !== undefined && parsed.data.body.length > 0
      ? parsed.data.body
      : undefined;

  if (bodyPayload !== undefined && !hasHeader("content-type")) {
    outgoingHeaders["Content-Type"] = "application/json";
  }

  const startedAt = performance.now();
  try {
    const res = await fetch(fullUrl, {
      method,
      headers: outgoingHeaders,
      body: bodyPayload,
      signal: AbortSignal.timeout(parsed.data.timeoutMs ?? 10000),
    });
    const rawBody = await res.text();
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;

    const respHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      respHeaders[key] = value;
    });

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      parsedJson = undefined;
    }

    return NextResponse.json({
      targetUrl: fullUrl,
      method,
      status: res.status,
      statusText: res.statusText,
      latencyMs,
      headers: respHeaders,
      gatewayMeta: {
        requestId: res.headers.get("x-request-id"),
        cacheStatus: res.headers.get("x-cache"),
        rateLimitRemaining: res.headers.get("x-ratelimit-remaining"),
        contentType: res.headers.get("content-type"),
      },
      body: rawBody,
      ...(parsedJson !== undefined ? { parsedJson } : {}),
    });
  } catch (err) {
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to reach Data Plane",
        targetUrl: fullUrl,
        latencyMs,
      },
      { status: 502 }
    );
  }
}
