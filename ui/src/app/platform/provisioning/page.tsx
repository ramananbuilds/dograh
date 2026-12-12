"use client";

import {
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Loader2,
  Plus,
  RefreshCw,
  ServerCog,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { client } from '@/client/client.gen';
import {
  getProvisioningStatusApiV1PlatformProvisioningOrganizationIdGet,
  pendingProvisioningApiV1PlatformProvisioningPendingGet,
  provisionApiV1PlatformProvisioningOrganizationIdPost,
} from '@/client/sdk.gen';
import { PageLayout, PageSection } from '@/components/layout/PageLayout';
import { ConnectionEditor } from '@/components/model-connections/ConnectionEditor';
import type {
  ModelConnectionCatalog,
  ProviderConnection,
} from '@/components/model-connections/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';

type ProvisioningStatus = 'pending' | 'provisioned' | 'failed';

interface ConfiguredProvider {
  uuid: string;
  name: string;
  provider: string;
  is_active: boolean;
}

interface AvailablePlatformConnection {
  uuid: string;
  name: string;
  provider: string;
  is_active: boolean;
  configured_credentials: string[];
}

interface ProvisioningOrganization {
  organization_id: number;
  provider_id: string;
  owner_email?: string | null;
  created_at: string | null;
  status: ProvisioningStatus;
  detail: string | null;
  provisioned_at: string | null;
  is_backfilled?: boolean;
  configured_providers?: ConfiguredProvider[];
  available_providers?: string[];
}

interface ProvisioningOverviewResponse {
  available_providers: string[];
  available_connections?: AvailablePlatformConnection[];
  organizations: ProvisioningOrganization[];
}

const STATUS_STYLES: Record<ProvisioningStatus, string> = {
  provisioned: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  pending: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  failed: 'bg-destructive/15 text-destructive',
};

function formatDate(value: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function initialSelectionForOrg(
  org: ProvisioningOrganization,
  availableConns: AvailablePlatformConnection[],
): string[] {
  if (org.status !== 'provisioned' || availableConns.length === 0) return [];
  const activeOrg = (org.configured_providers ?? []).filter((c) => c.is_active);
  return availableConns
    .filter((plat) =>
      activeOrg.some(
        (orgConn) =>
          orgConn.provider.toLowerCase() === plat.provider.toLowerCase() &&
          (orgConn.name === plat.name || orgConn.name === 'Platform connection'),
      ),
    )
    .map((plat) => plat.uuid);
}

export default function ProvisioningPage() {
  const { user, loading: authLoading } = useAuth();
  const hasFetched = useRef(false);

  const [organizations, setOrganizations] = useState<ProvisioningOrganization[]>([]);
  const [availableProviders, setAvailableProviders] = useState<string[]>([]);
  const [availableConnections, setAvailableConnections] = useState<
    AvailablePlatformConnection[]
  >([]);
  const [selectedConnections, setSelectedConnections] = useState<
    Record<number, string[]>
  >({});
  const [selectedProviders, setSelectedProviders] = useState<Record<number, string>>({});
  const [openDropdownOrgId, setOpenDropdownOrgId] = useState<number | null>(null);
  const [catalog, setCatalog] = useState<ModelConnectionCatalog | null>(null);
  const [customOrgId, setCustomOrgId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyOrgId, setBusyOrgId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const overviewResp =
        typeof client?.get === 'function'
          ? await client.get({ url: '/api/v1/platform/provisioning/organizations' })
          : null;

      if (overviewResp && !overviewResp.error && overviewResp.data) {
        const data = overviewResp.data as ProvisioningOverviewResponse;
        const orgs = data.organizations ?? [];
        const platConns = data.available_connections ?? [];
        setOrganizations(orgs);
        setAvailableProviders(data.available_providers ?? []);
        setAvailableConnections(platConns);
        setSelectedConnections(
          Object.fromEntries(
            orgs.map((org) => [
              org.organization_id,
              initialSelectionForOrg(org, platConns),
            ]),
          ),
        );
        return;
      }

      if (overviewResp?.error) {
        toast.error(
          detailFromError(overviewResp.error, 'Failed to load organizations'),
        );
        return;
      }

      const response = await pendingProvisioningApiV1PlatformProvisioningPendingGet();
      if (response.error || !response.data) {
        toast.error(
          detailFromError(response.error, 'Failed to load pending organizations'),
        );
        return;
      }
      const rows = response.data as unknown as ProvisioningOrganization[];
      const entries = await Promise.all(
        rows.map(async (row) => {
          const status =
            await getProvisioningStatusApiV1PlatformProvisioningOrganizationIdGet({
              path: { organization_id: row.organization_id },
            });
          return {
            ...row,
            ...((status.data as unknown as Partial<ProvisioningOrganization>) ?? {}),
            status:
              ((status.data as unknown as Partial<ProvisioningOrganization>)?.status as
                | ProvisioningStatus
                | undefined) ?? 'pending',
          } satisfies ProvisioningOrganization;
        }),
      );
      setOrganizations(entries);
      setAvailableProviders(
        Array.from(
          new Set(entries.flatMap((entry) => entry.available_providers ?? [])),
        ),
      );
      setAvailableConnections([]);
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load organizations'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const openCustomProviderDialog = async (organizationId: number) => {
    setOpenDropdownOrgId(null);
    setCustomOrgId(organizationId);
    if (catalog || typeof client?.get !== 'function') return;
    try {
      const resp = await client.get({ url: '/api/v1/platform/provider-catalog' });
      if (resp.error || !resp.data) {
        toast.error(detailFromError(resp.error, 'Failed to load provider catalog'));
        return;
      }
      setCatalog(resp.data as ModelConnectionCatalog);
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load provider catalog'));
    }
  };

  const toggleOrgConnectionSelection = (orgId: number, connectionUuid: string) => {
    setSelectedConnections((prev) => {
      const current = prev[orgId] ?? [];
      const exists = current.includes(connectionUuid);
      const next = exists
        ? current.filter((uid) => uid !== connectionUuid)
        : [...current, connectionUuid];
      return { ...prev, [orgId]: next };
    });
  };

  const handleProvision = async (organizationId: number, force = false) => {
    setBusyOrgId(organizationId);
    setOpenDropdownOrgId(null);
    const chosenConnectionUuids = selectedConnections[organizationId] ?? [];
    const chosenProvider = selectedProviders[organizationId] || null;
    const body: Record<string, unknown> = {
      organization_id: organizationId,
      ...(force ? { force: true } : {}),
    };
    if (chosenConnectionUuids.length > 0) {
      body.connection_uuids = chosenConnectionUuids;
      if (force) {
        body.sync_exact = true;
      }
    } else if (chosenProvider) {
      body.provider = chosenProvider;
    }

    try {
      const response = await provisionApiV1PlatformProvisioningOrganizationIdPost({
        path: { organization_id: organizationId },
        body: body as {
          organization_id: number;
          provider?: string | null;
          force?: boolean;
        },
      });
      if (response.error || !response.data) {
        toast.error(detailFromError(response.error, 'Provisioning failed'));
        return;
      }
      toast.success(
        force
          ? `Organization ${organizationId} updated`
          : `Organization ${organizationId} provisioned`,
      );
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Provisioning failed'));
    } finally {
      setBusyOrgId(null);
    }
  };

  const handleRemoveOrgProvider = async (
    organizationId: number,
    connection: ConfiguredProvider,
  ) => {
    setBusyOrgId(organizationId);
    try {
      const resp = await client.delete({
        url: `/api/v1/platform/provisioning/${organizationId}/provider-connection/${connection.uuid}`,
      });
      if (resp.error) {
        toast.error(
          detailFromError(resp.error, `Failed to remove ${connection.name}`),
        );
        return;
      }
      toast.success(`${connection.name} removed from Organization ${organizationId}`);
      await load();
    } catch (error) {
      toast.error(detailFromError(error, `Failed to remove ${connection.name}`));
    } finally {
      setBusyOrgId(null);
    }
  };

  const pendingOrgs = organizations.filter((org) => org.status !== 'provisioned');
  const provisionedOrgs = organizations.filter((org) => org.status === 'provisioned');

  const dropdownSummary = (org: ProvisioningOrganization) => {
    const selectedIds = selectedConnections[org.organization_id] ?? [];
    if (selectedIds.length === 0) {
      return org.status === 'provisioned'
        ? 'Select providers'
        : 'All platform providers';
    }
    if (selectedIds.length === 1) {
      const match = availableConnections.find((c) => c.uuid === selectedIds[0]);
      return match ? `${match.name} (${match.provider})` : '1 selected';
    }
    return `${selectedIds.length} providers selected`;
  };

  const renderOrgProviders = (org: ProvisioningOrganization) => {
    const activeConfigured = (org.configured_providers ?? []).filter(
      (item) => item.is_active,
    );
    const canRemoveConnection =
      !org.is_backfilled &&
      (org.status !== 'provisioned' || activeConfigured.length > 1);

    if (activeConfigured.length === 0) return null;

    return (
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>Active in org:</span>
        {activeConfigured.map((conn) => (
          <Badge
            key={conn.uuid}
            variant="secondary"
            className="inline-flex items-center gap-1"
          >
            <span>
              {conn.name !== conn.provider
                ? `${conn.name} (${conn.provider})`
                : conn.provider}
            </span>
            {canRemoveConnection && (
              <button
                type="button"
                aria-label={`Remove ${conn.name} from Organization ${org.organization_id}`}
                className="ml-0.5 rounded-sm opacity-70 hover:opacity-100"
                disabled={busyOrgId === org.organization_id}
                onClick={() =>
                  void handleRemoveOrgProvider(org.organization_id, conn)
                }
              >
                <X className="size-3" />
              </button>
            )}
          </Badge>
        ))}
      </div>
    );
  };

  const renderProvisionControls = (
    org: ProvisioningOrganization,
    { force, defaultLabel }: { force: boolean; defaultLabel: string },
  ) => {
    const busy = busyOrgId === org.organization_id;
    const selectedIds = selectedConnections[org.organization_id] ?? [];
    const actionLabel =
      selectedIds.length > 0
        ? `${force ? 'Save' : 'Provision'} (${selectedIds.length})`
        : defaultLabel;

    return (
      <div className="flex flex-wrap items-center gap-2">
        {availableConnections.length > 0 ? (
          <Popover
            open={openDropdownOrgId === org.organization_id}
            onOpenChange={(open) =>
              setOpenDropdownOrgId(open ? org.organization_id : null)
            }
          >
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                role="combobox"
                aria-label={`Select providers for Organization ${org.organization_id}`}
                disabled={busy}
                className="min-w-48 justify-between font-normal"
              >
                <span className="truncate">{dropdownSummary(org)}</span>
                <ChevronDown className="ml-2 size-4 shrink-0 opacity-60" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-2">
              <div className="mb-1.5 flex items-center justify-between px-1 text-xs text-muted-foreground">
                <span>Available providers</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="hover:text-foreground underline"
                    onClick={() =>
                      setSelectedConnections((prev) => ({
                        ...prev,
                        [org.organization_id]: availableConnections.map(
                          (c) => c.uuid,
                        ),
                      }))
                    }
                  >
                    All
                  </button>
                  <button
                    type="button"
                    className="hover:text-foreground underline"
                    onClick={() =>
                      setSelectedConnections((prev) => ({
                        ...prev,
                        [org.organization_id]: [],
                      }))
                    }
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="max-h-56 space-y-1 overflow-y-auto">
                {availableConnections.map((conn) => {
                  const checked = selectedIds.includes(conn.uuid);
                  return (
                    <label
                      key={conn.uuid}
                      className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy}
                        onChange={() =>
                          toggleOrgConnectionSelection(
                            org.organization_id,
                            conn.uuid,
                          )
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">{conn.name}</span>
                      <Badge variant="outline" className="text-[10px]">
                        {conn.provider}
                      </Badge>
                    </label>
                  );
                })}
              </div>
              <div className="mt-2 border-t pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => void openCustomProviderDialog(org.organization_id)}
                >
                  <Plus className="size-4" />
                  Configure custom provider
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        ) : availableProviders.length > 1 ? (
          <select
            aria-label={`Provider for Organization ${org.organization_id}`}
            className="h-9 rounded-md border border-input bg-background px-2.5 text-sm"
            value={selectedProviders[org.organization_id] ?? ''}
            disabled={busy}
            onChange={(e) =>
              setSelectedProviders((prev) => ({
                ...prev,
                [org.organization_id]: e.target.value,
              }))
            }
          >
            <option value="">All active platform providers</option>
            {availableProviders.map((provider) => (
              <option key={provider} value={provider}>
                Only {provider}
              </option>
            ))}
          </select>
        ) : null}

        <Button
          variant={force ? 'outline' : 'default'}
          onClick={() => void handleProvision(org.organization_id, force)}
          disabled={busy || availableProviders.length === 0}
        >
          {busy ? (
            <Loader2 className="animate-spin" />
          ) : force ? (
            <RefreshCw />
          ) : (
            <ServerCog className="text-current" />
          )}
          {actionLabel}
        </Button>
      </div>
    );
  };

  const renderOrgTitle = (org: ProvisioningOrganization, status: ProvisioningStatus) => (
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-medium">
        Organization {org.organization_id}
        {org.owner_email ? ` (${org.owner_email})` : ''}
      </span>
      <Badge className={STATUS_STYLES[status]} variant="outline">
        {status}
      </Badge>
      {org.is_backfilled && <Badge variant="outline">Operator workspace</Badge>}
    </div>
  );

  return (
    <PageLayout
      title="Provisioning"
      description="Choose which providers to assign to each organization using the provider dropdown on that organization's row."
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" asChild>
            <Link href="/provider-connections">Providers</Link>
          </Button>
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : undefined} />
            Refresh
          </Button>
        </div>
      }
    >
      {!loading && pendingOrgs.length > 0 && availableProviders.length === 0 ? (
        <Card className="border-amber-500/40 bg-amber-500/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CircleAlert className="size-4 text-amber-600 dark:text-amber-400" />
              No active platform provider connections configured
            </CardTitle>
            <CardDescription>
              Provisioning copies active platform provider credentials into each client organization. Add a provider and enable it for clients under{' '}
              <Link href="/provider-connections" className="font-medium underline">
                Providers
              </Link>{' '}
              (in the Client provisioning providers section) to enable Provision.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : availableProviders.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Available platform providers</CardTitle>
            <CardDescription>
              Select any combination of these from an organization&apos;s provider dropdown below. Manage or add more under{' '}
              <Link href="/provider-connections" className="underline">
                Providers
              </Link>
              .
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {availableConnections.length > 0
              ? availableConnections.map((conn) => (
                  <Badge key={conn.uuid} variant="secondary">
                    {conn.name} ({conn.provider})
                  </Badge>
                ))
              : availableProviders.map((provider) => (
                  <Badge key={provider} variant="secondary">
                    {provider}
                  </Badge>
                ))}
          </CardContent>
        </Card>
      ) : null}

      <PageSection
        title="Awaiting provisioning"
        description={
          pendingOrgs.length === 0
            ? 'Every organization has been provisioned.'
            : `${pendingOrgs.length} organization${pendingOrgs.length === 1 ? '' : 's'} cannot run yet.`
        }
      >
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Loading organizations…
          </div>
        ) : pendingOrgs.length === 0 ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <CheckCircle2 className="text-emerald-600 dark:text-emerald-400" />
            Nothing waiting. New self-serve signups will appear here.
          </div>
        ) : (
          <ul className="divide-y">
            {pendingOrgs.map((org) => {
              const status: ProvisioningStatus = org.status ?? 'pending';
              return (
                <li
                  key={org.organization_id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0 flex-1">
                    {renderOrgTitle(org, status)}
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {org.provider_id} · signed up {formatDate(org.created_at)}
                    </p>
                    {renderOrgProviders(org)}
                    {org.detail && (
                      <p className="mt-1 flex items-start gap-1 text-sm text-amber-700 dark:text-amber-300">
                        <CircleAlert className="mt-0.5 shrink-0" />
                        {org.detail}
                      </p>
                    )}
                  </div>

                  {renderProvisionControls(org, {
                    force: false,
                    defaultLabel:
                      status === 'failed' ? 'Retry provisioning' : 'Provision',
                  })}
                </li>
              );
            })}
          </ul>
        )}
      </PageSection>

      {!loading && provisionedOrgs.length > 0 && (
        <PageSection
          title="Provisioned organizations"
          description="Active organizations. Use each row's provider dropdown to assign or update its providers."
        >
          <ul className="divide-y">
            {provisionedOrgs.map((org) => (
              <li
                key={org.organization_id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0 flex-1">
                  {renderOrgTitle(org, 'provisioned')}
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {org.provider_id}
                    {org.provisioned_at
                      ? ` · provisioned ${formatDate(org.provisioned_at)}`
                      : ''}
                    {org.detail ? ` · ${org.detail}` : ''}
                  </p>
                  {renderOrgProviders(org)}
                </div>

                {!org.is_backfilled &&
                  renderProvisionControls(org, {
                    force: true,
                    defaultLabel: 'Sync providers',
                  })}
              </li>
            ))}
          </ul>
        </PageSection>
      )}

      <Dialog
        open={customOrgId !== null}
        onOpenChange={(open) => {
          if (!open) setCustomOrgId(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Configure provider for Organization {customOrgId}
            </DialogTitle>
            <DialogDescription>
              Saves a dedicated provider connection directly on Organization {customOrgId}, sets it in its default model configuration, and marks the organization provisioned. Other organizations do not share this key.
            </DialogDescription>
          </DialogHeader>
          {catalog ? (
            <ConnectionEditor
              embedded
              catalog={catalog}
              onSave={async (payload) => {
                const targetOrg = customOrgId;
                const resp = await client.post({
                  url: `/api/v1/platform/provisioning/${targetOrg}/provider-connection`,
                  body: payload,
                });
                if (resp.error || !resp.data) {
                  throw new Error(
                    detailFromError(resp.error, 'Failed to save provider connection'),
                  );
                }
                return (resp.data as { connection: ProviderConnection }).connection;
              }}
              onSaved={async () => {
                const targetOrg = customOrgId;
                setCustomOrgId(null);
                toast.success(`Provider configured for Organization ${targetOrg}`);
                await load();
              }}
            />
          ) : (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="animate-spin" />
              Loading provider schemas…
            </div>
          )}
        </DialogContent>
      </Dialog>
    </PageLayout>
  );
}
