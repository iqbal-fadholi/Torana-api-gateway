"use client";

import { useState } from "react";
import { BookMarked, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
      className="h-auto w-full"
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
                stroke="#a1a1aa"
                strokeWidth="1.5"
              />
            )}
            <rect
              x={x}
              y={7}
              width={stepWidth}
              height={30}
              rx={6}
              fill={idx === 0 ? "#f4f4f5" : idx === steps.length - 1 ? "#ecfdf5" : "#fafafa"}
              stroke={idx === 0 ? "#71717a" : idx === steps.length - 1 ? "#6ee7b7" : "#d4d4d8"}
              strokeWidth="1.2"
            />
            <text
              x={x + stepWidth / 2}
              y={25}
              textAnchor="middle"
              fontSize="8.5"
              fontWeight="600"
              fill="#18181b"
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
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            Playbooks &amp; Recipes
          </h1>
          <p className="text-xs text-muted-foreground">
            Ready-to-use API Gateway blueprints with visual flow diagrams. Pick a target API and
            apply a complete multi-stage configuration in one click.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Label htmlFor="playbook-target-api" className="text-muted-foreground">
            Target API:
          </Label>
          <Select
            value={effectiveApiId || undefined}
            onValueChange={setSelectedApiId}
            disabled={apis.length === 0}
          >
            <SelectTrigger id="playbook-target-api" size="sm" className="w-[240px]">
              <SelectValue placeholder="Register an API first" />
            </SelectTrigger>
            <SelectContent>
              {apis.map((api) => (
                <SelectItem key={api.id} value={api.id}>
                  {api.name} ({api.basePath})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {RECIPE_PLAYBOOKS.map((recipe) => (
          <Card key={recipe.id} className="justify-between">
            <CardHeader className="flex flex-row items-center justify-between gap-2 pb-1">
              <div className="flex items-center gap-2">
                <BookMarked className="size-4 text-foreground" aria-hidden="true" />
                <CardTitle className="text-sm">{recipe.title}</CardTitle>
              </div>
              <Badge variant="success">{recipe.audience}</Badge>
            </CardHeader>

            <CardContent className="flex flex-col gap-3">
              <p className="text-xs leading-relaxed text-muted-foreground">
                {recipe.summary}
              </p>

              <div className="rounded-lg border bg-zinc-50/70 p-2.5">
                <RecipeMiniFlowSvg steps={recipe.flowSteps} title={recipe.title} />
              </div>

              <ol className="list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
                {recipe.guideSteps.map((step, i) => (
                  <li key={i} className="leading-relaxed">
                    {step}
                  </li>
                ))}
              </ol>
            </CardContent>

            <CardFooter className="justify-between border-t pt-4">
              <span className="text-xs text-muted-foreground">
                Configures {recipe.policies.length} stage policies
              </span>
              <Button
                type="button"
                size="sm"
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
                <Sparkles className="size-3.5" aria-hidden="true" />
                <span>{applyingId === recipe.id ? "Applying..." : "Terapkan Recipe"}</span>
              </Button>
            </CardFooter>
          </Card>
        ))}
      </div>
    </div>
  );
}
