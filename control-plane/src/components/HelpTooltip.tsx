"use client";

import { HelpCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className={cn(
                "size-4 rounded-full p-0",
                guidedMode
                  ? "text-foreground/70 hover:text-foreground"
                  : "text-muted-foreground/60 hover:text-muted-foreground"
              )}
              aria-label={`Help: ${tip.title}`}
              onClick={(e) => e.stopPropagation()}
            >
              <HelpCircle className="size-3.5" strokeWidth={2} aria-hidden="true" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">{tip.summary}</TooltipContent>
      </Tooltip>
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
