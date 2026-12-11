"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ShieldCheck } from "lucide-react";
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
    <main className="gw-auth-page">
      <div className="gw-auth-container">
        <div className="gw-auth-brand">
          <div className="gw-auth-logo-row">
            <span className="gw-auth-logo-mark" aria-hidden="true">
              <BrandLogoIcon />
            </span>
            <div>
              <div className="gw-auth-brand-name">Custom API Gateway</div>
              <div className="gw-auth-brand-sub">Control Plane</div>
            </div>
          </div>

          <div className="gw-auth-status-pill" aria-live="polite">
            <span
              className={`gw-auth-status-dot ${
                status === null
                  ? "checking"
                  : status.gatewayStatus === "ONLINE"
                    ? "online"
                    : "offline"
              }`}
            />
            <span>
              {status === null
                ? "Checking gateway…"
                : status.gatewayStatus === "ONLINE"
                  ? "Data Plane Online"
                  : "Control Plane Ready · Data Plane Offline"}
            </span>
          </div>
        </div>

        <section className="gw-auth-card" aria-label={title}>
          <div className="gw-auth-card-head">
            {badge && <span className="gw-auth-badge">{badge}</span>}
            <h1 className="gw-auth-title">{title}</h1>
            <p className="gw-auth-subtitle">{subtitle}</p>
          </div>

          {children}
        </section>

        {footer ? (
          <div className="gw-auth-footer">{footer}</div>
        ) : (
          <div className="gw-auth-footer">
            <ShieldCheck size={13} aria-hidden="true" />
            <span>Protected by signed HttpOnly sessions &amp; RBAC audit logging</span>
          </div>
        )}
      </div>
    </main>
  );
}
