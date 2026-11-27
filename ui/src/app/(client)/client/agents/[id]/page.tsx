'use client';

import { useParams } from 'next/navigation';

import { PageShell } from '@/components/layout/PageShell';
import { WorkflowBuilder } from '@/components/workflow-builder/WorkflowBuilder';

/**
 * An existing agent, opened in the builder.
 *
 * The builder reads the workflow id from the URL, so this is the same component
 * as the new-agent page — the client portal adds no behaviour of its own here.
 */
export default function ClientAgentPage() {
  const params = useParams<{ id: string }>();

  return (
    <PageShell className="flex min-h-[calc(100vh-80px)] max-w-[1500px] flex-col py-6 md:px-8">
      <WorkflowBuilder key={params.id} />
    </PageShell>
  );
}
