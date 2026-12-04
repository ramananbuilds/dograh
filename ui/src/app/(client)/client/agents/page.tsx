import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';

import {
  getWorkflowsApiV1WorkflowFetchGet,
  listFoldersApiV1FolderGet,
} from '@/client/sdk.gen';
import type { FolderResponse, WorkflowListResponse } from '@/client/types.gen';
import { PageShell } from '@/components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { AgentFolderView } from '@/components/workflow/folders/AgentFolderView';
import { FolderSection } from '@/components/workflow/folders/FolderSection';
import { ShowForRole } from '@/lib/auth/roles';
import { getServerAccessToken } from '@/lib/auth/server';
import logger from '@/lib/logger';

export const dynamic = 'force-dynamic';

/**
 * The client's agents.
 *
 * The same view the operator gets — Active Agents grouped by folder, then a
 * collapsible Archived section — reusing `AgentFolderView` and `FolderSection`
 * rather than a bespoke card grid. Only the header actions differ: a client
 * gets the conversational builder and a blank canvas, and never the operator's
 * upload/folder-creation controls.
 */
async function ClientAgentsList() {
  const accessToken = await getServerAccessToken();
  if (!accessToken) redirect('/auth/login');

  const response = await getWorkflowsApiV1WorkflowFetchGet({
    headers: { Authorization: `Bearer ${accessToken}` },
    query: { status: 'active,archived' },
  });

  if (response.error) {
    return (
      <Card>
        <CardContent className="py-8 text-sm text-muted-foreground">
          Could not load your agents. Refresh to try again.
        </CardContent>
      </Card>
    );
  }

  // `GET /workflow/fetch` returns a bare array (or a single object for one
  // match) — normalise before splitting by status.
  const payload = response.data as unknown;
  const all = (Array.isArray(payload) ? payload : payload ? [payload] : []) as WorkflowListResponse[];

  const byNewest = (a: WorkflowListResponse, b: WorkflowListResponse) =>
    new Date(b.created_at).getTime() - new Date(a.created_at).getTime();

  const active = all.filter((w) => w.status === 'active').sort(byNewest);
  const archived = all.filter((w) => w.status === 'archived').sort(byNewest);

  // Folders are optional: a failure here must not break the page.
  let folders: FolderResponse[] = [];
  try {
    const foldersResponse = await listFoldersApiV1FolderGet({
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    folders = foldersResponse.data ?? [];
  } catch (folderErr) {
    logger.error(`Error fetching folders: ${folderErr}`);
  }

  return (
    <div className="mb-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Your Agents</h1>
        <ShowForRole allow={['owner', 'admin', 'member']}>
          <div className="flex gap-2">
            <Button asChild>
              <Link href="/client/agents/new">New agent</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/client/agents/blank">Blank canvas</Link>
            </Button>
          </div>
        </ShowForRole>
      </div>

      <h2 className="mb-4 text-xl font-semibold">Active Agents</h2>
      {active.length > 0 || folders.length > 0 ? (
        <AgentFolderView workflows={active} folders={folders} />
      ) : (
        <Card>
          <CardContent className="p-8 text-center text-muted-foreground">
            No agents yet. Start from the voice catalog, describe what you need,
            or open a blank canvas and build it node by node.
          </CardContent>
        </Card>
      )}

      {archived.length > 0 && (
        <div className="mt-8">
          <FolderSection kind="archived" workflows={archived} />
        </div>
      )}
    </div>
  );
}

export default function ClientAgentsPage() {
  return (
    <PageShell>
      <Suspense fallback={<div className="text-sm text-muted-foreground">Loading…</div>}>
        <ClientAgentsList />
      </Suspense>
    </PageShell>
  );
}
