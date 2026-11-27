'use client';

import { PageShell } from '@/components/layout/PageShell';
import { WorkflowBuilder } from '@/components/workflow-builder/WorkflowBuilder';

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
      <WorkflowBuilder />
    </PageShell>
  );
}
