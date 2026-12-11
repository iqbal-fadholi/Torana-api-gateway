"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit3,
  KeyRound,
  Layers,
  Route,
  Shield,
} from "lucide-react";
import type {
  ChangeStatus,
  FieldChange,
  PublishReviewSummary,
} from "@/lib/publish-review";
import type { EnvName, PreviewResult } from "./types";

type ReviewTab = "changes" | "all" | "json";

interface PublishReviewModalProps {
  open: boolean;
  env: EnvName;
  draftVersion: number;
  preview: PreviewResult | null;
  review: PublishReviewSummary;
  busy: boolean;
  onClose: () => void;
  onConfirmPublish: (opts: { releaseNote?: string }) => Promise<void>;
  onEditGlobalSecurity: () => void;
  onEditRoute: (routeId: string) => void;
  onEditConsumers: () => void;
  onGoToPolicies: () => void;
  onGoToAliases: () => void;
}

function StatusBadge({ status }: { status: ChangeStatus }) {
  const map: Record<ChangeStatus, { label: string; cls: string }> = {
    ADDED: { label: "Added", cls: "gw-review-badge added" },
    MODIFIED: { label: "Modified", cls: "gw-review-badge modified" },
    REMOVED: { label: "Removed", cls: "gw-review-badge removed" },
    UNCHANGED: { label: "Unchanged", cls: "gw-review-badge unchanged" },
  };
  const cfg = map[status];
  return <span className={cfg.cls}>{cfg.label}</span>;
}

function FieldDiffTable({ fields }: { fields: FieldChange[] }) {
  if (fields.length === 0) {
    return (
      <div className="gw-review-detail-empty">
        Tidak ada perbedaan field terhadap snapshot ter-publish sebelumnya.
      </div>
    );
  }

  return (
    <div className="gw-review-field-list">
      {fields.map((field, idx) => (
        <div key={`${field.section}-${field.label}-${idx}`} className="gw-review-field-row">
          <div className="gw-review-field-meta">
            <span className="gw-review-field-section">{field.section}</span>
            <code className="gw-review-field-name">{field.label}</code>
          </div>
          <div className="gw-review-field-values">
            <div className="gw-review-val before">
              <span className="gw-review-val-tag">Before</span>
              <code>{field.before}</code>
            </div>
            <div className="gw-review-val after">
              <span className="gw-review-val-tag">After</span>
              <code>{field.after}</code>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function PublishReviewModal({
  open,
  env,
  draftVersion,
  preview,
  review,
  busy,
  onClose,
  onConfirmPublish,
  onEditGlobalSecurity,
  onEditRoute,
  onEditConsumers,
  onGoToPolicies,
  onGoToAliases,
}: PublishReviewModalProps) {
  const [tab, setTab] = useState<ReviewTab>("changes");
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [releaseNote, setReleaseNote] = useState<string>("");
  const [forceRepublish, setForceRepublish] = useState<boolean>(false);
  const [prodConfirmText, setProdConfirmText] = useState<string>("");

  useEffect(() => {
    if (open) {
      setTab("changes");
      setExpandedKeys({});
      setReleaseNote("");
      setForceRepublish(false);
      setProdConfirmText("");
    }
  }, [open, env, draftVersion]);

  if (!open) return null;

  const hasCompilerErrors = Boolean(preview && !preview.valid && preview.errors.length > 0);
  const hasNoChanges =
    !hasCompilerErrors && review.hasBaseline && review.counts.totalChanged === 0;
  const prodGuardPassed = env !== "PROD" || prodConfirmText.trim().toUpperCase() === "PROD";
  const canConfirm =
    !busy && !hasCompilerErrors && (!hasNoChanges || forceRepublish) && prodGuardPassed;

  function toggleExpand(key: string) {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  const showAll = tab === "all";
  const showGlobal = showAll || review.globalSecurity.status !== "UNCHANGED";
  const visibleRouteGroups = review.routesByApi
    .map((group) => ({
      ...group,
      items: showAll ? group.items : group.items.filter((i) => i.status !== "UNCHANGED"),
    }))
    .filter((group) => group.items.length > 0);
  const visibleApps = showAll
    ? review.applications
    : review.applications.filter((a) => a.status !== "UNCHANGED");

  const hasVisibleStructuredItems =
    showGlobal || visibleRouteGroups.length > 0 || visibleApps.length > 0;

  return (
    <div
      className="gw-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Review Publish v${draftVersion}`}
    >
      <div className="gw-modal gw-review-modal">
        <div className="gw-modal-header">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <h2>
                Review Publish · v{draftVersion}
              </h2>
              <span className={`gw-badge ${env === "PROD" ? "err" : ""}`}>{env}</span>
              <span className="gw-badge">
                {review.hasBaseline
                  ? `vs Published v${review.baselineVersion}`
                  : "Initial Publish"}
              </span>
            </div>
            <p className="gw-field-hint" style={{ marginTop: "4px" }}>
              Periksa daftar konfigurasi yang akan dikompilasi dan disinkronkan secara atomik ke
              Data Plane.
            </p>
          </div>
          <button
            type="button"
            className="gw-icon-btn"
            onClick={onClose}
            aria-label="Close Publish Review"
          >
            ×
          </button>
        </div>

        {/* Summary Counters */}
        {!hasCompilerErrors && (
          <div className="gw-review-summary-bar">
            <span className="gw-review-pill added">+{review.counts.added} Added</span>
            <span className="gw-review-pill modified">~{review.counts.modified} Modified</span>
            <span className="gw-review-pill removed">-{review.counts.removed} Removed</span>
            <span className="gw-review-pill unchanged">
              {review.counts.unchanged} Unchanged
            </span>
          </div>
        )}

        {/* Compiler Errors */}
        {hasCompilerErrors && preview && (
          <div className="gw-conflict-box" style={{ marginBottom: "14px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
              <AlertTriangle size={15} aria-hidden="true" />
              <strong>Kompilasi Snapshot Gagal ({preview.errors.length} error)</strong>
            </div>
            <ul style={{ margin: "0 0 10px 18px", padding: 0 }}>
              {preview.errors.map((err, idx) => (
                <li key={idx}>{err}</li>
              ))}
            </ul>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button type="button" className="gw-btn sm" onClick={onGoToPolicies}>
                Buka Policy Designer
              </button>
              <button type="button" className="gw-btn sm" onClick={onGoToAliases}>
                Periksa Aliases ({env})
              </button>
            </div>
          </div>
        )}

        {/* Zero Changes Notice */}
        {hasNoChanges && (
          <div className="gw-review-zero-box">
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>
                Tidak ada perubahan konfigurasi dibanding snapshot{" "}
                <strong>v{review.baselineVersion}</strong>.
              </span>
            </div>
            <label className="gw-review-force-label">
              <input
                type="checkbox"
                checked={forceRepublish}
                onChange={(e) => setForceRepublish(e.target.checked)}
              />
              <span>Re-publish paksa (re-sync ke Redis / Data Plane)</span>
            </label>
          </div>
        )}

        {/* Tabs */}
        {!hasCompilerErrors && (
          <>
            <div className="gw-review-tabs" role="tablist" aria-label="Publish Review Tabs">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "changes"}
                className={`gw-review-tab ${tab === "changes" ? "active" : ""}`}
                onClick={() => setTab("changes")}
              >
                Perubahan ({review.counts.totalChanged})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "all"}
                className={`gw-review-tab ${tab === "all" ? "active" : ""}`}
                onClick={() => setTab("all")}
              >
                Semua Item ({review.counts.totalItems})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "json"}
                className={`gw-review-tab ${tab === "json" ? "active" : ""}`}
                onClick={() => setTab("json")}
              >
                JSON Diff (+{review.jsonDiff.added} / -{review.jsonDiff.removed})
              </button>
            </div>

            <div className="gw-review-body">
              {tab === "json" ? (
                review.jsonDiff.hasChanges ? (
                  <div className="gw-diff-view" style={{ maxHeight: "340px", overflowY: "auto" }}>
                    {review.jsonDiff.lines.map((line, i) => (
                      <div
                        key={i}
                        className={`gw-diff-line ${
                          line.kind === "add" ? "add" : line.kind === "remove" ? "remove" : ""
                        }`}
                      >
                        <span className="gw-diff-marker">
                          {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}
                        </span>
                        <span>{line.text}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="gw-diff-empty">
                    Tidak ada perbedaan JSON antara snapshot ter-publish dan draft saat ini.
                  </div>
                )
              ) : !hasVisibleStructuredItems ? (
                <div className="gw-diff-empty">
                  Tidak ada item yang berubah dibanding snapshot v{review.baselineVersion}. Buka tab{" "}
                  <strong>Semua Item</strong> untuk melihat seluruh isi snapshot.
                </div>
              ) : (
                <div className="gw-review-sections">
                  {/* 1. Global Security */}
                  {showGlobal && (
                    <div className="gw-review-group">
                      <div className="gw-review-group-title">
                        <Shield size={14} aria-hidden="true" />
                        <span>Global Security (Stage 1 · Threat Protection)</span>
                      </div>
                      <div className="gw-review-item-card">
                        <div className="gw-review-item-head">
                          <button
                            type="button"
                            className="gw-review-item-toggle"
                            onClick={() => toggleExpand("global")}
                            aria-expanded={Boolean(expandedKeys["global"])}
                          >
                            {expandedKeys["global"] ? (
                              <ChevronDown size={14} aria-hidden="true" />
                            ) : (
                              <ChevronRight size={14} aria-hidden="true" />
                            )}
                            <span className="gw-review-item-title">
                              Global Threat Protection Defaults
                            </span>
                            <span className="gw-review-item-sub">
                              {review.globalSecurity.summaryText}
                            </span>
                          </button>
                          <div className="gw-review-item-actions">
                            <StatusBadge status={review.globalSecurity.status} />
                            <button
                              type="button"
                              className="gw-btn sm"
                              onClick={onEditGlobalSecurity}
                              title="Edit Global Security di Policy Designer"
                            >
                              <Edit3 size={12} aria-hidden="true" />
                              <span>Edit</span>
                            </button>
                          </div>
                        </div>
                        {expandedKeys["global"] && (
                          <div className="gw-review-item-detail">
                            <FieldDiffTable fields={review.globalSecurity.fields} />
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* 2. Routes & Policies grouped by API */}
                  {visibleRouteGroups.map((group) => (
                    <div key={group.apiId} className="gw-review-group">
                      <div className="gw-review-group-title">
                        <Layers size={14} aria-hidden="true" />
                        <span>API · {group.apiName}</span>
                        {group.basePath && (
                          <code className="gw-review-group-path">{group.basePath}</code>
                        )}
                      </div>
                      <div className="gw-review-item-stack">
                        {group.items.map((item) => {
                          const rowKey = `route:${item.routeId}`;
                          const isExpanded = Boolean(expandedKeys[rowKey]);
                          return (
                            <div key={item.routeId} className="gw-review-item-card">
                              <div className="gw-review-item-head">
                                <button
                                  type="button"
                                  className="gw-review-item-toggle"
                                  onClick={() => toggleExpand(rowKey)}
                                  aria-expanded={isExpanded}
                                >
                                  {isExpanded ? (
                                    <ChevronDown size={14} aria-hidden="true" />
                                  ) : (
                                    <ChevronRight size={14} aria-hidden="true" />
                                  )}
                                  <span className={`gw-method-badge ${item.method}`}>
                                    {item.method}
                                  </span>
                                  <code className="gw-review-item-title">{item.pathPattern}</code>
                                  <span className="gw-review-item-sub">
                                    <Route
                                      size={12}
                                      style={{ display: "inline", marginRight: "4px" }}
                                      aria-hidden="true"
                                    />
                                    {item.summaryText}
                                  </span>
                                </button>
                                <div className="gw-review-item-actions">
                                  <StatusBadge status={item.status} />
                                  {item.status !== "REMOVED" && (
                                    <button
                                      type="button"
                                      className="gw-btn sm"
                                      onClick={() => onEditRoute(item.routeId)}
                                      title="Edit Route Policy di Policy Designer"
                                    >
                                      <Edit3 size={12} aria-hidden="true" />
                                      <span>Edit</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                              {isExpanded && (
                                <div className="gw-review-item-detail">
                                  <FieldDiffTable fields={item.fieldChanges} />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}

                  {/* 3. Consumer Applications & Quotas */}
                  {visibleApps.length > 0 && (
                    <div className="gw-review-group">
                      <div className="gw-review-group-title">
                        <KeyRound size={14} aria-hidden="true" />
                        <span>Consumer Applications &amp; Quotas</span>
                      </div>
                      <div className="gw-review-item-stack">
                        {visibleApps.map((app) => {
                          const rowKey = `app:${app.appId}`;
                          const isExpanded = Boolean(expandedKeys[rowKey]);
                          return (
                            <div key={app.appId} className="gw-review-item-card">
                              <div className="gw-review-item-head">
                                <button
                                  type="button"
                                  className="gw-review-item-toggle"
                                  onClick={() => toggleExpand(rowKey)}
                                  aria-expanded={isExpanded}
                                >
                                  {isExpanded ? (
                                    <ChevronDown size={14} aria-hidden="true" />
                                  ) : (
                                    <ChevronRight size={14} aria-hidden="true" />
                                  )}
                                  <span className="gw-review-item-title">{app.appName}</span>
                                  <span className="gw-review-item-sub">{app.summaryText}</span>
                                </button>
                                <div className="gw-review-item-actions">
                                  <StatusBadge status={app.status} />
                                  {app.status !== "REMOVED" && (
                                    <button
                                      type="button"
                                      className="gw-btn sm"
                                      onClick={onEditConsumers}
                                      title="Kelola Consumer Applications & Subscriptions"
                                    >
                                      <Edit3 size={12} aria-hidden="true" />
                                      <span>Edit</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                              {isExpanded && (
                                <div className="gw-review-item-detail">
                                  <FieldDiffTable fields={app.fieldChanges} />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* Release Note + Strict PROD Safeguard */}
        {!hasCompilerErrors && (
          <div className="gw-review-footer-controls">
            <div className="gw-field" style={{ marginBottom: env === "PROD" ? "10px" : 0 }}>
              <label htmlFor="gw-release-note-input">Catatan Rilis (opsional)</label>
              <input
                id="gw-release-note-input"
                type="text"
                className="gw-input"
                maxLength={500}
                placeholder="Mis. Tambah rate limit 120 RPM untuk /v1/orders"
                value={releaseNote}
                onChange={(e) => setReleaseNote(e.target.value)}
              />
            </div>

            {env === "PROD" && (
              <div className="gw-review-prod-guard">
                <div className="gw-review-prod-warn">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>
                    Anda akan mem-publish ke environment <strong>PROD</strong>. Ketik{" "}
                    <code>PROD</code> untuk mengaktifkan tombol Publish.
                  </span>
                </div>
                <input
                  type="text"
                  aria-label="Ketik PROD untuk konfirmasi"
                  className="gw-input"
                  placeholder="Ketik PROD"
                  value={prodConfirmText}
                  onChange={(e) => setProdConfirmText(e.target.value)}
                />
              </div>
            )}
          </div>
        )}

        <div className="gw-modal-footer">
          <button type="button" className="gw-btn" onClick={onClose} disabled={busy}>
            Batal
          </button>
          <button
            type="button"
            className="gw-btn primary"
            disabled={!canConfirm}
            onClick={() =>
              void onConfirmPublish({
                releaseNote: releaseNote.trim() || undefined,
              })
            }
          >
            {busy ? "Publishing..." : `Confirm & Publish v${draftVersion}`}
          </button>
        </div>
      </div>
    </div>
  );
}
