"use client";

import { HelpCircle } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  BrandLogoIcon,
  NavAliasesIcon,
  NavAnalyticsIcon,
  NavApisIcon,
  NavConsumersIcon,
  NavDashboardIcon,
  NavPlaybooksIcon,
  NavPoliciesIcon,
  NavSettingsIcon,
  NavTemplatesIcon,
} from "../icons";
import type { EnvName, NavSection } from "../types";

interface ConsoleSidebarProps {
  env: EnvName;
  nav: NavSection;
  onChangeEnv: (env: EnvName) => void;
  onChangeNav: (nav: NavSection) => void;
  onOpenGlossary: () => void;
}

const PRIMARY_NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.ComponentType;
}> = [
  { id: "dashboard", label: "Dashboard", icon: NavDashboardIcon },
  { id: "apis", label: "APIs", icon: NavApisIcon },
  { id: "policies", label: "Policies", icon: NavPoliciesIcon },
  { id: "playbooks", label: "Playbooks", icon: NavPlaybooksIcon },
  { id: "templates", label: "Templates", icon: NavTemplatesIcon },
  { id: "aliases", label: "Aliases", icon: NavAliasesIcon },
  { id: "consumers", label: "Consumers", icon: NavConsumersIcon },
  { id: "analytics", label: "Analytics", icon: NavAnalyticsIcon },
];

export function ConsoleSidebar({
  env,
  nav,
  onChangeEnv,
  onChangeNav,
  onOpenGlossary,
}: ConsoleSidebarProps) {
  const { state, isMobile, setOpenMobile } = useSidebar();
  const collapsed = state === "collapsed" && !isMobile;

  function selectNav(next: NavSection) {
    onChangeNav(next);
    if (isMobile) setOpenMobile(false);
  }

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="border-b border-sidebar-border">
        <div className="flex items-center gap-2">
          <span
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs"
            aria-hidden="true"
          >
            <BrandLogoIcon />
          </span>
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <Select
                value={env}
                onValueChange={(v) => onChangeEnv(v as EnvName)}
              >
                <SelectTrigger
                  aria-label="Organization and Environment"
                  size="sm"
                  className="h-8 w-full bg-background text-xs font-medium"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="DEV">Org. · DEV</SelectItem>
                  <SelectItem value="STAGING">Org. · STAGING</SelectItem>
                  <SelectItem value="PROD">Org. · PROD</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Control Plane</SidebarGroupLabel>
          <SidebarGroupContent>
            <nav aria-label="Primary Navigation">
              <SidebarMenu>
                {PRIMARY_NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <SidebarMenuItem key={item.id}>
                      <SidebarMenuButton
                        type="button"
                        isActive={nav === item.id}
                        tooltip={item.label}
                        onClick={() => selectNav(item.id)}
                      >
                        <Icon />
                        {!collapsed && <span className="truncate">{item.label}</span>}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              type="button"
              tooltip="Glossary (Cmd+K)"
              aria-label="Help and Quick Glossary"
              onClick={() => {
                if (isMobile) setOpenMobile(false);
                onOpenGlossary();
              }}
            >
              <HelpCircle className="size-4" aria-hidden="true" />
              {!collapsed && <span className="truncate">Glossary (Cmd+K)</span>}
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              type="button"
              isActive={nav === "settings"}
              tooltip="User Settings"
              onClick={() => selectNav("settings")}
            >
              <NavSettingsIcon />
              {!collapsed && <span className="truncate">User Settings</span>}
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
