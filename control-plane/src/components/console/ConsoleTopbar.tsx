"use client";

import { ChevronDown, HelpCircle, KeyRound, LogOut, Search, User, Users } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { MethodBadge } from "@/components/ui/method-badge";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type {
  ApiRecord,
  DesignerTarget,
  EnvName,
  NavSection,
  PreviewResult,
  RouteRecord,
  UserProfileRecord,
} from "../types";

function getUserInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "U";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const SECTION_LABEL_MAP: Record<NavSection, string> = {
  dashboard: "Dashboard",
  apis: "APIs",
  policies: "Policies",
  playbooks: "Playbooks & Recipes",
  templates: "Templates",
  aliases: "Aliases",
  consumers: "Consumers",
  analytics: "Analytics",
  settings: "User Settings",
};

interface ConsoleTopbarProps {
  env: EnvName;
  nav: NavSection;
  apis: ApiRecord[];
  routes: RouteRecord[];
  designerTarget: DesignerTarget;
  activeRoute: RouteRecord | null;
  draftVersion: number;
  changedCount: number;
  preview: PreviewResult | null;
  busy: boolean;
  activeActor: string;
  currentUser: UserProfileRecord | null;
  currentPrivileges: string[];
  managedUsersCount: number;
  onChangeTarget: (target: DesignerTarget) => void;
  onOpenSearch: () => void;
  onOpenGlossary: () => void;
  onReload: () => void;
  onOpenPromote: () => void;
  onOpenPublishReview: () => void;
  onOpenAccountSettings: () => void;
  onOpenUsersSettings: () => void;
  onNavigateChangePassword: () => void;
  onSignOut: () => Promise<void>;
}

export function ConsoleTopbar({
  env,
  nav,
  apis,
  routes,
  designerTarget,
  activeRoute,
  draftVersion,
  changedCount,
  preview,
  busy,
  activeActor,
  currentUser,
  currentPrivileges,
  managedUsersCount,
  onChangeTarget,
  onOpenSearch,
  onOpenGlossary,
  onReload,
  onOpenPromote,
  onOpenPublishReview,
  onOpenAccountSettings,
  onOpenUsersSettings,
  onNavigateChangePassword,
  onSignOut,
}: ConsoleTopbarProps) {
  const displayName = currentUser?.displayName || activeActor;
  const activeApiForBreadcrumb =
    designerTarget.kind === "API"
      ? apis.find((a) => a.id === designerTarget.apiId) ?? null
      : activeRoute
        ? apis.find((a) => a.id === activeRoute.apiId) ?? null
        : null;
  void routes;
  void onChangeTarget;

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b bg-background/95 px-4 backdrop-blur-xs">
      {/* Left: Sidebar Trigger & Breadcrumb */}
      <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
        <SidebarTrigger />
        <Separator orientation="vertical" className="h-4" />

        {nav === "policies" ? (
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem className="hidden sm:inline-flex">
                <span>Policies</span>
              </BreadcrumbItem>
              <BreadcrumbSeparator className="hidden sm:inline-flex" />
              <BreadcrumbItem>
                {activeRoute ? (
                  <MethodBadge method={activeRoute.method} />
                ) : designerTarget.kind === "API" ? (
                  <Badge
                    variant="outline"
                    className="border-sky-200 bg-sky-50 font-mono text-[11px] font-semibold text-sky-700"
                  >
                    API
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className="border-violet-200 bg-violet-50 font-mono text-[11px] font-semibold text-violet-700"
                  >
                    GLOBAL
                  </Badge>
                )}
              </BreadcrumbItem>
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage
                  className={cn(
                    "max-w-[260px] truncate sm:max-w-[340px]",
                    activeRoute && "font-mono text-xs"
                  )}
                  title={
                    activeRoute
                      ? `${activeRoute.method} ${activeRoute.pathPattern}`
                      : activeApiForBreadcrumb
                        ? activeApiForBreadcrumb.name
                        : "Global Gateway Defaults"
                  }
                >
                  {activeRoute
                    ? activeRoute.pathPattern
                    : activeApiForBreadcrumb
                      ? activeApiForBreadcrumb.name
                      : "Global Gateway Defaults"}
                </BreadcrumbPage>
              </BreadcrumbItem>
              <BreadcrumbItem className="hidden md:inline-flex">
                <Badge variant="secondary" className="text-[11px]">
                  {env}
                </Badge>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        ) : nav === "dashboard" ? (
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <span>System</span>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>Dashboard</BreadcrumbPage>
              </BreadcrumbItem>
              <BreadcrumbItem>
                <Badge variant="secondary" className="text-[11px]">
                  {env}
                </Badge>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        ) : (
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <span>Gateway</span>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage className="truncate">{SECTION_LABEL_MAP[nav]}</BreadcrumbPage>
              </BreadcrumbItem>
              <BreadcrumbItem>
                <Badge variant="secondary" className="text-[11px]">
                  {env}
                </Badge>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        )}
      </div>

      {/* Center: Global Search Anything Trigger */}
      <div className="flex shrink-0 items-center justify-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenSearch}
              aria-label="Search anything (Cmd+K)"
              className="h-8 w-8 justify-center gap-2 rounded-full bg-muted/40 px-0 text-xs font-normal text-muted-foreground shadow-none transition-colors hover:bg-muted/80 hover:text-foreground sm:w-52 sm:justify-between sm:px-3 lg:w-64 xl:w-72"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Search className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden truncate sm:inline">Search anything...</span>
              </span>
              <Kbd className="hidden sm:inline-flex">⌘K</Kbd>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Search APIs, routes, policies, consumers, aliases, and pages (Cmd+K)</TooltipContent>
        </Tooltip>
      </div>

      {/* Right: Actions & Account */}
      <div className="flex shrink-0 items-center justify-end gap-2 xl:flex-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onOpenGlossary}
              aria-label="Open Quick Glossary"
              className="hidden sm:inline-flex"
            >
              <HelpCircle className="size-3.5" aria-hidden="true" />
              <span>Help</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Open API Gateway Quick Glossary</TooltipContent>
        </Tooltip>

        <Badge
          variant="outline"
          className="hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium xl:inline-flex"
        >
          <span
            className={cn(
              "size-2 rounded-full",
              preview && !preview.valid ? "bg-amber-500" : "bg-emerald-500"
            )}
          />
          <span>v{draftVersion} Draft</span>
        </Badge>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="hidden md:inline-flex"
          disabled={busy}
          onClick={onReload}
        >
          Cancel
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="hidden sm:inline-flex"
          disabled={busy}
          onClick={onOpenPromote}
        >
          Promote Env
        </Button>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={onOpenPublishReview}
            >
              <span>Publish v{draftVersion}</span>
              {changedCount > 0 && (
                <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary-foreground/20 px-1.5 text-[11px] font-semibold">
                  {changedCount}
                </span>
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {changedCount > 0
              ? `Review ${changedCount} pending ${changedCount === 1 ? "change" : "changes"} before publishing`
              : "Review & publish snapshot to Data Plane"}
          </TooltipContent>
        </Tooltip>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-2 pl-1.5 pr-2"
              aria-label="Account menu"
            >
              <Avatar className="size-6">
                <AvatarFallback className="text-[10px]">
                  {getUserInitials(displayName)}
                </AvatarFallback>
              </Avatar>
              <span className="hidden max-w-[110px] truncate text-xs font-medium md:inline">
                {displayName}
              </span>
              <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel className="flex flex-col gap-1 py-2">
              <div className="text-xs font-semibold text-foreground">{displayName}</div>
              <div className="truncate font-mono text-[11px] font-normal text-muted-foreground">
                @{currentUser?.username || activeActor}
                {currentUser?.email ? ` · ${currentUser.email}` : ""}
              </div>
              {currentPrivileges.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {currentPrivileges.slice(0, 3).map((priv) => (
                    <Badge key={priv} variant="secondary" className="font-mono text-[9px]">
                      {priv}
                    </Badge>
                  ))}
                  {currentPrivileges.length > 3 && (
                    <Badge variant="secondary" className="text-[9px]">
                      +{currentPrivileges.length - 3}
                    </Badge>
                  )}
                </div>
              )}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onOpenAccountSettings}>
              <User className="size-3.5" aria-hidden="true" />
              <span>My Account &amp; Password</span>
            </DropdownMenuItem>
            {currentPrivileges.includes("MANAGE_SECURITY") && (
              <DropdownMenuItem onClick={onOpenUsersSettings}>
                <Users className="size-3.5" aria-hidden="true" />
                <span>Manage Users ({managedUsersCount})</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={onNavigateChangePassword}>
              <KeyRound className="size-3.5" aria-hidden="true" />
              <span>Change Password</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => void onSignOut()}>
              <LogOut className="size-3.5" aria-hidden="true" />
              <span>Sign Out</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
