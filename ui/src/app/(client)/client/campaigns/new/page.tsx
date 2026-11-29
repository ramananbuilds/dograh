'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import CsvUploadSelector from '@/app/campaigns/CsvUploadSelector';
import {
  createCampaignApiV1CampaignCreatePost,
  getWorkflowsApiV1WorkflowFetchGet,
} from '@/client/sdk.gen';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';
import { useRole } from '@/lib/auth/roles';

/**
 * A new campaign.
 *
 * The client-facing subset of the operator's campaign form: a name, an agent,
 * and a CSV of numbers. Telephony configuration, traffic splits and advanced
 * scheduling are operator concerns and are deliberately absent
 * (CLIENT-PORTAL-GAP-ANALYSIS.md §4) — the platform's trunk is chosen at
 * provisioning time, not by the client.
 *
 * The agent is a picker rather than a free-text id: a client has no reason to
 * know what a workflow id is, and typing one wrong fails the campaign at
 * dial time instead of at creation.
 */
export default function NewClientCampaignPage() {
  const { getAccessToken, redirectToLogin, loading } = useAuth();
  const { role } = useRole();
  const router = useRouter();

  const [name, setName] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [agents, setAgents] = useState<{ id: number; name: string }[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [sourceId, setSourceId] = useState('');
  const [fileName, setFileName] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (loading) return;

    let cancelled = false;
    const loadAgents = async () => {
      setAgentsLoading(true);
      try {
        const accessToken = await getAccessToken();
        if (!accessToken) {
          redirectToLogin();
          return;
        }
        const response = await getWorkflowsApiV1WorkflowFetchGet({
          headers: { Authorization: `Bearer ${accessToken}` },
          query: { status: 'active' },
        });
        if (cancelled) return;
        if (response.error) {
          toast.error(detailFromError(response.error, 'Failed to load your agents'));
          return;
        }
        const payload = response.data as unknown;
        const list = (Array.isArray(payload) ? payload : payload ? [payload] : []) as {
          id: number;
          name: string;
        }[];
        setAgents(list);
      } catch (error) {
        if (!cancelled) {
          toast.error(detailFromError(error, 'Failed to load your agents'));
        }
      } finally {
        if (!cancelled) setAgentsLoading(false);
      }
    };

    void loadAgents();
    return () => {
      cancelled = true;
    };
  }, [loading, getAccessToken, redirectToLogin]);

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

  if (role === 'viewer') {
    return (
      <PageLayout
        title="New campaign"
        description="Call a list of people with one of your agents."
      >
        <Card>
          <CardContent className="flex flex-col items-start gap-3 py-8">
            <p className="text-sm text-muted-foreground">
              Viewers have read-only access and cannot create campaigns.
            </p>
            <Button variant="outline" asChild>
              <Link href="/client/campaigns">Back to campaigns</Link>
            </Button>
          </CardContent>
        </Card>
      </PageLayout>
    );
  }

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
              <Select value={workflowId} onValueChange={setWorkflowId}>
                <SelectTrigger id="campaign-agent">
                  <SelectValue
                    placeholder={
                      agentsLoading ? 'Loading your agents…' : 'Choose an agent'
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {agents.map((agent) => (
                    <SelectItem key={agent.id} value={String(agent.id)}>
                      {agent.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {agentsLoading
                  ? 'Loading your agents.'
                  : agents.length === 0
                    ? 'You have no active agents yet. Create one first.'
                    : 'Only your active agents can make calls.'}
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
