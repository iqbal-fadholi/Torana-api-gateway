"use client";

import { useState } from "react";
import HelpTooltip from "./HelpTooltip";
import { DEFAULT_UPSTREAM_URL, type AliasRecord, type EnvName } from "./types";

interface AliasesViewProps {
  env: EnvName;
  aliases: AliasRecord[];
  guidedMode?: boolean;
  busy: boolean;
  onCreateAlias: (input: { name: string; value: string; isSecret: boolean }) => Promise<void>;
  onDeleteAlias: (id: string) => Promise<void>;
}

export default function AliasesView({
  env,
  aliases,
  guidedMode = true,
  busy,
  onCreateAlias,
  onDeleteAlias,
}: AliasesViewProps) {
  const [name, setName] = useState("BACKEND_BASE_URL");
  const [value, setValue] = useState(DEFAULT_UPSTREAM_URL);
  const [isSecret, setIsSecret] = useState(false);

  const envAliases = aliases.filter((a) => a.env === env);

  return (
    <div className="gw-page">
      <div className="gw-page-header">
        <div>
          <h1>Environment Aliases ({env})</h1>
          <p>
            Define portable environment variables referenced in policies as{" "}
            <span className="gw-mono">${"{alias.NAME}"}</span>.
          </p>
        </div>
      </div>

      <div className="gw-grid-2">
        <section className="gw-card">
          <h2 className="gw-card-title">Add / Update Alias in {env}</h2>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await onCreateAlias({ name, value, isSecret });
            }}
          >
            <div className="gw-field">
              <label className="gw-label-with-help">
                Alias Name (UPPER_SNAKE_CASE)
                <HelpTooltip fieldKey="alias_syntax" guidedMode={guidedMode} />
              </label>
              <input
                className="gw-input gw-mono"
                value={name}
                onChange={(e) => setName(e.target.value.toUpperCase())}
                placeholder="PAYMENT_BACKEND_URL"
                required
              />
            </div>
            <div className="gw-field">
              <label>Value for {env}</label>
              <input
                type={isSecret ? "password" : "text"}
                className="gw-input gw-mono"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                required
              />
            </div>
            <div className="gw-toggle-row" style={{ marginBottom: "12px" }}>
              <span className="gw-toggle-row-label gw-label-with-help">
                Mask & encrypt as secret
                <HelpTooltip fieldKey="alias_secret" guidedMode={guidedMode} />
              </span>
              <button
                type="button"
                className={`gw-switch blue ${isSecret ? "on" : ""}`}
                onClick={() => setIsSecret((v) => !v)}
              >
                <span className="gw-switch-thumb" />
              </button>
            </div>
            <button type="submit" className="gw-btn dark" disabled={busy}>
              Save Alias
            </button>
          </form>
        </section>

        <section className="gw-card">
          <h2 className="gw-card-title">
            All Aliases ({envAliases.length} in {env} / {aliases.length} total)
          </h2>
          {aliases.length === 0 ? (
            <div className="gw-empty">No environment aliases configured yet.</div>
          ) : (
            <div className="gw-table-wrap">
              <table className="gw-table">
                <thead>
                  <tr>
                    <th>Env</th>
                    <th>Key</th>
                    <th>Value</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {aliases.map((al) => (
                    <tr key={al.id}>
                      <td>
                        <span className={`gw-badge ${al.env === env ? "ok" : ""}`}>{al.env}</span>
                      </td>
                      <td className="gw-mono">${`{alias.${al.name}}`}</td>
                      <td className="gw-mono">{al.isSecret ? "••••••••" : al.value}</td>
                      <td>
                        <button
                          type="button"
                          className="gw-btn sm danger-outline"
                          disabled={busy}
                          onClick={() => void onDeleteAlias(al.id)}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
