'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

import CsvUploadSelector from '@/app/campaigns/CsvUploadSelector';
import { createCampaignApiV1CampaignCreatePost } from '@/client/sdk.gen';
import { PageLayout } from '@/components/layout/PageLayout';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';

/**
 * A new campaign.
 *
 * The client-facing subset of the operator's campaign form: a name, an agent,
 * and a CSV of numbers. Telephony configuration, traffic splits and advanced
 * scheduling are operator concerns and are deliberately absent
 * (CLIENT-PORTAL-GAP-ANALYSIS.md §4) — the platform's trunk is chosen at
 * provisioning time, not by the client.
 */
export default function NewClientCampaignPage() {
  const { getAccessToken, redirectToLogin, loading } = useAuth();
  const router = useRouter();

  const [name, setName] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [fileName, setFileName] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !workflowId || !sourceId) {
      toast.error('A name, an agent and a CSV of numbers are required.');
      return;
    }

    setSaving(true);
    try {
      const accessTokenValue = await getAccessToken();
      if (!accessTokenValue) {
        redirectToLogin();
        return;
      }

      const response = await createCampaignApiV1CampaignCreatePost({
        headers: { Authorization: `Bearer ${accessTokenValue}` },
        body: {
          name: name.trim(),
          workflow_id: Number(workflowId),
          source_type: 'csv',
          source_id: sourceId,
        },
      });

      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to create the campaign'));
        return;
      }

      toast.success('Campaign created');
      const created = response.data as unknown as { id?: number };
      router.push(
        created?.id ? `/client/campaigns/${created.id}` : '/client/campaigns',
      );
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to create the campaign'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageLayout
      title="New campaign"
      description="Pair an agent with a list of numbers."
      width="narrow"
    >
      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Campaign</CardTitle>
            <CardDescription>
              The agent makes one call per number, in order.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="campaign-name">Name</Label>
              <Input
                id="campaign-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="November outreach"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="campaign-agent">Agent</Label>
              <Input
                id="campaign-agent"
                value={workflowId}
                onChange={(e) => setWorkflowId(e.target.value)}
                placeholder="Agent id"
                inputMode="numeric"
              />
              <p className="text-xs text-muted-foreground">
                The id from the agent&apos;s URL.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Numbers</CardTitle>
            <CardDescription>
              A CSV with a phone number column. Names are optional.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <CsvUploadSelector
              selectedFileName={fileName}
              onFileUploaded={(fileKey, selectedName) => {
                setSourceId(fileKey);
                setFileName(selectedName);
              }}
            />
            {fileName && (
              <p className="text-xs text-muted-foreground">Selected: {fileName}</p>
            )}
          </CardContent>
        </Card>

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => router.push('/client/campaigns')}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={saving || loading}>
            {saving ? 'Creating…' : 'Create campaign'}
          </Button>
        </div>
      </form>
    </PageLayout>
  );
}
