"use client";

import { useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Lock,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmAlertDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import HelpTooltip from "./HelpTooltip";
import { DEFAULT_UPSTREAM_URL, type AliasRecord, type EnvName } from "./types";

const ENV_OPTIONS: readonly EnvName[] = ["DEV", "STAGING", "PROD"];

interface AliasesViewProps {
  env: EnvName;
  aliases: AliasRecord[];
  guidedMode?: boolean;
  busy: boolean;
  onCreateAlias: (input: {
    name: string;
    value: string;
    isSecret: boolean;
  }) => Promise<boolean | void>;
  onUpdateAlias?: (input: {
    id: string;
    env: EnvName;
    name: string;
    value?: string;
    isSecret: boolean;
  }) => Promise<boolean | void>;
  onDeleteAlias: (id: string) => Promise<void>;
}

export default function AliasesView({
  env,
  aliases,
  guidedMode = true,
  busy,
  onCreateAlias,
  onUpdateAlias,
  onDeleteAlias,
}: AliasesViewProps) {
  // Search, filter, and pagination state
  const [searchQuery, setSearchQuery] = useState("");
  const [envFilter, setEnvFilter] = useState<string>("ALL");
  const [secretFilter, setSecretFilter] = useState<string>("ALL");
  const [pageSize, setPageSize] = useState<number>(10);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Add / Edit alias modal dialog state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingAlias, setEditingAlias] = useState<AliasRecord | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [isSecret, setIsSecret] = useState(false);

  const envAliases = useMemo(() => aliases.filter((a) => a.env === env), [aliases, env]);

  const filteredAliases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return aliases.filter((al) => {
      if (envFilter !== "ALL" && al.env !== envFilter) {
        return false;
      }
      if (secretFilter === "SECRET" && !al.isSecret) {
        return false;
      }
      if (secretFilter === "PLAIN" && al.isSecret) {
        return false;
      }
      if (!q) return true;
      return (
        al.name.toLowerCase().includes(q) ||
        al.env.toLowerCase().includes(q) ||
        (!al.isSecret && al.value.toLowerCase().includes(q))
      );
    });
  }, [aliases, envFilter, searchQuery, secretFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredAliases.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIndex = (safePage - 1) * pageSize;
  const paginatedAliases = filteredAliases.slice(pageStartIndex, pageStartIndex + pageSize);

  const hasActiveFilters =
    searchQuery.trim().length > 0 || envFilter !== "ALL" || secretFilter !== "ALL";

  function resetDialogForm() {
    setEditingAlias(null);
    setName("");
    setValue("");
    setIsSecret(false);
  }

  function openCreateDialog() {
    setEditingAlias(null);
    setName("");
    setValue("");
    setIsSecret(false);
    setDialogOpen(true);
  }

  function openEditDialog(alias: AliasRecord) {
    setEditingAlias(alias);
    setName(alias.name);
    setValue(alias.isSecret ? "" : alias.value);
    setIsSecret(alias.isSecret);
    setDialogOpen(true);
  }

  const targetEnv = editingAlias ? editingAlias.env : env;
  const requireValueInput = !editingAlias || !editingAlias.isSecret;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            Environment Aliases ({env})
          </h1>
          <p className="inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <span>Define portable environment variables referenced in policies as</span>
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
              ${"{alias.NAME}"}
            </code>
            <HelpTooltip fieldKey="alias_syntax" guidedMode={guidedMode} />
            <span>.</span>
          </p>
        </div>
      </div>

      {/* MASTER VIEW: Full-width Environment Aliases Table */}
      <Card>
        <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-sm">
              All Aliases ({envAliases.length} in {env} / {aliases.length} total)
            </CardTitle>
            <CardDescription className="mt-1 inline-flex flex-wrap items-center gap-1">
              <span>
                Active environment aliases are highlighted for quick promotion checks; secret values
                are encrypted at rest.
              </span>
              <HelpTooltip fieldKey="alias_secret" guidedMode={guidedMode} />
            </CardDescription>
          </div>
          <Button type="button" size="sm" disabled={busy} onClick={openCreateDialog}>
            <Plus className="size-3.5" aria-hidden="true" />
            <span>Add Alias</span>
          </Button>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          {/* Search & Filter Toolbar */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[220px] flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                aria-label="Search aliases"
                placeholder="Search by alias key, value, or environment..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="pl-8"
              />
            </div>

            <Select
              value={envFilter}
              onValueChange={(nextValue) => {
                setEnvFilter(nextValue);
                setCurrentPage(1);
              }}
            >
              <SelectTrigger aria-label="Filter by Environment" className="w-[162px]">
                <SelectValue placeholder="All Environments" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Environments</SelectItem>
                {ENV_OPTIONS.map((envOpt) => (
                  <SelectItem key={envOpt} value={envOpt}>
                    {envOpt}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={secretFilter}
              onValueChange={(nextValue) => {
                setSecretFilter(nextValue);
                setCurrentPage(1);
              }}
            >
              <SelectTrigger aria-label="Filter by Visibility" className="w-[140px]">
                <SelectValue placeholder="All Types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Types</SelectItem>
                <SelectItem value="PLAIN">Plaintext</SelectItem>
                <SelectItem value="SECRET">Secret</SelectItem>
              </SelectContent>
            </Select>

            {hasActiveFilters && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSearchQuery("");
                  setEnvFilter("ALL");
                  setSecretFilter("ALL");
                  setCurrentPage(1);
                }}
              >
                <X className="size-3.5" aria-hidden="true" />
                <span>Reset</span>
              </Button>
            )}
          </div>

          {aliases.length === 0 ? (
            <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
              No environment aliases configured yet. Click <strong>Add Alias</strong> above to add
              one for <strong>{env}</strong>.
            </div>
          ) : filteredAliases.length === 0 ? (
            <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
              No aliases match your current search or filters.
            </div>
          ) : (
            <>
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[100px]">Env</TableHead>
                      <TableHead>
                        <span className="inline-flex items-center gap-1">
                          <span>Key</span>
                          <HelpTooltip fieldKey="alias_syntax" guidedMode={guidedMode} />
                        </span>
                      </TableHead>
                      <TableHead className="w-[120px]">
                        <span className="inline-flex items-center gap-1">
                          <span>Type</span>
                          <HelpTooltip fieldKey="alias_secret" guidedMode={guidedMode} />
                        </span>
                      </TableHead>
                      <TableHead>Value</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paginatedAliases.map((al) => (
                      <TableRow key={al.id}>
                        <TableCell>
                          <Badge variant={al.env === env ? "success" : "secondary"}>
                            {al.env}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs font-medium text-foreground">
                          ${`{alias.${al.name}}`}
                        </TableCell>
                        <TableCell>
                          {al.isSecret ? (
                            <Badge variant="warning" className="gap-1 text-[11px]">
                              <Lock className="size-3" aria-hidden="true" />
                              <span>Secret</span>
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[11px]">
                              Plaintext
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="max-w-[280px] font-mono text-xs text-muted-foreground">
                          <div className="truncate" title={al.isSecret ? undefined : al.value}>
                            {al.isSecret ? "••••••••" : al.value}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {onUpdateAlias && (
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => openEditDialog(al)}
                              >
                                <Pencil className="size-3" aria-hidden="true" />
                                <span>Edit</span>
                              </Button>
                            )}
                            <ConfirmAlertDialog
                              trigger={
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="outline"
                                  className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                                  aria-label={`Delete alias ${al.name}`}
                                  disabled={busy}
                                >
                                  <Trash2 className="size-3.5" aria-hidden="true" />
                                </Button>
                              }
                              title={`Delete alias "${al.name}" (${al.env})?`}
                              description="Policies referencing this alias will fail compilation until another alias with the same name is created."
                              confirmLabel="Delete Alias"
                              disabled={busy}
                              onConfirm={() => onDeleteAlias(al.id)}
                            />
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {/* Pagination Footer */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-muted-foreground">
                <div>
                  Showing{" "}
                  <span className="font-medium text-foreground">
                    {pageStartIndex + 1}–
                    {Math.min(pageStartIndex + pageSize, filteredAliases.length)}
                  </span>{" "}
                  of <span className="font-medium text-foreground">{filteredAliases.length}</span>{" "}
                  aliases
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <span>Rows per page</span>
                    <Select
                      value={String(pageSize)}
                      onValueChange={(nextSize) => {
                        setPageSize(Number(nextSize));
                        setCurrentPage(1);
                      }}
                    >
                      <SelectTrigger aria-label="Rows per page" size="sm" className="w-[72px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[10, 20, 50].map((size) => (
                          <SelectItem key={size} value={String(size)}>
                            {size}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="px-1">
                      Page <span className="font-medium text-foreground">{safePage}</span> of{" "}
                      <span className="font-medium text-foreground">{totalPages}</span>
                    </span>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      aria-label="Previous page"
                      disabled={safePage <= 1}
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      aria-label="Next page"
                      disabled={safePage >= totalPages}
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    >
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Add / Edit Alias Modal Dialog */}
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) resetDialogForm();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingAlias ? `Edit Alias (${editingAlias.env})` : `Add Alias in ${env}`}
            </DialogTitle>
            <DialogDescription>
              Values are substituted per environment at snapshot compilation time.
            </DialogDescription>
          </DialogHeader>

          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const trimmedName = name.trim().toUpperCase();
              const trimmedValue = value.trim();
              let ok: boolean | void;
              if (editingAlias && onUpdateAlias) {
                ok = await onUpdateAlias({
                  id: editingAlias.id,
                  env: editingAlias.env,
                  name: trimmedName,
                  value: trimmedValue.length > 0 ? trimmedValue : undefined,
                  isSecret,
                });
              } else {
                ok = await onCreateAlias({
                  name: trimmedName,
                  value: trimmedValue,
                  isSecret,
                });
              }
              if (ok !== false) {
                setDialogOpen(false);
                resetDialogForm();
              }
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="alias-name">
                <span>Alias Name (UPPER_SNAKE_CASE)</span>
                <HelpTooltip fieldKey="alias_syntax" guidedMode={guidedMode} />
              </Label>
              <Input
                id="alias-name"
                className="font-mono"
                value={name}
                onChange={(e) => setName(e.target.value.toUpperCase())}
                placeholder="BACKEND_BASE_URL"
                required
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="alias-value">Value for {targetEnv}</Label>
              <Input
                id="alias-value"
                type={isSecret ? "password" : "text"}
                className="font-mono"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={
                  editingAlias?.isSecret
                    ? "Leave empty to keep existing secret value"
                    : DEFAULT_UPSTREAM_URL
                }
                required={requireValueInput}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <span>Mask &amp; encrypt as secret</span>
                <HelpTooltip fieldKey="alias_secret" guidedMode={guidedMode} />
              </div>
              <Switch
                aria-label="Mask and encrypt as secret"
                checked={isSecret}
                onCheckedChange={setIsSecret}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {editingAlias ? (
                  <Pencil className="size-3.5" aria-hidden="true" />
                ) : (
                  <Plus className="size-3.5" aria-hidden="true" />
                )}
                <span>{editingAlias ? "Update Alias" : "Save Alias"}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
