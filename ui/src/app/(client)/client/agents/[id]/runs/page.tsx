'use client';

import { useParams, useSearchParams } from 'next/navigation';

import { WorkflowExecutions } from '@/app/workflow/[workflowId]/components/WorkflowExecutions';

/**
 * The agent's run history, inside the client portal.
 *
 * CR-3: the editor's "View Runs" action pushes to `<basePath>/<id>/runs`, which
 * had no route under `/client/agents`, so a client got a 404. This mounts the
 * same executions table the operator uses — it reads the editor base path from
 * context, which the client layout sets to `/client/agents`, so pagination and
 * run links stay inside the portal.
 */
export default function ClientAgentRunsPage() {
    const { id } = useParams();
    const searchParams = useSearchParams();

    return (
        <WorkflowExecutions workflowId={Number(id)} searchParams={searchParams} />
    );
}
