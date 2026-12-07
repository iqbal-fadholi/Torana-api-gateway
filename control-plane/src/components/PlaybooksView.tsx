"use client";

import { useState } from "react";
import { BookMarked, Sparkles } from "lucide-react";
import { RECIPE_PLAYBOOKS, type RecipePlaybook } from "@/lib/onboarding-and-recipes";
import type { ApiRecord } from "./types";

interface PlaybooksViewProps {
  apis: ApiRecord[];
  busy: boolean;
  onApplyRecipe: (params: { recipe: RecipePlaybook; apiId: string }) => Promise<void>;
}

function RecipeMiniFlowSvg({ steps, title }: { steps: string[]; title: string }) {
  const stepWidth = 76;
  const gap = 14;
  const totalWidth = steps.length * stepWidth + Math.max(0, steps.length - 1) * gap + 12;

  return (
    <svg
      viewBox={`0 0 ${totalWidth} 44`}
      className="gw-mini-svg"
      role="img"
      aria-label={`Recipe flow diagram for ${title}`}
    >
      {steps.map((step, idx) => {
        const x = 6 + idx * (stepWidth + gap);
        return (
          <g key={`${step}-${idx}`}>
            {idx < steps.length - 1 && (
              <line
                x1={x + stepWidth}
                y1={22}
                x2={x + stepWidth + gap}
                y2={22}
                stroke="#94a3b8"
                strokeWidth="1.5"
              />
            )}
            <rect
              x={x}
              y={7}
              width={stepWidth}
              height={30}
              rx={6}
              fill={idx === 0 ? "#eff6ff" : idx === steps.length - 1 ? "#ecfdf5" : "#f8fafc"}
              stroke={idx === 0 ? "#93c5fd" : idx === steps.length - 1 ? "#86efac" : "#cbd5e1"}
              strokeWidth="1.2"
            />
            <text
              x={x + stepWidth / 2}
              y={25}
              textAnchor="middle"
              fontSize="8.5"
              fontWeight="600"
              fill="#1e293b"
            >
              {step.slice(0, 14)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export default function PlaybooksView({ apis, busy, onApplyRecipe }: PlaybooksViewProps) {
  const [selectedApiId, setSelectedApiId] = useState<string>(apis[0]?.id ?? "");
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const effectiveApiId = selectedApiId || apis[0]?.id || "";

  return (
    <div className="gw-page">
      <div className="gw-page-header">
        <div>
          <h1>Playbooks &amp; Recipes</h1>
          <p>
            Ready-to-use API Gateway blueprints with visual flow diagrams. Pick a target API and
            apply a complete multi-stage configuration in one click.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <label
            htmlFor="playbook-target-api"
            style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-muted)" }}
          >
            Target API:
          </label>
          <select
            id="playbook-target-api"
            className="gw-select"
            style={{ width: "220px" }}
            value={effectiveApiId}
            onChange={(e) => setSelectedApiId(e.target.value)}
            disabled={apis.length === 0}
          >
            {apis.length === 0 ? (
              <option value="">Register an API first</option>
            ) : (
              apis.map((api) => (
                <option key={api.id} value={api.id}>
                  {api.name} ({api.basePath})
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      <div className="gw-grid-2">
        {RECIPE_PLAYBOOKS.map((recipe) => (
          <section key={recipe.id} className="gw-card gw-recipe-card">
            <div className="gw-recipe-header">
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <BookMarked size={16} strokeWidth={2} style={{ color: "var(--blue-primary)" }} aria-hidden="true" />
                <h2 className="gw-card-title" style={{ margin: 0 }}>
                  {recipe.title}
                </h2>
              </div>
              <span className="gw-badge ok">{recipe.audience}</span>
            </div>

            <p className="gw-field-hint" style={{ margin: "6px 0 10px", fontSize: "12.5px" }}>
              {recipe.summary}
            </p>

            <div className="gw-diagram-card" style={{ marginBottom: "10px" }}>
              <RecipeMiniFlowSvg steps={recipe.flowSteps} title={recipe.title} />
            </div>

            <ol className="gw-recipe-steps">
              {recipe.guideSteps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>

            <div className="gw-recipe-footer">
              <span className="gw-field-hint" style={{ margin: 0 }}>
                Configures {recipe.policies.length} stage policies
              </span>
              <button
                type="button"
                className="gw-btn primary"
                disabled={busy || !effectiveApiId || Boolean(applyingId)}
                onClick={async () => {
                  if (!effectiveApiId) return;
                  setApplyingId(recipe.id);
                  try {
                    await onApplyRecipe({ recipe, apiId: effectiveApiId });
                  } finally {
                    setApplyingId(null);
                  }
                }}
              >
                <Sparkles size={13} strokeWidth={2} aria-hidden="true" />
                <span>{applyingId === recipe.id ? "Applying..." : "Terapkan Recipe"}</span>
              </button>
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
