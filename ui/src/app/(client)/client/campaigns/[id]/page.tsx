import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { getCampaignApiV1CampaignCampaignIdGet } from '@/client/sdk.gen';
import { PageLayout } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { RequireRole } from '@/lib/auth/roles';
import { getServerAccessToken } from '@/lib/auth/server';

export const dynamic = 'force-dynamic';

interface CampaignDetail {
  id: number;
  name: string;
  status?: string | null;
  created_at?: string | null;
  total_contacts?: number | null;
  calls_made?: number | null;
}

/**
 * A campaign's progress.
 *
 * Deliberately read-only: the operator's edit screen exposes telephony
 * configuration and traffic splits, and a campaign's configuration is locked at
 * creation so a run cannot change shape mid-flight (Vapi's model, and the
 * safest default for a client).
 */
export default async function ClientCampaignPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const accessToken = await getServerAccessToken();
  if (!accessToken) redirect('/auth/login');

  const response = await getCampaignApiV1CampaignCampaignIdGet({
    path: { campaign_id: Number(id) },
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (response.error || !response.data) notFound();

  const campaign = response.data as unknown as CampaignDetail;

  return (
    <PageLayout
      title={campaign.name}
      description={`Campaign ${campaign.id}`}
      actions={
        <div className="flex items-center gap-2">
          <Badge variant="outline">{campaign.status ?? 'unknown'}</Badge>
          <RequireRole allow={['owner', 'admin', 'member']}>
            <Button size="sm" asChild>
              <Link href="/client/campaigns/new">New campaign</Link>
            </Button>
          </RequireRole>
        </div>
      }
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Numbers</CardDescription>
            <CardTitle className="text-3xl">{campaign.total_contacts ?? '—'}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Calls made</CardDescription>
            <CardTitle className="text-3xl">{campaign.calls_made ?? '—'}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Created</CardDescription>
            <CardTitle className="text-xl">
              {campaign.created_at
                ? new Date(campaign.created_at).toLocaleDateString()
                : '—'}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">About this campaign</CardTitle>
          <CardDescription>
            A campaign is fixed when it is created. To call a different list or use
            a different agent, create a new campaign.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Need to change something? Create a new campaign with the list or agent
          you want — this one keeps running unchanged.
        </CardContent>
      </Card>
    </PageLayout>
  );
}
