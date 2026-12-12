"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmAlertDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ApiRecord, PolicyTemplateRecord } from "./types";

const DEFAULT_TEMPLATE_POLICIES = JSON.stringify(
  [
    {
      stage: 2,
      policy_type: "TRANSPORT",
      config_json: { require_https: true },
      enabled: true,
    },
    {
      stage: 3,
      policy_type: "IDENTIFY_AND_AUTHORIZE",
      config_json: {
        methods: ["API_KEY"],
        lookup_mode: "REGISTERED_APPS",
        api_key_header: "x-api-key",
        allowed_app_ids: [],
      },
      enabled: true,
    },
    {
      stage: 6,
      policy_type: "TRAFFIC_MONITORING",
      config_json: {
        rate_limits: [{ key_by: "APPLICATION", limit: 100, window_secs: 60 }],
        log_invocation: { enabled: true },
      },
      enabled: true,
    },
    {
      stage: 7,
      policy_type: "RESPONSE_PROCESSING",
      config_json: {
        cors: { allow_origins: ["*"], allow_methods: ["GET", "POST"] },
        strip_headers: ["Server", "X-Powered-By"],
      },
      enabled: true,
    },
  ],
  null,
  2
);

interface TemplatesViewProps {
  templates: PolicyTemplateRecord[];
  apis: ApiRecord[];
  busy: boolean;
  onCreateTemplate: (input: {
    name: string;
    description: string;
    policiesText: string;
  }) => Promise<void>;
  onDeleteTemplate: (id: string) => Promise<void>;
  onApplyTemplate: (template: PolicyTemplateRecord, apiId: string) => Promise<void>;
}

export default function TemplatesView({
  templates,
  apis,
  busy,
  onCreateTemplate,
  onDeleteTemplate,
  onApplyTemplate,
}: TemplatesViewProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState(
    "Standard external API protection: HTTPS, API Key auth, 100 RPM rate limit, and CORS."
  );
  const [policiesText, setPoliciesText] = useState(DEFAULT_TEMPLATE_POLICIES);
  const [targetApiByTemplate, setTargetApiByTemplate] = useState<Record<string, string>>({});

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          Policy Templates
        </h1>
        <p className="text-xs text-muted-foreground">
          Create reusable multi-stage policy bundles and apply them across APIs in one click.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Create Policy Template</CardTitle>
            <CardDescription>
              Define a JSON array of pipeline stages to reuse across multiple APIs.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-col gap-4"
              onSubmit={async (e) => {
                e.preventDefault();
                await onCreateTemplate({ name, description, policiesText });
                setName("");
              }}
            >
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-name">Template Name</Label>
                <Input
                  id="tpl-name"
                  placeholder="Public External API Standard"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="tpl-desc">Description</Label>
                <Input
                  id="tpl-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="tpl-json">Stages Bundle (JSON Array)</Label>
                <Textarea
                  id="tpl-json"
                  className="min-h-[240px] font-mono text-xs"
                  value={policiesText}
                  onChange={(e) => setPoliciesText(e.target.value)}
                  required
                />
              </div>

              <Button type="submit" disabled={busy} className="w-fit">
                Save Template
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Saved Templates ({templates.length})</CardTitle>
            <CardDescription>
              Apply any saved bundle directly to an API scope.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {templates.length === 0 ? (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                No templates saved yet. Create a reusable policy bundle on the left.
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {templates.map((tpl) => {
                  const chosenApiId = targetApiByTemplate[tpl.id] ?? apis[0]?.id ?? "";
                  return (
                    <div
                      key={tpl.id}
                      className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-foreground">
                            {tpl.name}
                          </div>
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            {tpl.description || "No description"}
                          </div>
                        </div>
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
                          title={`Delete template "${tpl.name}"?`}
                          description="Existing policies already applied to APIs will remain intact, but this reusable bundle will be removed."
                          confirmLabel="Delete Template"
                          disabled={busy}
                          onConfirm={() => onDeleteTemplate(tpl.id)}
                        />
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {tpl.policiesJson.map((p, idx) => (
                          <Badge key={idx} variant="secondary" className="font-mono text-[10px]">
                            Stage {p.stage}: {p.policy_type}
                          </Badge>
                        ))}
                      </div>

                      <div className="flex items-center gap-2">
                        <Select
                          value={chosenApiId || undefined}
                          onValueChange={(nextVal) =>
                            setTargetApiByTemplate((prev) => ({
                              ...prev,
                              [tpl.id]: nextVal,
                            }))
                          }
                          disabled={apis.length === 0}
                        >
                          <SelectTrigger size="sm" className="flex-1 bg-background">
                            <SelectValue placeholder="No APIs available" />
                          </SelectTrigger>
                          <SelectContent>
                            {apis.map((api) => (
                              <SelectItem key={api.id} value={api.id}>
                                {api.name} ({api.basePath})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <Button
                          type="button"
                          size="sm"
                          disabled={busy || !chosenApiId}
                          onClick={() => void onApplyTemplate(tpl, chosenApiId)}
                        >
                          Apply to API
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
