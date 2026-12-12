"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  Boxes,
  Clock,
  Compass,
  CornerDownLeft,
  KeyRound,
  Layers,
  Route,
  Search,
  Shield,
  Users,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { MethodBadge } from "@/components/ui/method-badge";
import {
  SEARCH_CATEGORIES,
  buildGlobalSearchIndex,
  clearRecentSearchIds,
  filterAndRankSearchItems,
  loadRecentSearchIds,
  pushRecentSearchId,
  splitHighlightSegments,
  type SearchCategory,
  type SearchCategoryFilter,
  type SearchIndexItem,
  type SearchInputData,
  type SearchNavigationAction,
} from "@/lib/global-search";
import { cn } from "@/lib/utils";

export interface GlobalSearchModalProps {
  open: boolean;
  data: SearchInputData;
  onClose: () => void;
  onSelectAction: (action: SearchNavigationAction) => void;
}

const CATEGORY_LABEL_MAP: Record<SearchCategory, string> = {
  pages: "Pages",
  apis: "APIs",
  routes: "Routes",
  policies: "Policies",
  consumers: "Consumers",
  aliases: "Aliases",
  templates: "Templates",
  playbooks: "Playbooks",
};

const EMPTY_QUERY_GROUP_LIMIT = 5;

function CategoryIcon({ category, className }: { category: SearchCategory; className?: string }) {
  const cls = cn("size-4 shrink-0 text-muted-foreground", className);
  switch (category) {
    case "pages":
      return <Compass className={cls} aria-hidden="true" />;
    case "apis":
      return <Boxes className={cls} aria-hidden="true" />;
    case "routes":
      return <Route className={cls} aria-hidden="true" />;
    case "policies":
      return <Shield className={cls} aria-hidden="true" />;
    case "consumers":
      return <Users className={cls} aria-hidden="true" />;
    case "aliases":
      return <KeyRound className={cls} aria-hidden="true" />;
    case "templates":
      return <Layers className={cls} aria-hidden="true" />;
    case "playbooks":
      return <BookMarked className={cls} aria-hidden="true" />;
  }
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = useMemo(() => splitHighlightSegments(text, query), [text, query]);

  if (!query.trim()) {
    return <>{text}</>;
  }

  return (
    <>
      {segments.map((seg, idx) =>
        seg.matched ? (
          <mark
            key={`${idx}-${seg.text}`}
            className="rounded-xs bg-amber-200/80 px-0.5 text-foreground dark:bg-amber-400/30"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={`${idx}-${seg.text}`}>{seg.text}</span>
        )
      )}
    </>
  );
}

function SearchResultRow({
  item,
  query,
  isRecent = false,
  onSelect,
}: {
  item: SearchIndexItem;
  query: string;
  isRecent?: boolean;
  onSelect: (item: SearchIndexItem) => void;
}) {
  return (
    <CommandItem
      value={isRecent ? `recent:${item.id}` : item.id}
      onSelect={() => onSelect(item)}
      className="group mb-1 flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-transparent px-3 py-2.5 data-[selected=true]:border-border data-[selected=true]:bg-accent"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground">
          {isRecent ? (
            <Clock className="size-3.5 text-muted-foreground" aria-hidden="true" />
          ) : (
            <CategoryIcon category={item.category} className="size-3.5" />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {item.method && <MethodBadge method={item.method} />}
            <span
              className={cn(
                "truncate text-sm font-medium text-foreground",
                item.category === "routes" || item.category === "aliases" ? "font-mono text-xs" : ""
              )}
            >
              <HighlightedText text={item.title} query={query} />
            </span>
          </div>
          <p className="truncate text-xs text-muted-foreground">
            <HighlightedText text={item.subtitle} query={query} />
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {item.badges.slice(0, 3).map((badge) => (
          <Badge key={badge} variant="secondary" className="text-[10px] font-medium">
            {badge}
          </Badge>
        ))}
        <CornerDownLeft
          className="ml-1 size-3.5 text-muted-foreground opacity-0 transition-opacity group-data-[selected=true]:opacity-100"
          aria-hidden="true"
        />
      </div>
    </CommandItem>
  );
}

export default function GlobalSearchModal({
  open,
  data,
  onClose,
  onSelectAction,
}: GlobalSearchModalProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SearchCategoryFilter>("all");
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setRecentIds(loadRecentSearchIds(window.localStorage));
  }, [open]);

  const allItems = useMemo(() => buildGlobalSearchIndex(data), [data]);

  const itemsById = useMemo(
    () => new Map(allItems.map((item) => [item.id, item])),
    [allItems]
  );

  const recentItems = useMemo(
    () =>
      recentIds
        .map((id) => itemsById.get(id))
        .filter((item): item is SearchIndexItem => Boolean(item)),
    [itemsById, recentIds]
  );

  const { items: filteredItems, countsByCategory } = useMemo(
    () => filterAndRankSearchItems(allItems, query, category),
    [allItems, query, category]
  );

  const groupedResults = useMemo(() => {
    const groups: Array<{
      category: SearchCategory;
      label: string;
      items: SearchIndexItem[];
      totalInCategory: number;
    }> = [];
    const seen = new Map<SearchCategory, number>();
    const isEmptyAllView = query.trim().length === 0 && category === "all";

    for (const item of filteredItems) {
      let groupIdx = seen.get(item.category);
      if (groupIdx === undefined) {
        groupIdx = groups.length;
        seen.set(item.category, groupIdx);
        groups.push({
          category: item.category,
          label: CATEGORY_LABEL_MAP[item.category],
          items: [],
          totalInCategory: countsByCategory[item.category],
        });
      }
      const targetGroup = groups[groupIdx];
      if (!isEmptyAllView || targetGroup.items.length < EMPTY_QUERY_GROUP_LIMIT) {
        targetGroup.items.push(item);
      }
    }

    return groups;
  }, [category, countsByCategory, filteredItems, query]);

  function handleSelect(item: SearchIndexItem) {
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    setRecentIds((prev) => pushRecentSearchId(prev, item.id, storage));
    setQuery("");
    setCategory("all");
    onClose();
    onSelectAction(item.action);
  }

  function handleClearRecent() {
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    setRecentIds(clearRecentSearchIds(storage));
  }

  const showRecent = query.trim().length === 0 && category === "all" && recentItems.length > 0;

  return (
    <CommandDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setQuery("");
          setCategory("all");
          onClose();
        }
      }}
      shouldFilter={false}
      title="Search Anything"
      description="Search APIs, routes, policies, consumers, aliases, templates, playbooks, and pages."
      className="sm:max-w-2xl"
    >
      <div className="relative">
        <CommandInput
          ref={inputRef}
          aria-label="Search anything across the gateway"
          placeholder="Search APIs, routes, policies, consumers, aliases, templates, playbooks, pages..."
          value={query}
          onValueChange={setQuery}
        />
        {query.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            aria-label="Clear search query"
            className="absolute top-1/2 right-10 -translate-y-1/2 rounded-sm p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Category Filter Chips */}
      <div
        role="tablist"
        aria-label="Filter search results by category"
        className="flex items-center gap-1.5 overflow-x-auto border-b bg-muted/20 px-3 py-2"
      >
        {SEARCH_CATEGORIES.map((cat) => {
          const count = countsByCategory[cat.id];
          const active = category === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setCategory(cat.id);
                inputRef.current?.focus();
              }}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : count === 0
                    ? "border-transparent bg-transparent text-muted-foreground/60 hover:bg-muted/60 hover:text-muted-foreground"
                    : "border-border/70 bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              <span>{cat.label}</span>
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.2 text-[10px] font-semibold tabular-nums",
                  active
                    ? "bg-primary-foreground/20 text-primary-foreground"
                    : "bg-muted text-muted-foreground"
                )}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      <CommandList className="max-h-[420px] p-2">
        {filteredItems.length === 0 && !showRecent ? (
          <div role="status" className="py-10 text-center text-sm text-muted-foreground">
            <div className="flex flex-col items-center gap-2 text-center">
              <span className="inline-flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <Search className="size-4" aria-hidden="true" />
              </span>
              <div className="text-sm font-medium text-foreground">
                No results found
                {query.trim() ? ` for "${query.trim()}"` : ""}
              </div>
              <p className="max-w-xs text-xs text-muted-foreground">
                {category !== "all"
                  ? `Try switching back to "All" or searching a different keyword.`
                  : "Try searching by API name, route path (e.g. /v1/orders), HTTP method, stage name, alias, or consumer."}
              </p>
              {category !== "all" && (
                <button
                  type="button"
                  onClick={() => setCategory("all")}
                  className="mt-1 rounded-md border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
                >
                  Show all categories
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {showRecent && (
              <CommandGroup
                heading={
                  <div className="flex items-center justify-between">
                    <span>Recent</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleClearRecent();
                      }}
                      className="text-[11px] font-normal text-muted-foreground transition-colors hover:text-foreground"
                    >
                      Clear
                    </button>
                  </div>
                }
              >
                {recentItems.map((item) => (
                  <SearchResultRow
                    key={`recent:${item.id}`}
                    item={item}
                    query=""
                    isRecent
                    onSelect={handleSelect}
                  />
                ))}
              </CommandGroup>
            )}

            {groupedResults.map((group) => (
              <CommandGroup
                key={group.category}
                heading={
                  <div className="flex items-center justify-between">
                    <span>
                      {group.label} ({group.totalInCategory})
                    </span>
                    {group.totalInCategory > group.items.length && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCategory(group.category);
                        }}
                        className="text-[11px] font-normal text-muted-foreground transition-colors hover:text-foreground"
                      >
                        View all {group.totalInCategory}
                      </button>
                    )}
                  </div>
                }
              >
                {group.items.map((item) => (
                  <SearchResultRow
                    key={item.id}
                    item={item}
                    query={query}
                    onSelect={handleSelect}
                  />
                ))}
              </CommandGroup>
            ))}
          </>
        )}
      </CommandList>

      {/* Keyboard Hints Footer */}
      <div className="flex items-center justify-between border-t bg-muted/25 px-3 py-2 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <span>Navigate</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd>↵</Kbd>
            <span>Open</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd>Esc</Kbd>
            <span>Close</span>
          </span>
        </div>
        <span className="tabular-nums">
          {filteredItems.length} result{filteredItems.length === 1 ? "" : "s"}
        </span>
      </div>
    </CommandDialog>
  );
}
