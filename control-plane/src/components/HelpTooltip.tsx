"use client";

import { HelpCircle } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { FIELD_HELP_TOOLTIPS } from "@/lib/policy-guides";

interface HelpTooltipProps {
  fieldKey: string;
  guidedMode?: boolean;
  align?: "left" | "right";
}

export default function HelpTooltip({
  fieldKey,
  guidedMode = true,
  align = "left",
}: HelpTooltipProps) {
  const tip = FIELD_HELP_TOOLTIPS[fieldKey];
  if (!tip) return null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex size-4 shrink-0 items-center justify-center rounded-full transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
            guidedMode
              ? "text-foreground/70 hover:bg-accent hover:text-foreground"
              : "text-muted-foreground/60 hover:bg-accent hover:text-muted-foreground"
          )}
          aria-label={`Help: ${tip.title}`}
          title={tip.summary}
          onClick={(e) => e.stopPropagation()}
        >
          <HelpCircle className="size-3.5" strokeWidth={2} aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align === "right" ? "end" : "start"}
        className="flex w-72 flex-col gap-2 p-3 text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="font-semibold text-foreground">{tip.title}</div>
        <p className="leading-relaxed text-muted-foreground">{tip.summary}</p>
        {tip.pitfall && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-900">
            <strong className="font-semibold">Watch out:</strong> {tip.pitfall}
          </div>
        )}
        {tip.example && (
          <code className="block overflow-x-auto rounded-md border bg-muted px-2 py-1.5 font-mono text-[11px] text-foreground">
            {tip.example}
          </code>
        )}
      </PopoverContent>
    </Popover>
  );
}
