"use client";

import { Loader2, Plus, RefreshCw, Server, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  createProviderConnectionApiV1PlatformProviderConnectionsPost,
  deleteProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidDelete,
  listProviderConnectionsApiV1PlatformProviderConnectionsGet,
  updateProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidPatch,
} from '@/client/sdk.gen';
import { PageLayout, PageSection } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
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

interface PlatformConnection {
  uuid: string;
  name: string;
  provider: string;
  is_active: boolean;
  revision: number;
  configured_credentials: string[];
  connection_settings: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
}

export default function PlatformProviderConnectionsPage() {
  const { user, loading: authLoading } = useAuth();
  const hasFetched = useRef(false);

  const [connections, setConnections] = useState<PlatformConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState({
    name: '',
    provider: 'elevenlabs',
    apiKey: '',
    baseUrl: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response =
        await listProviderConnectionsApiV1PlatformProviderConnectionsGet({
          query: { include_inactive: true },
        });
      if (response.error) {
        toast.error(
          detailFromError(response.error, 'Failed to load platform connections'),
        );
      } else if (response.data) {
        setConnections(response.data as unknown as PlatformConnection[]);
      }
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load platform connections'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const handleCreate = async () => {
    const name = draft.name.trim();
    const provider = draft.provider.trim();
    const apiKey = draft.apiKey.trim();
    const baseUrl = draft.baseUrl.trim();
    if (!name || !provider || !apiKey) {
      toast.error('Name, provider, and API key are required.');
      return;
    }

    setSaving(true);
    try {
      const response =
        await createProviderConnectionApiV1PlatformProviderConnectionsPost({
          body: {
            name,
            provider,
            credentials: { api_key: apiKey },
            connection_settings: baseUrl ? { base_url: baseUrl } : {},
          },
        });
      if (response.error) {
        toast.error(
          detailFromError(response.error, 'Failed to create platform connection'),
        );
        return;
      }
      toast.success(`Platform connection "${name}" saved`);
      setDraft({ name: '', provider, apiKey: '', baseUrl: '' });
      await load();
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to create platform connection'),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (conn: PlatformConnection) => {
    try {
      const response =
        await updateProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidPatch(
          {
            path: { connection_uuid: conn.uuid },
            body: { is_active: !conn.is_active, revision: conn.revision },
          },
        );
      if (response.error) {
        toast.error(
          detailFromError(response.error, 'Failed to update platform connection'),
        );
        return;
      }
      toast.success(
        `${conn.name} ${conn.is_active ? 'deactivated' : 'activated'}`,
      );
      await load();
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to update platform connection'),
      );
    }
  };

  const handleDelete = async (conn: PlatformConnection) => {
    try {
      const response =
        await deleteProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidDelete(
          {
            path: { connection_uuid: conn.uuid },
          },
        );
      if (response.error) {
        toast.error(
          detailFromError(response.error, 'Failed to delete platform connection'),
        );
        return;
      }
      toast.success(`${conn.name} deleted`);
      await load();
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to delete platform connection'),
      );
    }
  };

  return (
    <PageLayout
      title="Platform provider connections"
      description="Credentials owned by the operator. Provisioning copies these into client organizations without exposing keys."
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" asChild>
            <Link href="/platform/provisioning">Provisioning</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/platform/voice-catalog">Voice catalog</Link>
          </Button>
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : undefined} />
            Refresh
          </Button>
        </div>
      }
    >
      <PageSection
        title="Add platform connection"
        description="Secrets are write-only and never returned after creation."
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Name</Label>
            <Input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="Primary ElevenLabs"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Provider</Label>
            <Input
              value={draft.provider}
              onChange={(e) => setDraft({ ...draft, provider: e.target.value })}
              placeholder="elevenlabs"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">API key</Label>
            <Input
              type="password"
              value={draft.apiKey}
              onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
              placeholder="sk_..."
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              Base URL (optional)
            </Label>
            <Input
              value={draft.baseUrl}
              onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              placeholder="https://api.elevenlabs.io"
            />
          </div>
          <div className="flex items-end">
            <Button onClick={() => void handleCreate()} disabled={saving}>
              {saving ? <Loader2 className="animate-spin" /> : <Plus />}
              Add connection
            </Button>
          </div>
        </div>
      </PageSection>

      <PageSection
        title="Configured connections"
        description={
          connections.length === 0
            ? 'No platform provider connections configured yet.'
            : `${connections.length} connection${connections.length === 1 ? '' : 's'}.`
        }
      >
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Loading connections…
          </div>
        ) : connections.length === 0 ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Server className="size-4" />
                No platform providers yet
              </CardTitle>
              <CardDescription>
                Add at least one active provider connection above before
                provisioning client organizations or importing voices.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <div className="space-y-3">
            {connections.map((conn) => (
              <Card key={conn.uuid}>
                <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{conn.name}</span>
                      <Badge variant="secondary">{conn.provider}</Badge>
                      <Badge variant={conn.is_active ? 'secondary' : 'outline'}>
                        {conn.is_active ? 'active' : 'inactive'}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Credentials:{' '}
                      {conn.configured_credentials.length > 0
                        ? conn.configured_credentials.join(', ')
                        : 'none'}
                      {typeof conn.connection_settings?.base_url === 'string' &&
                      conn.connection_settings.base_url
                        ? ` · ${conn.connection_settings.base_url}`
                        : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleToggleActive(conn)}
                    >
                      {conn.is_active ? 'Deactivate' : 'Activate'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void handleDelete(conn)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </PageSection>
    </PageLayout>
  );
}

