"use client";

import { RefreshCw, Server, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { client } from '@/client/client.gen';
import {
  deleteProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidDelete,
  listProviderConnectionsApiV1PlatformProviderConnectionsGet,
  updateProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidPatch,
} from '@/client/sdk.gen';
import { LIST_ROW_ACTIONS_CLASS, LIST_ROW_CLASS } from '@/components/layout/ListRow';
import { PageSection } from '@/components/layout/PageLayout';
import { connectionProviders } from '@/components/model-connections/configuration';
import { useModelConnections } from '@/components/model-connections/useModelConnections';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { detailFromError } from '@/lib/apiError';
import { useStaffRole } from '@/lib/auth/staff';

interface PlatformConnection {
  uuid: string;
  name: string;
  provider: string;
  is_active: boolean;
  revision: number;
  configured_credentials: string[];
  connection_settings: Record<string, unknown>;
}

export function PlatformProvisioningSection() {
  const { staffRole, loading: staffLoading } = useStaffRole();
  const isSuperadmin = !staffLoading && staffRole === 'superadmin';
  const {
    catalog,
    connections: orgConnections,
    loading: orgLoading,
    reload: reloadOrgConnections,
  } = useModelConnections({ includeArchived: false });

  const [platformConnections, setPlatformConnections] = useState<PlatformConnection[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadPlatformConnections = useCallback(async () => {
    if (!isSuperadmin) return;
    setLoading(true);
    try {
      const response =
        await listProviderConnectionsApiV1PlatformProviderConnectionsGet({
          query: { include_inactive: true },
        });
      if (response.error) {
        toast.error(
          detailFromError(
            response.error,
            'Failed to load client provisioning providers',
          ),
        );
        return;
      }
      if (response.data) {
        setPlatformConnections(
          response.data as unknown as PlatformConnection[],
        );
      }
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to load client provisioning providers'),
      );
    } finally {
      setLoading(false);
    }
  }, [isSuperadmin]);

  useEffect(() => {
    void loadPlatformConnections();
  }, [loadPlatformConnections]);

  if (!isSuperadmin) {
    return null;
  }

  const providers = catalog?.services ? connectionProviders(catalog) : {};
  const activeOrgConnections = orgConnections.filter((conn) => conn.is_active);

  const matchForOrgConnection = (
    conn: (typeof activeOrgConnections)[number],
  ): PlatformConnection | undefined => {
    const providerKey = conn.provider.toLowerCase();
    return (
      platformConnections.find(
        (pc) => pc.connection_settings?.source_org_connection_uuid === conn.uuid,
      ) ??
      platformConnections.find(
        (pc) =>
          pc.provider.toLowerCase() === providerKey && pc.name === conn.name,
      )
    );
  };

  const matchedPlatformUuids = new Set(
    activeOrgConnections
      .map((conn) => matchForOrgConnection(conn)?.uuid)
      .filter((uid): uid is string => Boolean(uid)),
  );
  const orphanPlatformConnections = platformConnections.filter(
    (conn) => !matchedPlatformUuids.has(conn.uuid),
  );

  const handleRefreshAll = async () => {
    await Promise.all([reloadOrgConnections(), loadPlatformConnections()]);
  };

  const handlePromote = async (connectionUuid: string, label: string, isResync: boolean) => {
    setBusyKey(`promote:${connectionUuid}`);
    try {
      const response = await client.post({
        url: `/api/v1/platform/provider-connections/from-org/${connectionUuid}`,
      });
      if (response.error) {
        toast.error(
          detailFromError(response.error, 'Failed to enable provider for clients'),
        );
        return;
      }
      toast.success(
        isResync
          ? `${label} synced to client provisioning`
          : `${label} enabled for client provisioning`,
      );
      await loadPlatformConnections();
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to enable provider for clients'),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleTogglePlatformActive = async (conn: PlatformConnection) => {
    setBusyKey(`toggle:${conn.uuid}`);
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
          detailFromError(response.error, 'Failed to update platform provider'),
        );
        return;
      }
      toast.success(
        `${conn.name} ${conn.is_active ? 'disabled' : 'enabled'} for client provisioning`,
      );
      await loadPlatformConnections();
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to update platform provider'),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeletePlatform = async (conn: PlatformConnection) => {
    setBusyKey(`delete:${conn.uuid}`);
    try {
      const response =
        await deleteProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidDelete(
          {
            path: { connection_uuid: conn.uuid },
          },
        );
      if (response.error) {
        toast.error(
          detailFromError(response.error, 'Failed to remove platform provider'),
        );
        return;
      }
      toast.success(`${conn.name} removed from client provisioning`);
      await loadPlatformConnections();
    } catch (error) {
      toast.error(
        detailFromError(error, 'Failed to remove platform provider'),
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <PageSection
      title="Client provisioning providers"
      description="Superadmin only. Enable any provider configured above for one-click client provisioning without re-entering API keys. Credentials stay server-side."
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link href="/platform/provisioning">Open provisioning</Link>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleRefreshAll()}
            disabled={loading || orgLoading}
          >
            <RefreshCw className={loading || orgLoading ? 'animate-spin' : undefined} />
            Refresh
          </Button>
        </div>
      }
    >
      {activeOrgConnections.length === 0 && orphanPlatformConnections.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-sm text-muted-foreground">
          Add a provider connection above first, then enable it here so new client organizations can be provisioned with it.
        </p>
      ) : (
        <div className="space-y-4">
          {activeOrgConnections.map((conn) => {
            const match = matchForOrgConnection(conn);
            const entry = providers[conn.provider];
            const isEnabled = Boolean(match?.is_active);
            const busy =
              busyKey === `promote:${conn.uuid}` ||
              (match ? busyKey === `toggle:${match.uuid}` : false);
            return (
              <div key={conn.uuid} className={LIST_ROW_CLASS}>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Server className="size-4 text-muted-foreground" />
                    <span className="truncate font-medium">{conn.name}</span>
                    <Badge variant="outline">
                      {entry?.title || conn.provider}
                    </Badge>
                    {isEnabled ? (
                      <Badge variant="secondary">Enabled for clients</Badge>
                    ) : match ? (
                      <Badge variant="outline">Disabled for clients</Badge>
                    ) : (
                      <Badge variant="outline">Workspace only</Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {match
                      ? `Platform credentials: ${match.configured_credentials.join(', ') || 'none'}`
                      : 'Not yet enabled for client organization provisioning.'}
                  </p>
                </div>
                <div className={LIST_ROW_ACTIONS_CLASS}>
                  <Button
                    type="button"
                    size="sm"
                    variant={isEnabled ? 'outline' : 'default'}
                    disabled={busy}
                    onClick={() =>
                      void handlePromote(conn.uuid, conn.name, Boolean(match))
                    }
                  >
                    {isEnabled ? 'Sync to clients' : 'Enable for clients'}
                  </Button>
                  {isEnabled && match && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void handleTogglePlatformActive(match)}
                    >
                      Disable
                    </Button>
                  )}
                </div>
              </div>
            );
          })}

          {orphanPlatformConnections.length > 0 && (
            <div className="space-y-2 pt-2">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Additional platform connections
              </p>
              {orphanPlatformConnections.map((conn) => {
                const entry = providers[conn.provider];
                const busy =
                  busyKey === `toggle:${conn.uuid}` ||
                  busyKey === `delete:${conn.uuid}`;
                return (
                  <div key={conn.uuid} className={LIST_ROW_CLASS}>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Server className="size-4 text-muted-foreground" />
                        <span className="truncate font-medium">{conn.name}</span>
                        <Badge variant="outline">
                          {entry?.title || conn.provider}
                        </Badge>
                        <Badge variant={conn.is_active ? 'secondary' : 'outline'}>
                          {conn.is_active ? 'Enabled for clients' : 'Disabled'}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Configured fields:{' '}
                        {conn.configured_credentials.join(', ') || 'none'}
                      </p>
                    </div>
                    <div className={LIST_ROW_ACTIONS_CLASS}>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handleTogglePlatformActive(conn)}
                      >
                        {conn.is_active ? 'Disable' : 'Enable'}
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`Remove ${conn.name}`}
                        disabled={busy}
                        onClick={() => void handleDeletePlatform(conn)}
                      >
                        <Trash2 className="size-4 text-destructive" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </PageSection>
  );
}
