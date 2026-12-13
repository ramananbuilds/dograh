'use client';

import Link from 'next/link';

import { PageShell } from '@/components/layout/PageShell';
import { WorkflowBuilder } from '@/components/workflow-builder/WorkflowBuilder';
import { RequireRole } from '@/lib/auth/roles';

/**
 * A new agent, built with the existing builder.
 *
 * The builder is upstream territory and is reused as-is
 * (REBRAND-AND-UPSTREAM-STRATEGY.md §10); the client portal only decides where
 * it is mounted and what surrounds it.
 */
export default function NewClientAgentPage() {
  return (
    <PageShell className="flex min-h-[calc(100vh-80px)] max-w-[1500px] flex-col py-6 md:px-8">
      <RequireRole
        allow={['owner', 'admin', 'member']}
        redirectTo={null}
        fallback={
          <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-center">
            <p className="text-sm text-muted-foreground">
              Viewers have read-only access and cannot create new agents.
            </p>
            <Link href="/client/agents" className="text-sm underline">
              Back to agents
            </Link>
          </div>
        }
      >
        <WorkflowBuilder />
      </RequireRole>
    </PageShell>
  );
}
