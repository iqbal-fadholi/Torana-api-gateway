"use client";

import { useState } from "react";
import type { ApiRecord, PolicyTemplateRecord } from "./types";

const DEFAULT_TEMPLATE_POLICIES = JSON.stringify(
  [
    {
      stage: 2,
      policy_type: "TRANSPORT",
      config_json: { require_https: true },
      enabled: true,
    },
    {
      stage: 3,
      policy_type: "IDENTIFY_AND_AUTHORIZE",
      config_json: {
        methods: ["API_KEY"],
        lookup_mode: "REGISTERED_APPS",
        api_key_header: "x-api-key",
        allowed_app_ids: [],
      },
      enabled: true,
    },
    {
      stage: 6,
      policy_type: "TRAFFIC_MONITORING",
      config_json: {
        rate_limits: [{ key_by: "APPLICATION", limit: 100, window_secs: 60 }],
        log_invocation: { enabled: true },
      },
      enabled: true,
    },
    {
      stage: 7,
      policy_type: "RESPONSE_PROCESSING",
      config_json: {
        cors: { allow_origins: ["*"], allow_methods: ["GET", "POST"] },
        strip_headers: ["Server", "X-Powered-By"],
      },
      enabled: true,
    },
  ],
  null,
  2
);

interface TemplatesViewProps {
  templates: PolicyTemplateRecord[];
  apis: ApiRecord[];
  busy: boolean;
  onCreateTemplate: (input: {
    name: string;
    description: string;
    policiesText: string;
  }) => Promise<void>;
  onDeleteTemplate: (id: string) => Promise<void>;
  onApplyTemplate: (template: PolicyTemplateRecord, apiId: string) => Promise<void>;
}

export default function TemplatesView({
  templates,
  apis,
  busy,
  onCreateTemplate,
  onDeleteTemplate,
  onApplyTemplate,
}: TemplatesViewProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState(
    "Standard external API protection: HTTPS, API Key auth, 100 RPM rate limit, and CORS."
  );
  const [policiesText, setPoliciesText] = useState(DEFAULT_TEMPLATE_POLICIES);
  const [targetApiByTemplate, setTargetApiByTemplate] = useState<Record<string, string>>({});

  return (
    <div className="gw-page">
      <div className="gw-page-header">
        <div>
          <h1>Policy Templates</h1>
          <p>Create reusable multi-stage policy bundles and apply them across APIs in one click.</p>
        </div>
      </div>

      <div className="gw-grid-2">
        <section className="gw-card">
          <h2 className="gw-card-title">Create Policy Template</h2>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await onCreateTemplate({ name, description, policiesText });
              setName("");
            }}
          >
            <div className="gw-field">
              <label>Template Name</label>
              <input
                className="gw-input"
                placeholder="Public External API Standard"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
            <div className="gw-field">
              <label>Description</label>
              <input
                className="gw-input"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <div className="gw-field">
              <label>Stages Bundle (JSON Array)</label>
              <textarea
                className="gw-textarea"
                style={{ minHeight: "230px" }}
                value={policiesText}
                onChange={(e) => setPoliciesText(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="gw-btn dark" disabled={busy}>
              Save Template
            </button>
          </form>
        </section>

        <section className="gw-card">
          <h2 className="gw-card-title">Saved Templates ({templates.length})</h2>
          {templates.length === 0 ? (
            <div className="gw-empty">
              No templates saved yet. Create a reusable policy bundle on the left.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              {templates.map((tpl) => {
                const chosenApiId = targetApiByTemplate[tpl.id] ?? apis[0]?.id ?? "";
                return (
                  <div
                    key={tpl.id}
                    style={{
                      border: "1px solid var(--border)",
                      borderRadius: "var(--radius-md)",
                      padding: "14px",
                      background: "var(--bg-subtle)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                      <div>
                        <strong>{tpl.name}</strong>
                        <div style={{ fontSize: "12.5px", color: "var(--text-muted)", marginTop: "2px" }}>
                          {tpl.description || "No description"}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="gw-btn sm danger-outline"
                        disabled={busy}
                        onClick={() => void onDeleteTemplate(tpl.id)}
                      >
                        Delete
                      </button>
                    </div>

                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", margin: "10px 0" }}>
                      {tpl.policiesJson.map((p, idx) => (
                        <span key={idx} className="gw-badge">
                          Stage {p.stage}: {p.policy_type}
                        </span>
                      ))}
                    </div>

                    <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                      <select
                        className="gw-select"
                        style={{ flex: 1 }}
                        value={chosenApiId}
                        onChange={(e) =>
                          setTargetApiByTemplate((prev) => ({
                            ...prev,
                            [tpl.id]: e.target.value,
                          }))
                        }
                      >
                        {apis.length === 0 ? (
                          <option value="">No APIs available</option>
                        ) : (
                          apis.map((api) => (
                            <option key={api.id} value={api.id}>
                              {api.name} ({api.basePath})
                            </option>
                          ))
                        )}
                      </select>
                      <button
                        type="button"
                        className="gw-btn primary sm"
                        disabled={busy || !chosenApiId}
                        onClick={() => void onApplyTemplate(tpl, chosenApiId)}
                      >
                        Apply to API
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
