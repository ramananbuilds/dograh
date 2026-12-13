'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import RenderWorkflow from '@/app/workflow/[workflowId]/RenderWorkflow';
import {
  getWorkflowApiV1WorkflowFetchWorkflowIdGet,
  getWorkflowVersionsApiV1WorkflowWorkflowIdVersionsGet,
} from '@/client/sdk.gen';
import type { WorkflowResponse, WorkflowVersionResponse } from '@/client/types.gen';
import { FlowEdge, FlowNode } from '@/components/flow/types';
import SpinLoader from '@/components/SpinLoader';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';
import { WorkflowConfigurations } from '@/types/workflow-configurations';

/**
 * An existing agent, opened in the visual canvas.
 *
 * `agents/new` uses the conversational builder to create an agent; this page is
 * the other half — the blank canvas where the flow is edited node by node. It
 * mounts the upstream `RenderWorkflow` (the same 950-line editor the operator
 * uses) rather than reimplementing it, because that surface is upstream
 * territory and must not be forked (REBRAND-AND-UPSTREAM-STRATEGY.md §10).
 *
 * The loader below mirrors the operator's page deliberately: the client portal
 * adds no behaviour of its own, it only decides where the editor is mounted.
 */
export default function ClientAgentPage() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const workflowId = Number(params.id);
  const version = searchParams.get('version');
  const requestKey = `${workflowId}:${version ?? 'current'}`;
  const { user, redirectToLogin, loading: authLoading } = useAuth();

  const [loaded, setLoaded] = useState<{
    key: string;
    workflow: WorkflowResponse;
    version?: WorkflowVersionResponse;
  }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && !user) redirectToLogin();
  }, [authLoading, user, redirectToLogin]);

  const hasUser = Boolean(user);

  useEffect(() => {
    if (authLoading || !hasUser) return;
    if (!Number.isSafeInteger(workflowId) || workflowId < 1) {
      setError('Invalid agent id.');
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    const fetchWorkflow = async () => {
      try {
        if (
          version !== null &&
          version !== 'latest' &&
          (!/^[1-9]\d*$/.test(version) || !Number.isSafeInteger(Number(version)))
        ) {
          setError('Invalid agent version. Use a version number or "latest".');
          return;
        }
        const [response, versionResponse] = await Promise.all([
          getWorkflowApiV1WorkflowFetchWorkflowIdGet({ path: { workflow_id: workflowId } }),
          version === null
            ? Promise.resolve(null)
            : getWorkflowVersionsApiV1WorkflowWorkflowIdVersionsGet({
                path: { workflow_id: workflowId },
                query:
                  version === 'latest'
                    ? { status: 'published', limit: 1 }
                    : { version_number: Number(version), limit: 1 },
              }),
        ]);
        if (cancelled) return;

        if (response.error) {
          setError(detailFromError(response.error, 'Failed to fetch agent'));
          return;
        }
        if (!response.data) {
          setError('Agent not found');
          return;
        }
        if (versionResponse?.error) {
          setError(detailFromError(versionResponse.error, 'Failed to fetch agent version'));
          return;
        }
        const selectedVersion = versionResponse?.data?.[0];
        if (version !== null && !selectedVersion) {
          setError('Agent version not found');
          return;
        }
        setLoaded({ key: requestKey, workflow: response.data, version: selectedVersion });
      } catch {
        if (!cancelled) setError('Failed to fetch agent');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void fetchWorkflow();
    return () => {
      cancelled = true;
    };
  }, [workflowId, version, requestKey, hasUser, authLoading]);

  const stableUser = useMemo(() => user, [user]);
  const workflow = loaded?.key === requestKey ? loaded.workflow : undefined;
  const selectedVersion = loaded?.key === requestKey ? loaded.version : undefined;
  const definition = selectedVersion ? selectedVersion.workflow_json : workflow?.workflow_definition;
  const configurations = selectedVersion
    ? selectedVersion.workflow_configurations
    : workflow?.workflow_configurations;
  const templateVariables = selectedVersion
    ? selectedVersion.template_context_variables
    : workflow?.template_context_variables;

  if (authLoading || loading || (!error && loaded?.key !== requestKey)) return <SpinLoader />;

  if (error || !workflow) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="text-lg text-destructive">{error || 'Agent not found'}</div>
      </div>
    );
  }

  if (!stableUser) return null;

  return (
    <RenderWorkflow
      key={loaded?.key ?? workflow.id}
      initialWorkflowName={workflow.name}
      workflowId={workflow.id}
      basePath="/client/agents"
      workflowUuid={workflow.workflow_uuid ?? undefined}
      initialTotalRuns={workflow.total_runs ?? 0}
      initialFlow={{
        nodes: (definition?.nodes ?? []) as FlowNode[],
        edges: (definition?.edges ?? []) as FlowEdge[],
        viewport: { x: 0, y: 0, zoom: 0 },
      }}
      initialSelectedVersion={selectedVersion}
      initialTemplateContextVariables={(templateVariables as Record<string, string>) || {}}
      initialWorkflowConfigurations={
        configurations ? (configurations as WorkflowConfigurations) : undefined
      }
      initialVersionNumber={workflow.version_number ?? null}
      initialVersionStatus={workflow.version_status ?? null}
      initialCreatedVia={workflow.created_via ?? null}
      user={stableUser}
    />
  );
}
