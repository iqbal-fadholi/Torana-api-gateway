"use client";

import { useState } from "react";
import HelpTooltip from "./HelpTooltip";
import { DEFAULT_UPSTREAM_URL, type ApiRecord, type DesignerTarget, type RouteRecord } from "./types";

const SAMPLE_OPENAPI = JSON.stringify(
  {
    openapi: "3.0.3",
    info: { title: "Orders Service", version: "1.0.0" },
    servers: [{ url: `${DEFAULT_UPSTREAM_URL}/orders` }],
    paths: {
      "/": {
        get: { summary: "List orders" },
        post: { summary: "Create order" },
      },
      "/{id}": {
        get: { summary: "Get order detail" },
        post: { summary: "Update order" },
      },
    },
  },
  null,
  2
);

interface ApisViewProps {
  apis: ApiRecord[];
  routes: RouteRecord[];
  selectedApiId: string;
  guidedMode?: boolean;
  busy: boolean;
  onSelectApi: (apiId: string) => void;
  onCreateApi: (input: { name: string; slug: string; basePath: string }) => Promise<void>;
  onDeleteApi: (apiId: string) => Promise<void>;
  onImportOpenApi: (input: { specText: string; upstreamUrl: string }) => Promise<void>;
  onCreateRoute: (input: { apiId: string; method: string; pathPattern: string }) => Promise<void>;
  onToggleRouteMock: (route: RouteRecord) => Promise<void>;
  onDeleteRoute: (routeId: string) => Promise<void>;
  onOpenPolicyDesigner: (target: DesignerTarget) => void;
  onOpenPlayground?: (route: RouteRecord) => void;
  onResyncOpenApi?: (input: {
    apiId: string;
    specText: string;
    pruneRemovedRoutes: boolean;
  }) => Promise<void>;
  onExportGitOps?: (format: "json" | "yaml") => Promise<string | null>;
  onImportGitOps?: (bundleText: string) => Promise<void>;
}

export default function ApisView({
  apis,
  routes,
  selectedApiId,
  guidedMode = true,
  busy,
  onSelectApi,
  onCreateApi,
  onDeleteApi,
  onImportOpenApi,
  onCreateRoute,
  onToggleRouteMock,
  onDeleteRoute,
  onOpenPolicyDesigner,
  onOpenPlayground,
  onResyncOpenApi,
  onExportGitOps,
  onImportGitOps,
}: ApisViewProps) {
  const [mode, setMode] = useState<"registry" | "openapi" | "gitops">("registry");
  const [apiName, setApiName] = useState("");
  const [apiSlug, setApiSlug] = useState("");
  const [apiBasePath, setApiBasePath] = useState("/v1/orders");
  const [routeMethod, setRouteMethod] = useState("GET");
  const [routePath, setRoutePath] = useState("/v1/orders");
  const [openApiText, setOpenApiText] = useState(SAMPLE_OPENAPI);
  const [openApiUpstream, setOpenApiUpstream] = useState(DEFAULT_UPSTREAM_URL);
  const [resyncPrune, setResyncPrune] = useState(false);
  const [gitopsFormat, setGitopsFormat] = useState<"yaml" | "json">("yaml");
  const [gitopsBundleText, setGitopsBundleText] = useState("");

  const activeApi = apis.find((a) => a.id === selectedApiId) ?? apis[0] ?? null;
  const apiRoutes = activeApi ? routes.filter((r) => r.apiId === activeApi.id) : [];

  return (
    <div className="gw-page">
      <div className="gw-page-header">
        <div>
          <h1>API Registry & Routes</h1>
          <p>Register REST/GraphQL/WebSocket APIs, import OpenAPI 3.0 specs, and configure routes.</p>
        </div>
        <div className="gw-subtabs" style={{ marginBottom: 0 }}>
          <button
            type="button"
            className={`gw-subtab ${mode === "registry" ? "active" : ""}`}
            onClick={() => setMode("registry")}
          >
            API Registry ({apis.length})
          </button>
          <button
            type="button"
            className={`gw-subtab ${mode === "openapi" ? "active" : ""}`}
            onClick={() => setMode("openapi")}
          >
            OpenAPI Import / Re-Sync
          </button>
          <button
            type="button"
            className={`gw-subtab ${mode === "gitops" ? "active" : ""}`}
            onClick={() => setMode("gitops")}
          >
            GitOps Bundle
          </button>
        </div>
      </div>

      {mode === "gitops" ? (
        <section className="gw-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
            <div>
              <h2 className="gw-card-title" style={{ marginBottom: "2px" }}>Declarative GitOps Export &amp; Import</h2>
              <p className="gw-field-hint" style={{ margin: 0 }}>
                Export/import APIs, routes, policies, templates, and alias skeletons (secret alias values stay hidden as <code>null</code>).
              </p>
            </div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <select
                aria-label="GitOps Format"
                className="gw-select"
                style={{ width: "96px" }}
                value={gitopsFormat}
                onChange={(e) => setGitopsFormat(e.target.value as "yaml" | "json")}
              >
                <option value="yaml">YAML</option>
                <option value="json">JSON</option>
              </select>
              {onExportGitOps && (
                <button
                  type="button"
                  className="gw-btn"
                  disabled={busy}
                  onClick={async () => {
                    const out = await onExportGitOps(gitopsFormat);
                    if (out !== null) setGitopsBundleText(out);
                  }}
                >
                  Export Bundle
                </button>
              )}
            </div>
          </div>

          <div className="gw-field">
            <label>Bundle Payload (JSON or YAML)</label>
            <textarea
              className="gw-textarea"
              style={{ minHeight: "280px" }}
              value={gitopsBundleText}
              onChange={(e) => setGitopsBundleText(e.target.value)}
              placeholder="Click Export Bundle or paste a YAML/JSON bundle to import..."
            />
          </div>

          {onImportGitOps && (
            <button
              type="button"
              className="gw-btn primary"
              disabled={busy || gitopsBundleText.trim().length === 0}
              onClick={async () => {
                await onImportGitOps(gitopsBundleText);
                setMode("registry");
              }}
            >
              Import GitOps Bundle
            </button>
          )}
        </section>
      ) : mode === "openapi" ? (
        <section className="gw-card">
          <h2 className="gw-card-title">Import or Re-Sync OpenAPI 3.0 Specification</h2>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await onImportOpenApi({ specText: openApiText, upstreamUrl: openApiUpstream });
              setMode("registry");
            }}
          >
            <div className="gw-field">
              <label className="gw-label-with-help">
                Upstream Origin / Alias
                <HelpTooltip fieldKey="alias_syntax" guidedMode={guidedMode} />
              </label>
              <input
                className="gw-input"
                value={openApiUpstream}
                onChange={(e) => setOpenApiUpstream(e.target.value)}
                placeholder={`${DEFAULT_UPSTREAM_URL} or \${alias.BACKEND_URL}`}
              />
            </div>
            <div className="gw-field">
              <label>OpenAPI 3.0 JSON or YAML</label>
              <textarea
                className="gw-textarea"
                style={{ minHeight: "260px" }}
                value={openApiText}
                onChange={(e) => setOpenApiText(e.target.value)}
              />
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
              <button type="submit" className="gw-btn primary" disabled={busy}>
                Import New OpenAPI 3.0 API
              </button>
              {activeApi && onResyncOpenApi && (
                <>
                  <button
                    type="button"
                    className="gw-btn"
                    disabled={busy}
                    onClick={async () => {
                      await onResyncOpenApi({
                        apiId: activeApi.id,
                        specText: openApiText,
                        pruneRemovedRoutes: resyncPrune,
                      });
                      setMode("registry");
                    }}
                  >
                    Re-Sync Routes for &quot;{activeApi.name}&quot; (Preserve Policies)
                  </button>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12.5px" }}>
                    <input
                      type="checkbox"
                      checked={resyncPrune}
                      onChange={(e) => setResyncPrune(e.target.checked)}
                    />
                    Prune removed routes
                  </label>
                </>
              )}
            </div>
          </form>
        </section>
      ) : (
        <div className="gw-grid-2">
          <section className="gw-card">
            <h2 className="gw-card-title">Registered APIs</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await onCreateApi({ name: apiName, slug: apiSlug, basePath: apiBasePath });
                setApiName("");
                setApiSlug("");
              }}
              style={{ marginBottom: "16px", paddingBottom: "16px", borderBottom: "1px solid var(--border)" }}
            >
              <div className="gw-grid-2" style={{ gap: "10px" }}>
                <div className="gw-field">
                  <label>API Name</label>
                  <input
                    className="gw-input"
                    placeholder="Orders Service"
                    value={apiName}
                    onChange={(e) => setApiName(e.target.value)}
                    required
                  />
                </div>
                <div className="gw-field">
                  <label>Slug</label>
                  <input
                    className="gw-input"
                    placeholder="orders-service"
                    value={apiSlug}
                    onChange={(e) => setApiSlug(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div className="gw-field">
                <label className="gw-label-with-help">
                  Base Path
                  <HelpTooltip fieldKey="api_base_path" guidedMode={guidedMode} />
                </label>
                <input
                  className="gw-input"
                  value={apiBasePath}
                  onChange={(e) => setApiBasePath(e.target.value)}
                  required
                />
              </div>
              <button type="submit" className="gw-btn dark" disabled={busy}>
                + Register API
              </button>
            </form>

            {apis.length === 0 ? (
              <div className="gw-empty">No APIs registered yet. Create one above or import OpenAPI 3.0.</div>
            ) : (
              <div className="gw-table-wrap">
                <table className="gw-table">
                  <thead>
                    <tr>
                      <th>API</th>
                      <th>Base Path</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {apis.map((api) => (
                      <tr
                        key={api.id}
                        className={`clickable ${activeApi?.id === api.id ? "selected" : ""}`}
                        onClick={() => onSelectApi(api.id)}
                      >
                        <td>
                          <strong>{api.name}</strong>
                          <div className="gw-mono" style={{ color: "var(--text-muted)" }}>
                            {api.slug} · {api.version}
                          </div>
                        </td>
                        <td className="gw-mono">{api.basePath}</td>
                        <td>
                          <span className="gw-badge ok">{api.status}</span>
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div style={{ display: "flex", gap: "6px" }}>
                            <button
                              type="button"
                              className="gw-btn sm"
                              onClick={() => onOpenPolicyDesigner({ kind: "API", apiId: api.id })}
                            >
                              Policies
                            </button>
                            <button
                              type="button"
                              className="gw-btn sm danger-outline"
                              disabled={busy}
                              onClick={() => void onDeleteApi(api.id)}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="gw-card">
            <h2 className="gw-card-title">
              <span>{activeApi ? `Routes · ${activeApi.name}` : "Routes"}</span>
              {activeApi && (
                <button
                  type="button"
                  className="gw-btn sm"
                  onClick={() => onOpenPolicyDesigner({ kind: "API", apiId: activeApi.id })}
                >
                  Open in Policy Designer →
                </button>
              )}
            </h2>

            {!activeApi ? (
              <div className="gw-empty">Select an API on the left to manage its routes.</div>
            ) : (
              <>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await onCreateRoute({
                      apiId: activeApi.id,
                      method: routeMethod,
                      pathPattern: routePath,
                    });
                  }}
                  style={{ display: "flex", gap: "8px", marginBottom: "14px" }}
                >
                  <select
                    className="gw-select"
                    style={{ width: "106px" }}
                    value={routeMethod}
                    onChange={(e) => setRouteMethod(e.target.value)}
                  >
                    {["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <input
                    className="gw-input"
                    value={routePath}
                    onChange={(e) => setRoutePath(e.target.value)}
                    placeholder="/v1/orders/{id}"
                    required
                  />
                  <button type="submit" className="gw-btn primary" disabled={busy}>
                    + Route
                  </button>
                </form>

                {apiRoutes.length === 0 ? (
                  <div className="gw-empty">No routes configured for {activeApi.name}.</div>
                ) : (
                  <div className="gw-table-wrap">
                    <table className="gw-table">
                      <thead>
                        <tr>
                          <th>Method</th>
                          <th>Path</th>
                          <th>Mock</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {apiRoutes.map((r) => (
                          <tr key={r.id}>
                            <td>
                              <span className={`gw-method-badge ${r.method}`}>{r.method}</span>
                            </td>
                            <td className="gw-mono">{r.pathPattern}</td>
                            <td>
                              <button
                                type="button"
                                className={`gw-switch ${r.mockEnabled ? "on" : ""}`}
                                aria-label={`Mock ${r.method} ${r.pathPattern}`}
                                disabled={busy}
                                onClick={() => void onToggleRouteMock(r)}
                              >
                                <span className="gw-switch-thumb" />
                              </button>
                            </td>
                            <td>
                              <div style={{ display: "flex", gap: "6px" }}>
                                {onOpenPlayground && (
                                  <button
                                    type="button"
                                    className="gw-btn sm"
                                    onClick={() => onOpenPlayground(r)}
                                  >
                                    Try It
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="gw-btn sm"
                                  onClick={() =>
                                    onOpenPolicyDesigner({ kind: "ROUTE", routeId: r.id })
                                  }
                                >
                                  Design Policies
                                </button>
                                <button
                                  type="button"
                                  className="gw-btn sm danger-outline"
                                  disabled={busy}
                                  onClick={() => void onDeleteRoute(r.id)}
                                >
                                  ×
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
