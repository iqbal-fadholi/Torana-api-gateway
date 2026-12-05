import yaml from "yaml";
import { HttpMethod } from "@/compiler/types";

export interface ParsedOpenApiRoute {
  method: HttpMethod;
  pathPattern: string;
  summary: string;
}

export interface ParsedOpenApiSpec {
  title: string;
  version: string;
  slug: string;
  basePath: string;
  upstreamUrl: string | null;
  routes: ParsedOpenApiRoute[];
  rawSpec: Record<string, unknown>;
}

const SUPPORTED_METHODS = new Set<HttpMethod>([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "HEAD",
]);

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || "imported-api";
}

function normalizePathPattern(basePath: string, pathKey: string): string {
  const cleanBase =
    basePath === "/" ? "" : `/${basePath.replace(/^\/+|\/+$/g, "")}`;
  const cleanPath = pathKey.startsWith("/") ? pathKey : `/${pathKey}`;
  if (cleanBase && (cleanPath === cleanBase || cleanPath.startsWith(`${cleanBase}/`))) {
    return cleanPath;
  }
  const joined = `${cleanBase}${cleanPath === "/" && cleanBase ? "" : cleanPath}`;
  return joined.startsWith("/") ? joined : `/${joined}`;
}

function deriveBasePathFromServerUrl(serverUrl: string | undefined): string {
  if (!serverUrl) return "/";
  try {
    const parsed = new URL(serverUrl);
    return parsed.pathname && parsed.pathname !== "/"
      ? `/${parsed.pathname.replace(/^\/+|\/+$/g, "")}`
      : "/";
  } catch {
    if (serverUrl.startsWith("/")) {
      return `/${serverUrl.replace(/^\/+|\/+$/g, "")}`;
    }
    return "/";
  }
}

function extractUpstreamOrigin(serverUrl: string | undefined): string | null {
  if (!serverUrl) return null;
  if (serverUrl.includes("${alias.")) {
    return serverUrl;
  }
  try {
    const parsed = new URL(serverUrl);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

export function parseOpenApiSpec(
  rawInput: Record<string, unknown> | string,
  options?: { slug?: string; basePath?: string; upstreamUrl?: string }
): ParsedOpenApiSpec {
  let rawSpec: Record<string, unknown>;
  if (typeof rawInput === "string") {
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawInput) as unknown;
      } catch {
        parsed = yaml.parse(rawInput) as unknown;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("OpenAPI specification must be a JSON or YAML object");
      }
      rawSpec = parsed as Record<string, unknown>;
    } catch (err) {
      throw new Error(
        `Invalid OpenAPI 3.0 specification: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  } else {
    rawSpec = rawInput;
  }

  const openApiVersion =
    typeof rawSpec.openapi === "string" ? rawSpec.openapi.trim() : "";
  if (!openApiVersion.startsWith("3.")) {
    throw new Error(
      `Unsupported OpenAPI version "${openApiVersion || "missing"}"; expected OpenAPI 3.0.x`
    );
  }

  const info =
    rawSpec.info && typeof rawSpec.info === "object"
      ? (rawSpec.info as Record<string, unknown>)
      : {};
  const title =
    typeof info.title === "string" && info.title.trim().length > 0
      ? info.title.trim()
      : "Imported OpenAPI Service";
  const version =
    typeof info.version === "string" && info.version.trim().length > 0
      ? info.version.trim()
      : "v1";

  const servers = Array.isArray(rawSpec.servers) ? rawSpec.servers : [];
  const firstServer =
    servers[0] && typeof servers[0] === "object"
      ? (servers[0] as Record<string, unknown>)
      : undefined;
  const serverUrl =
    typeof firstServer?.url === "string" ? firstServer.url.trim() : undefined;

  const basePath =
    options?.basePath?.trim() || deriveBasePathFromServerUrl(serverUrl);
  const slug = options?.slug?.trim() || slugify(`${title}-${version}`);
  const upstreamUrl =
    options?.upstreamUrl?.trim() || extractUpstreamOrigin(serverUrl);

  const paths =
    rawSpec.paths && typeof rawSpec.paths === "object" && !Array.isArray(rawSpec.paths)
      ? (rawSpec.paths as Record<string, unknown>)
      : null;

  if (!paths || Object.keys(paths).length === 0) {
    throw new Error("OpenAPI specification must define at least one entry in 'paths'");
  }

  const routes: ParsedOpenApiRoute[] = [];
  for (const [pathKey, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== "object" || Array.isArray(pathItem)) {
      continue;
    }
    const operations = pathItem as Record<string, unknown>;
    for (const [methodKey, opValue] of Object.entries(operations)) {
      const upper = methodKey.toUpperCase() as HttpMethod;
      if (!SUPPORTED_METHODS.has(upper)) {
        continue;
      }
      const opObj =
        opValue && typeof opValue === "object"
          ? (opValue as Record<string, unknown>)
          : {};
      const summary =
        typeof opObj.summary === "string"
          ? opObj.summary
          : typeof opObj.operationId === "string"
            ? opObj.operationId
            : `${upper} ${pathKey}`;
      routes.push({
        method: upper,
        pathPattern: normalizePathPattern(basePath, pathKey),
        summary,
      });
    }
  }

  if (routes.length === 0) {
    throw new Error("OpenAPI 'paths' did not contain any supported HTTP operations");
  }

  return {
    title,
    version,
    slug,
    basePath: basePath.startsWith("/") ? basePath : `/${basePath}`,
    upstreamUrl,
    routes,
    rawSpec,
  };
}
