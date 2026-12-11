"use client";

import { useMemo, useState } from "react";
import { BookOpen } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { filterGlossaryTerms } from "@/lib/onboarding-and-recipes";

interface QuickGlossaryModalProps {
  open: boolean;
  onClose: () => void;
}

export default function QuickGlossaryModal({ open, onClose }: QuickGlossaryModalProps) {
  const [query, setQuery] = useState("");
  const results = useMemo(() => filterGlossaryTerms(query), [query]);

  return (
    <CommandDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setQuery("");
          onClose();
        }
      }}
      title="API Gateway Quick Glossary"
      description="Instant plain-language definitions for gateway concepts (press Cmd+K / Ctrl+K anytime)."
      className="sm:max-w-2xl"
    >
      <div className="flex items-center gap-2.5 border-b px-4 py-3 pr-10">
        <span className="inline-flex size-7 items-center justify-center rounded-md bg-secondary text-foreground">
          <BookOpen className="size-4" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            API Gateway Quick Glossary
          </h2>
          <p className="text-xs text-muted-foreground">
            Instant plain-language definitions for gateway concepts (press Cmd+K / Ctrl+K anytime).
          </p>
        </div>
      </div>

      <CommandInput
        aria-label="Search glossary terms"
        placeholder="Search JWT, JWKS, CIDR, CORS Preflight, RFC 7807, Hot Reload, Alias, Token Bucket..."
        value={query}
        onValueChange={setQuery}
      />

      <CommandList className="p-2">
        <CommandEmpty>No glossary terms matched &quot;{query}&quot;.</CommandEmpty>
        {results.length > 0 && (
          <CommandGroup heading={`Gateway Concepts (${results.length})`}>
            {results.map((entry) => (
              <CommandItem
                key={entry.term}
                value={`${entry.term} ${entry.category} ${entry.summary}`}
                className="mb-1.5 flex flex-col items-stretch gap-1.5 rounded-lg border border-border/70 bg-background p-3 data-[selected=true]:border-zinc-400 data-[selected=true]:bg-zinc-50"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-sm font-semibold text-foreground">
                    {entry.term}
                  </strong>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="secondary" className="text-[10px]">
                      {entry.category}
                    </Badge>
                    {entry.relatedStage && (
                      <Badge variant="success" className="text-[10px]">
                        {entry.relatedStage}
                      </Badge>
                    )}
                  </div>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {entry.summary}
                </p>
                {entry.example && (
                  <code className="mt-0.5 block overflow-x-auto rounded border bg-muted/60 px-2 py-1 font-mono text-[11px] text-foreground">
                    {entry.example}
                  </code>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  );
}
