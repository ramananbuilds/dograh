'use client';

import {
  Activity,
  AudioLines,
  Bot,
  CreditCard,
  ServerCog,
  Shield,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar';
import { type StaffRole, useStaffRole } from '@/lib/auth/staff';
import { cn } from '@/lib/utils';

export interface PlatformNavItem {
  title: string;
  url: string;
  icon: typeof Shield;
  exact?: boolean;
  allowedRoles: readonly StaffRole[];
}

export const PLATFORM_NAV_ITEMS: readonly PlatformNavItem[] = [
  {
    title: 'Superadmin',
    url: '/superadmin',
    icon: Shield,
    exact: true,
    allowedRoles: ['superadmin'],
  },
  {
    title: 'All runs',
    url: '/superadmin/runs',
    icon: Activity,
    allowedRoles: ['superadmin', 'support'],
  },
  {
    title: 'Provisioning',
    url: '/platform/provisioning',
    icon: ServerCog,
    allowedRoles: ['superadmin'],
  },
  {
    title: 'Agent Builder',
    url: '/platform/provider-connections',
    icon: Bot,
    allowedRoles: ['superadmin'],
  },
  {
    title: 'Voice catalog',
    url: '/platform/voice-catalog',
    icon: AudioLines,
    allowedRoles: ['superadmin'],
  },
  {
    title: 'Platform billing',
    url: '/platform/billing',
    icon: CreditCard,
    allowedRoles: ['superadmin', 'billing'],
  },
  {
    title: 'Staff roles',
    url: '/platform/staff',
    icon: Users,
    allowedRoles: ['superadmin'],
  },
];

/**
 * Staff-only ADMIN navigation section mounted inside `AppSidebar`.
 *
 * Kept in its own module rather than embedding platform nav definitions inside
 * `AppSidebar.tsx` so upstream changes to `AppSidebar` remain easy to merge
 * while keeping `/superadmin` and `/platform/*` inside the unified operator
 * sidebar (NAV-1).
 */
export function OperatorAdminLinks() {
  const pathname = usePathname();
  const { state, isMobile, setOpenMobile } = useSidebar();
  const { staffRole } = useStaffRole();

  if (!staffRole) {
    return null;
  }

  const visibleItems = PLATFORM_NAV_ITEMS.filter((item) =>
    item.allowedRoles.includes(staffRole),
  );
  if (visibleItems.length === 0) {
    return null;
  }

  const isCollapsed = !isMobile && state === 'collapsed';

  return (
    <SidebarGroup className={isCollapsed ? 'mt-1' : 'mt-6'}>
      <SidebarGroupLabel
        className={cn(
          'notranslate text-xs font-semibold uppercase tracking-wider text-muted-foreground',
          isCollapsed && 'hidden',
        )}
        translate="no"
      >
        ADMIN
      </SidebarGroupLabel>
      <SidebarMenu>
        {visibleItems.map((item) => {
          const active = item.exact
            ? pathname === item.url
            : pathname.startsWith(item.url);
          return (
            <SidebarMenuItem key={item.url}>
              <SidebarMenuButton
                asChild
                isActive={active}
                tooltip={item.title}
                className={cn(
                  'transition-colors',
                  isCollapsed && 'justify-center px-0',
                  active &&
                    'bg-cta/15 text-sidebar-accent-foreground font-medium hover:bg-cta/20',
                )}
              >
                <Link
                  href={item.url}
                  onClick={() => {
                    if (isMobile) setOpenMobile(false);
                  }}
                  className={cn(
                    'flex items-center gap-2',
                    isCollapsed && 'w-full justify-center gap-0',
                  )}
                >
                  <item.icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      active &&
                        'text-cta drop-shadow-[0_0_6px_rgba(59,130,246,0.6)]',
                    )}
                  />
                  <span
                    className={cn(
                      'notranslate min-w-0 flex-1 truncate',
                      isCollapsed && 'sr-only',
                    )}
                    translate="no"
                  >
                    {item.title}
                  </span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}
