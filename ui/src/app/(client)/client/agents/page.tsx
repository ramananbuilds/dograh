import Link from 'next/link';
import { redirect } from 'next/navigation';

import {
  getWorkflowsApiV1WorkflowFetchGet,
} from '@/client/sdk.gen';
import { PageLayout } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { getServerAccessToken } from '@/lib/auth/server';

export const dynamic = 'force-dynamic';

interface AgentRow {
  id: number;
  name: string;
  status?: string | null;
  updated_at?: string | null;
}

/**
 * The client's agents.
 *
 * A thin server-rendered list over the existing workflow API: the client sees
 * agents, never the folder/definition machinery behind them.
 */
export default async function ClientAgentsPage() {
  const accessToken = await getServerAccessToken();
  if (!accessToken) redirect('/auth/login');

  const response = await getWorkflowsApiV1WorkflowFetchGet({
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (response.error) {
    return (
      <PageLayout title="Agents" description="Your agents.">
        <Card>
          <CardContent className="py-8 text-sm text-muted-foreground">
            Could not load your agents. Refresh to try again.
          </CardContent>
        </Card>
      </PageLayout>
    );
  }

  const rows = ((response.data as unknown as { workflows?: AgentRow[] })?.workflows ??
    []) as AgentRow[];

  return (
    <PageLayout
      title="Agents"
      description="What your agent says, and how it says it."
      actions={
        <Button asChild>
          <Link href="/client/agents/new">New agent</Link>
        </Button>
      }
    >
      {rows.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No agents yet. Start with a voice from the catalog, then build the
            conversation.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((agent) => (
            <Link key={agent.id} href={`/client/agents/${agent.id}`}>
              <Card className="transition-colors hover:border-ring">
                <CardContent className="flex items-start justify-between gap-2 pt-6">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{agent.name}</div>
                    {agent.updated_at && (
                      <div className="text-xs text-muted-foreground">
                        Updated {new Date(agent.updated_at).toLocaleDateString()}
                      </div>
                    )}
                  </div>
                  {agent.status && (
                    <Badge variant="outline">{agent.status}</Badge>
                  )}
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </PageLayout>
  );
}
