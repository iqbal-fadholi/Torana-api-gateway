"use client";

import { AlertTriangle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { EnvName } from "../types";

export interface PromotePreflightState {
  ready: boolean;
  sourceEnv: EnvName;
  targetEnv: EnvName;
  requiredAliases: string[];
  presentAliases: string[];
  missingAliases: Array<{ name: string; existsInSource: boolean }>;
  compilerErrors: string[];
}

interface PromoteEnvironmentDialogProps {
  open: boolean;
  sourceEnv: EnvName;
  targetEnv: EnvName;
  preflight: PromotePreflightState | null;
  busy: boolean;
  onClose: () => void;
  onChangeSourceEnv: (env: EnvName) => void;
  onChangeTargetEnv: (env: EnvName) => void;
  onConfigureMissingAliases: () => void;
  onRecheck: () => void;
  onExecutePromote: () => Promise<void>;
}

export function PromoteEnvironmentDialog({
  open,
  sourceEnv,
  targetEnv,
  preflight,
  busy,
  onClose,
  onChangeSourceEnv,
  onChangeTargetEnv,
  onConfigureMissingAliases,
  onRecheck,
  onExecutePromote,
}: PromoteEnvironmentDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl" aria-label="Promote Environment Wizard">
        <DialogHeader>
          <DialogTitle>
            Promote Environment ({sourceEnv} → {targetEnv})
          </DialogTitle>
          <DialogDescription>
            Pre-flight validates all <code className="font-mono">{"${alias.*}"}</code> values in{" "}
            {targetEnv} before publishing.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>Source Environment</Label>
            <Select
              value={sourceEnv}
              onValueChange={(v) => onChangeSourceEnv(v as EnvName)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="DEV">DEV</SelectItem>
                <SelectItem value="STAGING">STAGING</SelectItem>
                <SelectItem value="PROD">PROD</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>Target Environment</Label>
            <Select
              value={targetEnv}
              onValueChange={(v) => onChangeTargetEnv(v as EnvName)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="STAGING">STAGING</SelectItem>
                <SelectItem value="PROD">PROD</SelectItem>
                <SelectItem value="DEV">DEV</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {preflight && (
          <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <strong className="text-xs font-semibold text-foreground">
                Pre-Flight Alias &amp; Compiler Check
              </strong>
              <Badge variant={preflight.ready ? "success" : "destructive"}>
                {preflight.ready ? "Ready to Promote" : "Blocked"}
              </Badge>
            </div>

            {preflight.requiredAliases.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No <code className="font-mono">{"${alias.*}"}</code> variables referenced by active
                policies.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {preflight.requiredAliases.map((name) => {
                  const isMissing = preflight.missingAliases.some((m) => m.name === name);
                  return (
                    <div
                      key={name}
                      className="flex items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs"
                    >
                      <code className="font-mono">{`\${alias.${name}}`}</code>
                      <Badge variant={isMissing ? "destructive" : "success"} className="text-[10px]">
                        {isMissing ? `Missing in ${preflight.targetEnv}` : "Configured"}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            )}

            {preflight.compilerErrors.length > 0 && (
              <Alert variant="destructive">
                <AlertTriangle className="size-4" aria-hidden="true" />
                <AlertTitle>Compiler Errors:</AlertTitle>
                <AlertDescription>
                  <ul className="list-disc space-y-1 pl-4">
                    {preflight.compilerErrors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}

        <DialogFooter className="flex-wrap gap-2">
          {preflight && preflight.missingAliases.length > 0 && (
            <Button type="button" variant="outline" onClick={onConfigureMissingAliases}>
              Configure Aliases in {targetEnv}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onRecheck} disabled={busy}>
            Re-check
          </Button>
          <Button
            type="button"
            disabled={busy || !preflight?.ready}
            onClick={() => void onExecutePromote()}
          >
            Promote &amp; Publish to {targetEnv}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
