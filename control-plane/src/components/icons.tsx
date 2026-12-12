"use client";

import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  Blocks,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  FileCode2,
  GitFork,
  KeyRound,
  LayoutDashboard,
  LineChart,
  Lock,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  SquarePen,
  Users,
  Waypoints,
} from "lucide-react";

export function BrandLogoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M7 4h6.5a5.5 5.5 0 0 1 0 11H10v5H7V4Z" fill="currentColor" />
      <circle cx="15.5" cy="9.5" r="2" fill="var(--primary)" />
    </svg>
  );
}

export function ChevronDownIcon({ size = 14 }: { size?: number }) {
  return <ChevronDown size={size} strokeWidth={1.85} aria-hidden="true" />;
}

export function NavApisIcon() {
  return <Blocks size={16} strokeWidth={1.75} aria-hidden="true" />;
}

export function NavPoliciesIcon() {
  return <Waypoints size={16} strokeWidth={1.75} aria-hidden="true" />;
}

export function NavTemplatesIcon() {
  return <FileCode2 size={16} strokeWidth={1.75} aria-hidden="true" />;
}

export function NavAliasesIcon() {
  return <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />;
}

export function NavConsumersIcon() {
  return <Users size={16} strokeWidth={1.75} aria-hidden="true" />;
}

export function NavAnalyticsIcon() {
  return <LineChart size={16} strokeWidth={1.75} aria-hidden="true" />;
}

export function NavSettingsIcon() {
  return <Settings size={16} strokeWidth={1.75} aria-hidden="true" />;
}

export function StageIcon({ stage, size = 17 }: { stage: number; size?: number }) {
  switch (stage) {
    case 1:
      return <ShieldAlert size={size} strokeWidth={1.85} aria-hidden="true" />;
    case 2:
      return <Lock size={size} strokeWidth={1.85} aria-hidden="true" />;
    case 3:
      return <KeyRound size={size} strokeWidth={1.85} aria-hidden="true" />;
    case 4:
      return <SlidersHorizontal size={size} strokeWidth={1.85} aria-hidden="true" />;
    case 5:
      return <GitFork size={size} strokeWidth={1.85} aria-hidden="true" />;
    case 6:
      return <Activity size={size} strokeWidth={1.85} aria-hidden="true" />;
    case 7:
      return <ArrowLeftRight size={size} strokeWidth={1.85} aria-hidden="true" />;
    default:
      return <AlertCircle size={size} strokeWidth={1.85} aria-hidden="true" />;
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
  return <BookMarked size={16} strokeWidth={1.75} aria-hidden="true" />;
}

export function NavDashboardIcon() {
  return <LayoutDashboard size={16} strokeWidth={1.75} aria-hidden="true" />;
}
