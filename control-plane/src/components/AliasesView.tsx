"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmAlertDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          Environment Aliases ({env})
        </h1>
        <p className="text-xs text-muted-foreground">
          Define portable environment variables referenced in policies as{" "}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
            ${"{alias.NAME}"}
          </code>
          .
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Add / Update Alias in {env}</CardTitle>
            <CardDescription>
              Values are substituted per environment at snapshot compilation time.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-col gap-4"
              onSubmit={async (e) => {
                e.preventDefault();
                await onCreateAlias({ name, value, isSecret });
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
                  placeholder="PAYMENT_BACKEND_URL"
                  required
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="alias-value">Value for {env}</Label>
                <Input
                  id="alias-value"
                  type={isSecret ? "password" : "text"}
                  className="font-mono"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  required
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

              <Button type="submit" disabled={busy} className="w-fit">
                Save Alias
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">
              All Aliases ({envAliases.length} in {env} / {aliases.length} total)
            </CardTitle>
            <CardDescription>
              Active environment aliases are highlighted for quick promotion checks.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {aliases.length === 0 ? (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                No environment aliases configured yet.
              </div>
            ) : (
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Env</TableHead>
                      <TableHead>Key</TableHead>
                      <TableHead>Value</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {aliases.map((al) => (
                      <TableRow key={al.id}>
                        <TableCell>
                          <Badge variant={al.env === env ? "success" : "secondary"}>
                            {al.env}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          ${`{alias.${al.name}}`}
                        </TableCell>
                        <TableCell className="max-w-[180px] truncate font-mono text-xs text-muted-foreground">
                          {al.isSecret ? "••••••••" : al.value}
                        </TableCell>
                        <TableCell className="text-right">
                          <ConfirmAlertDialog
                            trigger={
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                                disabled={busy}
                              >
                                <Trash2 className="size-3" aria-hidden="true" />
                                <span>Delete</span>
                              </Button>
                            }
                            title={`Delete alias "${al.name}" (${al.env})?`}
                            description="Policies referencing this alias will fail compilation until another alias with the same name is created."
                            confirmLabel="Delete Alias"
                            disabled={busy}
                            onConfirm={() => onDeleteAlias(al.id)}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
