"use client";

import { useEffect, useState } from "react";
import { Play, Send, Terminal, X } from "lucide-react";
import type { ApplicationRecord, RouteRecord } from "./types";

export interface PlaygroundResult {
  targetUrl: string;
  method: string;
  status: number;
  statusText: string;
  latencyMs: number;
  headers: Record<string, string>;
  gatewayMeta: {
    requestId: string | null;
    cacheStatus: string | null;
    rateLimitRemaining: string | null;
    contentType: string | null;
  };
  body: string;
  parsedJson?: unknown;
}

interface TryItPlaygroundProps {
  open: boolean;
  routes: RouteRecord[];
  apps: ApplicationRecord[];
  initialRoute: RouteRecord | null;
  activeActor: string;
  onClose: () => void;
  onViewTraceInAnalytics?: (requestId?: string | null) => void;
}

export default function TryItPlayground({
  open,
  routes,
  apps,
  initialRoute,
  activeActor,
  onClose,
  onViewTraceInAnalytics,
}: TryItPlaygroundProps) {
  const [selectedRouteId, setSelectedRouteId] = useState<string>(initialRoute?.id ?? "");
  const [method, setMethod] = useState<string>(initialRoute?.method ?? "GET");
  const [path, setPath] = useState<string>(initialRoute?.pathPattern ?? "/");
  const [apiKey, setApiKey] = useState<string>("");
  const [bearerToken, setBearerToken] = useState<string>("");
  const [headersJson, setHeadersJson] = useState<string>("{}");
  const [bodyText, setBodyText] = useState<string>("");
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<PlaygroundResult | null>(null);

  useEffect(() => {
    if (initialRoute) {
      setSelectedRouteId(initialRoute.id);
      setMethod(initialRoute.method);
      setPath(initialRoute.pathPattern.replace(/\{([^}]+)\}/g, "1"));
    } else if (routes[0]) {
      setSelectedRouteId(routes[0].id);
      setMethod(routes[0].method);
      setPath(routes[0].pathPattern.replace(/\{([^}]+)\}/g, "1"));
    }
  }, [initialRoute, routes]);

  if (!open) return null;

  async function handleExecute(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setErrorMsg(null);

    try {
      const parsedHeaders: Record<string, string> = {};
      if (headersJson.trim().length > 0) {
        const raw = JSON.parse(headersJson) as Record<string, unknown>;
        for (const [k, v] of Object.entries(raw)) {
          parsedHeaders[k] = String(v);
        }
      }

      const res = await fetch("/api/v1/playground/execute", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": activeActor || "admin",
        },
        body: JSON.stringify({
          method,
          path,
          headers: parsedHeaders,
          apiKey: apiKey || undefined,
          bearerToken: bearerToken || undefined,
          body: bodyText.length > 0 ? bodyText : undefined,
        }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          typeof json.error === "string" ? json.error : `HTTP ${res.status}`
        );
      }
      setResult(json as unknown as PlaygroundResult);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className="gw-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Gateway Try It Playground"
    >
      <div className="gw-modal" style={{ maxWidth: "740px", maxHeight: "90vh", overflowY: "auto" }}>
        <div className="gw-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Terminal size={18} strokeWidth={2} aria-hidden="true" />
            <div>
              <h2>Built-in &quot;Try It&quot; Gateway Playground</h2>
              <p className="gw-field-hint">
                Send live requests to Rust Data Plane and inspect status, latency, and gateway headers.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="gw-icon-btn"
            onClick={onClose}
            aria-label="Close Playground"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleExecute(e)}>
          {routes.length > 0 && (
            <div className="gw-field">
              <label>Route Preset</label>
              <select
                className="gw-select"
                value={selectedRouteId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedRouteId(nextId);
                  const found = routes.find((r) => r.id === nextId);
                  if (found) {
                    setMethod(found.method);
                    setPath(found.pathPattern.replace(/\{([^}]+)\}/g, "1"));
                  }
                }}
              >
                {routes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.method} {r.pathPattern}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
            <select
              aria-label="HTTP Method"
              className="gw-select"
              style={{ width: "110px" }}
              value={method}
              onChange={(e) => setMethod(e.target.value)}
            >
              {["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <input
              aria-label="Request Path"
              className="gw-input gw-mono"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="/v1/orders/1?mode=fast"
              required
            />
            <button type="submit" className="gw-btn primary" disabled={sending}>
              {sending ? <Play size={14} aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}
              <span>{sending ? "Sending..." : "Send"}</span>
            </button>
          </div>

          <div className="gw-grid-2">
            <div className="gw-field">
              <label>
                API Key (<code>X-API-Key</code>)
                {apps.length > 0 ? ` · ${apps.length} consumer apps registered` : ""}
              </label>
              <input
                className="gw-input gw-mono"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="gw_live_..."
              />
            </div>
            <div className="gw-field">
              <label>
                Bearer Token / Mock JWT (<code>Authorization</code>)
              </label>
              <input
                className="gw-input gw-mono"
                value={bearerToken}
                onChange={(e) => setBearerToken(e.target.value)}
                placeholder="eyJhbGciOi..."
              />
            </div>
          </div>

          <div className="gw-grid-2">
            <div className="gw-field">
              <label>Custom Headers (JSON)</label>
              <textarea
                className="gw-textarea"
                style={{ minHeight: "80px" }}
                value={headersJson}
                onChange={(e) => setHeadersJson(e.target.value)}
              />
            </div>
            <div className="gw-field">
              <label>Request Body</label>
              <textarea
                className="gw-textarea"
                style={{ minHeight: "80px" }}
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                placeholder='{"amount": 4200}'
              />
            </div>
          </div>
        </form>

        {errorMsg && (
          <div className="gw-conflict-box" style={{ marginTop: "8px" }}>
            {errorMsg}
          </div>
        )}

        {result && (
          <div className="gw-preflight-panel" style={{ marginTop: "12px" }}>
            <div className="gw-playground-metrics">
              <span className={`gw-badge ${result.status < 400 ? "ok" : "err"}`}>
                Status: {result.status} {result.statusText}
              </span>
              <span className="gw-badge">Latency: {result.latencyMs}ms</span>
              <span className="gw-badge gw-mono">
                X-Request-ID: {result.gatewayMeta.requestId ?? "-"}
              </span>
              <span className="gw-badge gw-mono">
                X-Cache: {result.gatewayMeta.cacheStatus ?? "-"}
              </span>
              <span className="gw-badge gw-mono">
                X-RateLimit-Remaining: {result.gatewayMeta.rateLimitRemaining ?? "-"}
              </span>
            </div>

            <pre className="gw-pre" style={{ maxHeight: "220px", marginTop: "10px" }}>
              {result.parsedJson !== undefined
                ? JSON.stringify(result.parsedJson, null, 2)
                : result.body || "(empty response body)"}
            </pre>

            {onViewTraceInAnalytics && (
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "8px" }}>
                <button
                  type="button"
                  className="gw-btn sm"
                  onClick={() => onViewTraceInAnalytics(result.gatewayMeta.requestId)}
                >
                  Open Live Request Trace Viewer →
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
