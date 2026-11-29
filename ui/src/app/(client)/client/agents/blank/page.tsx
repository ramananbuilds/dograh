'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { createWorkflowApiV1WorkflowCreateDefinitionPost } from '@/client/sdk.gen';
import SpinLoader from '@/components/SpinLoader';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';
import { useRole } from '@/lib/auth/roles';

/**
 * Creates a blank agent and opens it on the canvas.
 *
 * The conversational builder at `/client/agents/new` is the other entry point;
 * this one is for people who would rather place every node themselves. The
 * definition is empty on purpose — the editor is the blank canvas, and an empty
 * graph is a valid starting point.
 *
 * `created_via: "blank"` is analytics attribution only; the API's own default
 * is already "blank", and it is passed explicitly so the origin is unambiguous.
 */
const EMPTY_DEFINITION = { nodes: [], edges: [] };

export default function BlankClientAgentPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const { role, loading: roleLoading } = useRole();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const isViewer = role === 'viewer';

  useEffect(() => {
    if (authLoading || roleLoading || !user || isViewer || started.current) return;
    started.current = true;

    const create = async () => {
      const response = await createWorkflowApiV1WorkflowCreateDefinitionPost({
        body: {
          name: 'Untitled agent',
          workflow_definition: EMPTY_DEFINITION,
        },
      });

      if (response.error || !response.data) {
        setError(detailFromError(response.error, 'Could not create the agent'));
        return;
      }

      router.replace(`/client/agents/${response.data.id}`);
    };

    void create();
  }, [authLoading, roleLoading, user, isViewer, router]);

  if (isViewer) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
        <p className="text-sm text-muted-foreground">
          Viewers have read-only access and cannot create new agents.
        </p>
        <Link href="/client/agents" className="text-sm underline">
          Back to agents
        </Link>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3">
        <p className="text-sm text-destructive">{error}</p>
        <Link href="/client/agents" className="text-sm underline">
          Back to agents
        </Link>
      </div>
    );
  }

  return <SpinLoader />;
}
