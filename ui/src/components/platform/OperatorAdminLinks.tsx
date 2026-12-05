'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { PLATFORM_NAV_ITEMS } from '@/components/platform/PlatformNav';
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar';
import { useStaffRole } from '@/lib/auth/staff';
import { cn } from '@/lib/utils';

/**
 * Staff-only ADMIN navigation section mounted inside `AppSidebar`.
 *
 * Kept in its own module rather than embedding platform nav definitions inside
 * `AppSidebar.tsx` so upstream changes to `AppSidebar` remain easy to merge
 * while giving `superadmin` (and scoped staff roles) one-click access back to
 * `/superadmin` and `/platform/*` from the operator shell (NAV-1).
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
    <SidebarGroup className="mt-6">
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
