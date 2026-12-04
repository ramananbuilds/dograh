'use client';

import {
  Activity,
  AudioLines,
  CreditCard,
  LogOut,
  Plug,
  ServerCog,
  Shield,
  Users,
  Workflow,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { BrandLogo } from '@/components/BrandLogo';
import ThemeToggle from '@/components/ThemeSwitcher';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAuth } from '@/lib/auth';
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
    title: 'Provider connections',
    url: '/platform/provider-connections',
    icon: Plug,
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
 * Dedicated navigation shell for platform staff and superadmin surfaces.
 *
 * Kept separate from `AppSidebar.tsx` so upstream sidebar changes never
 * conflict (REBRAND-AND-UPSTREAM-STRATEGY.md §2.3) and platform staff do not
 * get bounced by org-level routes when operating across client orgs.
 */
export function PlatformNav({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const { staffRole } = useStaffRole();

  const visibleItems = staffRole
    ? PLATFORM_NAV_ITEMS.filter((item) => item.allowedRoles.includes(staffRole))
    : PLATFORM_NAV_ITEMS;

  const email =
    (user as { email?: string } | undefined)?.email ??
    (user as { primaryEmail?: string } | undefined)?.primaryEmail ??
    '';

  const initials =
    email
      .split(/[\s@]/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || 'S';

  return (
    <div className="flex min-h-screen w-full">
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-border/60 bg-sidebar">
        <div className="flex h-14 items-center justify-between gap-2 px-4">
          <Link href="/superadmin" className="flex items-center gap-2">
            <BrandLogo mark className="h-5" />
            <span className="text-sm font-semibold tracking-tight">
              Dograh Platform
            </span>
          </Link>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-2">
          {visibleItems.map((item) => {
            const active = item.exact
              ? pathname === item.url
              : pathname.startsWith(item.url);
            return (
              <Link
                key={item.url}
                href={item.url}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2.5 py-2 text-sm transition-colors',
                  active
                    ? 'bg-cta/15 font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <item.icon className="size-4 shrink-0" />
                <span className="truncate">{item.title}</span>
              </Link>
            );
          })}

          {staffRole === 'superadmin' && (
            <div className="pt-4">
              <div className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                Workspace
              </div>
              <Link
                href="/workflow"
                className="flex items-center gap-2 rounded-md px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Workflow className="size-4 shrink-0" />
                <span className="truncate">Operator shell</span>
              </Link>
            </div>
          )}
        </nav>

        <div className="space-y-1 p-2">
          <div className="flex items-center justify-between gap-1 rounded-lg border border-border/60 bg-muted/30 p-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Account menu"
                  className="flex h-8 w-8 items-center justify-center rounded-full border border-border/80 bg-muted/40 text-xs font-medium transition-colors hover:bg-muted/60"
                >
                  {initials}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-56">
                <DropdownMenuLabel className="font-normal">
                  {email && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {email}
                    </span>
                  )}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => void logout()}
                  className="cursor-pointer"
                >
                  <LogOut className="mr-2 size-4" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <Tooltip>
              <TooltipTrigger asChild>
                <ThemeToggle
                  showLabel={false}
                  className="h-7 w-7 rounded-lg hover:bg-accent hover:text-accent-foreground"
                />
              </TooltipTrigger>
              <TooltipContent side="top">
                <p>Toggle theme</p>
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </aside>

      <main className="app-surface min-w-0 flex-1 px-4 py-6 md:px-8">
        {children}
      </main>
    </div>
  );
}
