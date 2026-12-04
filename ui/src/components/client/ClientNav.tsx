'use client';

import {
  BarChart3,
  CreditCard,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Megaphone,
  Settings,
  UserRound,
  Users,
  Wand2,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { BrandLogo } from '@/components/BrandLogo';
import ThemeToggle from '@/components/ThemeSwitcher';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useLeadForms } from '@/context/LeadFormsContext';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

interface NavItem {
  title: string;
  url: string;
  icon: typeof LayoutGrid;
}

/**
 * The client's own navigation.
 *
 * Deliberately a new file rather than a branch inside `AppSidebar.tsx`: that
 * file is upstream territory with a churn of 10 commits per 200, and the client
 * surface must never show Providers / Models / Telephony
 * (REBRAND-AND-UPSTREAM-STRATEGY.md §2.3, §5 Phase 3).
 *
 * A left sidebar, matching the operator's shell, so the portal reads as the same
 * product with fewer doors rather than a different app. There is deliberately no
 * account menu and no sign-out here: clients are managed by the platform, and
 * both live in the operator shell.
 *
 * Destinations: an overview (dashboard), something to say (voice catalog),
 * someone to say it to (agents), a reason to call (campaigns), and the cost.
 */
const NAV_ITEMS: readonly NavItem[] = [
  { title: 'Dashboard', url: '/client/dashboard', icon: LayoutDashboard },
  { title: 'Voice catalog', url: '/client/catalog', icon: LayoutGrid },
  { title: 'Agents', url: '/client/agents', icon: Users },
  { title: 'Templates', url: '/client/templates', icon: Wand2 },
  { title: 'Campaigns', url: '/client/campaigns', icon: Megaphone },
  { title: 'Usage', url: '/client/usage', icon: BarChart3 },
  { title: 'Billing', url: '/client/billing', icon: CreditCard },
];

export function ClientNav({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const { openHireExpert } = useLeadForms();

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
      .join('') || 'U';

  return (
    <div className="flex min-h-screen w-full">
      <aside className="sticky top-0 flex h-screen w-56 shrink-0 flex-col border-r border-border/60 bg-sidebar">
        <div className="flex h-14 items-center gap-2 px-4">
          <Link href="/client/dashboard" className="flex items-center gap-2">
            <BrandLogo mark className="h-5" />
            <span className="text-sm font-semibold tracking-tight">Dograh</span>
          </Link>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-2">
          {NAV_ITEMS.map((item) => {
            const active =
              item.url === '/client/catalog'
                ? pathname === '/client' || pathname.startsWith('/client/catalog')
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
        </nav>

        {/* Account: a single avatar that opens the menu, so the sidebar stays
            quiet and the identity/recovery actions are one click away. */}
        {/* Account row: avatar menu, an expert hand-off, and the theme switch.
            The client portal keeps the same footer affordances as the operator
            shell so the two surfaces feel like one product. */}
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
                <DropdownMenuItem asChild>
                  <Link href="/client/account" className="cursor-pointer">
                    <Settings className="mr-2 size-4" />
                    Account settings
                  </Link>
                </DropdownMenuItem>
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
                <Button
                  size="icon"
                  className="h-7 w-7 rounded-lg"
                  onClick={() => openHireExpert('sidebar')}
                  aria-label="Hire an Expert"
                >
                  <UserRound className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">
                <p>Hire an Expert</p>
              </TooltipContent>
            </Tooltip>
          </div>

          <div className="flex justify-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <ThemeToggle
                  showLabel={false}
                  className="rounded-lg hover:bg-accent hover:text-accent-foreground"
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
