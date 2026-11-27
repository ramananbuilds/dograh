'use client';

import {
  BarChart3,
  LayoutDashboard,
  LayoutGrid,
  Megaphone,
  Users,
  Wand2,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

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
 * Four destinations, because that is all a client has: something to say (voice
 * catalog), someone to say it to (agents), a reason to call (campaigns), and
 * what it cost (usage).
 */
const NAV_ITEMS: readonly NavItem[] = [
  { title: 'Dashboard', url: '/client/dashboard', icon: LayoutDashboard },
  { title: 'Voice catalog', url: '/client', icon: LayoutGrid },
  { title: 'Agents', url: '/client/agents', icon: Users },
  { title: 'Templates', url: '/client/templates', icon: Wand2 },
  { title: 'Campaigns', url: '/client/campaigns', icon: Megaphone },
  { title: 'Usage', url: '/client/usage', icon: BarChart3 },
];

export function ClientNav({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/80 backdrop-blur">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Link href="/client" className="text-lg font-semibold tracking-tight">
            Dograh
          </Link>
          <nav className="flex flex-wrap items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const active =
                item.url === '/client'
                  ? pathname === '/client'
                  : pathname.startsWith(item.url);
              return (
                <Link
                  key={item.url}
                  href={item.url}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors',
                    active
                      ? 'bg-cta/15 text-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  <item.icon className="size-4" />
                  {item.title}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="app-surface mx-auto w-full max-w-7xl flex-1 px-4 py-8">
        {children}
      </main>
    </div>
  );
}
