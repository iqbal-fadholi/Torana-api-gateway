"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { BrandLogoIcon } from "./icons";

interface AuthShellProps {
  title: string;
  subtitle: string;
  badge?: string;
  children: ReactNode;
  footer?: ReactNode;
}

interface GatewayAuthStatus {
  controlPlaneOk: boolean;
  gatewayStatus: "ONLINE" | "OFFLINE";
}

export default function AuthShell({
  title,
  subtitle,
  badge,
  children,
  footer,
}: AuthShellProps) {
  const [status, setStatus] = useState<GatewayAuthStatus | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/v1/auth/status", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: GatewayAuthStatus | null) => {
        if (active && data) {
          setStatus(data);
        }
      })
      .catch(() => {
        // Non-blocking status pill
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-zinc-50 px-4 py-10">
      <div className="flex w-full max-w-[440px] flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs"
              aria-hidden="true"
            >
              <BrandLogoIcon />
            </span>
            <div>
              <div className="text-sm font-semibold tracking-tight text-foreground">
                Custom API Gateway
              </div>
              <div className="text-xs text-muted-foreground">Control Plane</div>
            </div>
          </div>

          <Badge
            variant="outline"
            className="gap-1.5 rounded-full bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground"
            aria-live="polite"
          >
            <span
              className={cn(
                "size-2 rounded-full",
                status === null
                  ? "bg-zinc-400 animate-pulse"
                  : status.gatewayStatus === "ONLINE"
                    ? "bg-emerald-500"
                    : "bg-amber-500"
              )}
            />
            <span>
              {status === null
                ? "Checking gateway…"
                : status.gatewayStatus === "ONLINE"
                  ? "Data Plane Online"
                  : "Control Plane Ready · Data Plane Offline"}
            </span>
          </Badge>
        </div>

        <Card className="gap-5 py-6 shadow-sm" aria-label={title}>
          <CardHeader className="px-6">
            {badge && (
              <Badge variant="secondary" className="mb-1 w-fit text-[11px]">
                {badge}
              </Badge>
            )}
            <CardTitle className="text-xl">{title}</CardTitle>
            <CardDescription className="text-xs leading-relaxed">
              {subtitle}
            </CardDescription>
          </CardHeader>

          <CardContent className="flex flex-col gap-4 px-6">{children}</CardContent>
        </Card>

        {footer ? (
          <div className="flex items-center justify-center text-xs text-muted-foreground">
            {footer}
          </div>
        ) : (
          <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck size={13} aria-hidden="true" />
            <span>Protected by signed HttpOnly sessions &amp; RBAC audit logging</span>
          </div>
        )}
      </div>
    </main>
  );
}
