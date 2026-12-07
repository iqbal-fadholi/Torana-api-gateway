"use client";

import { useEffect, useMemo, useState } from "react";
import { BookOpen, Search, X } from "lucide-react";
import { filterGlossaryTerms } from "@/lib/onboarding-and-recipes";

interface QuickGlossaryModalProps {
  open: boolean;
  onClose: () => void;
}

export default function QuickGlossaryModal({ open, onClose }: QuickGlossaryModalProps) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  const results = useMemo(() => filterGlossaryTerms(query), [query]);

  if (!open) return null;

  return (
    <div
      className="gw-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Quick Glossary and Help Center"
      onClick={onClose}
    >
      <div
        className="gw-modal gw-glossary-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="gw-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <BookOpen size={18} strokeWidth={2} style={{ color: "var(--blue-primary)" }} aria-hidden="true" />
            <div>
              <h2>API Gateway Quick Glossary</h2>
              <p className="gw-field-hint" style={{ margin: 0 }}>
                Instant plain-language definitions for gateway concepts (press Cmd+K / Ctrl+K anytime).
              </p>
            </div>
          </div>
          <button
            type="button"
            className="gw-icon-btn"
            onClick={onClose}
            aria-label="Close Quick Glossary"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="gw-glossary-search-wrap">
          <Search size={14} className="gw-glossary-search-icon" aria-hidden="true" />
          <input
            type="search"
            autoFocus
            aria-label="Search glossary terms"
            className="gw-input gw-glossary-search-input"
            placeholder="Search JWT, JWKS, CIDR, CORS Preflight, RFC 7807, Hot Reload, Alias, Token Bucket..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="gw-glossary-list">
          {results.length === 0 ? (
            <div className="gw-empty">No glossary terms matched &quot;{query}&quot;.</div>
          ) : (
            results.map((entry) => (
              <article key={entry.term} className="gw-glossary-item">
                <div className="gw-glossary-item-head">
                  <strong>{entry.term}</strong>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <span className="gw-badge">{entry.category}</span>
                    {entry.relatedStage && (
                      <span className="gw-badge ok">{entry.relatedStage}</span>
                    )}
                  </div>
                </div>
                <p className="gw-glossary-item-body">{entry.summary}</p>
                {entry.example && (
                  <code className="gw-help-popover-example">{entry.example}</code>
                )}
              </article>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
