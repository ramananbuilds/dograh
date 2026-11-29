import Link from 'next/link';
import { redirect } from 'next/navigation';

import { getCampaignsApiV1CampaignGet } from '@/client/sdk.gen';
import { PageLayout } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { RequireRole } from '@/lib/auth/roles';
import { getServerAccessToken } from '@/lib/auth/server';

export const dynamic = 'force-dynamic';

interface CampaignRow {
  id: number;
  name: string;
  status?: string | null;
  created_at?: string | null;
}

/** The client's outbound campaigns. */
export default async function ClientCampaignsPage() {
  const accessToken = await getServerAccessToken();
  if (!accessToken) redirect('/auth/login');

  const response = await getCampaignsApiV1CampaignGet({
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (response.error) {
    return (
      <PageLayout title="Campaigns" description="Your outbound campaigns.">
        <Card>
          <CardContent className="py-8 text-sm text-muted-foreground">
            Could not load your campaigns. Refresh to try again.
          </CardContent>
        </Card>
      </PageLayout>
    );
  }

  const rows = ((response.data as unknown as { campaigns?: CampaignRow[] })
    ?.campaigns ?? []) as CampaignRow[];

  return (
    <PageLayout
      title="Campaigns"
      description="Call a list of people with one of your agents."
      actions={
        <RequireRole allow={['owner', 'admin', 'member']}>
          <Button asChild>
            <Link href="/client/campaigns/new">New campaign</Link>
          </Button>
        </RequireRole>
      }
    >
      {rows.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No campaigns yet. A campaign pairs an agent with a list of numbers to
            call.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {rows.map((campaign) => (
            <Link key={campaign.id} href={`/client/campaigns/${campaign.id}`}>
              <Card className="transition-colors hover:border-ring">
                <CardContent className="flex items-center justify-between gap-3 py-4">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{campaign.name}</div>
                    {campaign.created_at && (
                      <div className="text-xs text-muted-foreground">
                        Created {new Date(campaign.created_at).toLocaleDateString()}
                      </div>
                    )}
                  </div>
                  {campaign.status && (
                    <Badge variant="outline">{campaign.status}</Badge>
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
