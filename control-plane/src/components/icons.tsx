"use client";

import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  GitFork,
  KeyRound,
  LayoutDashboard,
  Lock,
  ShieldAlert,
  SlidersHorizontal,
  SquarePen,
} from "lucide-react";

export function BrandLogoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M7 4h6.5a5.5 5.5 0 0 1 0 11H10v5H7V4Z"
        fill="currentColor"
      />
      <circle cx="15.5" cy="9.5" r="2" fill="#111827" />
    </svg>
  );
}

export function ChevronDownIcon({ size = 14 }: { size?: number }) {
  return <ChevronDown size={size} strokeWidth={1.85} aria-hidden="true" />;
}

export function NavApisIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="3" y="3" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="11" y="3" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="3" y="11" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="11" y="11" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function NavPoliciesIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M12.5 3.5 16.5 7.5 7.5 16.5H3.5v-4l9-9Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="m10.5 5.5 4 4" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function NavTemplatesIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M6 3h7l3 3v10a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M8 9h5M8 12.5h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function NavAliasesIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M4 7h11m0 0-3-3m3 3-3 3M16 13H5m0 0 3-3m-3 3 3 3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NavConsumersIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="8" cy="7" r="2.75" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M3.5 16c.5-2.6 2.3-4 4.5-4s4 1.4 4.5 4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="14" cy="8" r="2" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M13.5 12.2c1.6.3 2.8 1.4 3.2 3.3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function NavAnalyticsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M3.5 15.5h13M5.5 12l3.5-3.5 2.5 2 4-5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NavSettingsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="2.5" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M10 3.2v1.6m0 10.4v1.6m6.8-6.8h-1.6M4.8 10H3.2m11.6-4.8-1.1 1.1M6.3 13.7l-1.1 1.1m9.6 0-1.1-1.1M6.3 6.3 5.2 5.2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function StageIcon({ stage }: { stage: number }) {
  switch (stage) {
    case 1:
      return <ShieldAlert size={17} strokeWidth={1.85} aria-hidden="true" />;
    case 2:
      return <Lock size={17} strokeWidth={1.85} aria-hidden="true" />;
    case 3:
      return <KeyRound size={17} strokeWidth={1.85} aria-hidden="true" />;
    case 4:
      return <SlidersHorizontal size={17} strokeWidth={1.85} aria-hidden="true" />;
    case 5:
      return <GitFork size={17} strokeWidth={1.85} aria-hidden="true" />;
    case 6:
      return <Activity size={17} strokeWidth={1.85} aria-hidden="true" />;
    case 7:
      return <ArrowLeftRight size={17} strokeWidth={1.85} aria-hidden="true" />;
    default:
      return <AlertCircle size={17} strokeWidth={1.85} aria-hidden="true" />;
  }
}

export function CheckCircleIcon() {
  return <CheckCircle2 size={15} strokeWidth={2} aria-hidden="true" />;
}

export function AlertIcon() {
  return <AlertTriangle size={15} strokeWidth={2} aria-hidden="true" />;
}

export function EditBoxIcon() {
  return <SquarePen size={14} strokeWidth={1.8} aria-hidden="true" />;
}

export function NavPlaybooksIcon() {
  return <BookMarked size={16} strokeWidth={1.7} aria-hidden="true" />;
}

export function NavDashboardIcon() {
  return <LayoutDashboard size={16} strokeWidth={1.8} aria-hidden="true" />;
}
