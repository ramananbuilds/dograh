"use client";

import { CheckCircle2, CircleAlert, Loader2, RefreshCw, ServerCog } from 'lucide-react';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';

type ProvisioningStatus = 'pending' | 'provisioned' | 'failed';

interface ConfiguredProvider {
  uuid: string;
  name: string;
  provider: string;
  is_active: boolean;
}

interface ProvisioningOrganization {
  organization_id: number;
  provider_id: string;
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

export default function ProvisioningPage() {
  const { user, loading: authLoading } = useAuth();
  const hasFetched = useRef(false);

  const [organizations, setOrganizations] = useState<ProvisioningOrganization[]>([]);
  const [availableProviders, setAvailableProviders] = useState<string[]>([]);
  const [selectedProviders, setSelectedProviders] = useState<Record<number, string>>({});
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
        setOrganizations(data.organizations ?? []);
        setAvailableProviders(data.available_providers ?? []);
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

  const handleProvision = async (organizationId: number, force = false) => {
    setBusyOrgId(organizationId);
    const chosenProvider = selectedProviders[organizationId] || null;
    try {
      const response = await provisionApiV1PlatformProvisioningOrganizationIdPost({
        path: { organization_id: organizationId },
        body: {
          organization_id: organizationId,
          ...(chosenProvider ? { provider: chosenProvider } : {}),
          ...(force ? { force: true } : {}),
        },
      });
      if (response.error || !response.data) {
        toast.error(detailFromError(response.error, 'Provisioning failed'));
        return;
      }
      toast.success(
        force
          ? `Organization ${organizationId} synced`
          : `Organization ${organizationId} provisioned`,
      );
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Provisioning failed'));
    } finally {
      setBusyOrgId(null);
    }
  };

  const pendingOrgs = organizations.filter((org) => org.status !== 'provisioned');
  const provisionedOrgs = organizations.filter((org) => org.status === 'provisioned');

  const renderOrgProviders = (org: ProvisioningOrganization) => {
    const activeConfigured = (org.configured_providers ?? []).filter(
      (item) => item.is_active,
    );
    const configuredKeys = new Set(
      activeConfigured.map((item) => item.provider.toLowerCase()),
    );
    const addableProviders = availableProviders.filter(
      (provider) => !configuredKeys.has(provider.toLowerCase()),
    );

    return (
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>In org:</span>
        {activeConfigured.length === 0 ? (
          <span>none</span>
        ) : (
          activeConfigured.map((conn) => (
            <Badge key={conn.uuid} variant="secondary">
              {conn.name !== conn.provider
                ? `${conn.name} (${conn.provider})`
                : conn.provider}
            </Badge>
          ))
        )}
        {!org.is_backfilled && addableProviders.length > 0 && (
          <>
            <span className="ml-2">Available to provision:</span>
            {addableProviders.map((provider) => (
              <Badge key={provider} variant="outline">
                {provider}
              </Badge>
            ))}
          </>
        )}
      </div>
    );
  };

  return (
    <PageLayout
      title="Provisioning"
      description="Self-serve signups land here. Provisioning gives an organization the platform's provider connectivity and marks it ready to run."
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
              Provisioning copies the platform&apos;s active provider credentials into each client organization. Add a provider and enable it for clients under{' '}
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
              All active platform providers below are mapped across LLM, STT, TTS, and embeddings when provisioning. Enable or manage keys under{' '}
              <Link href="/provider-connections" className="underline">
                Providers
              </Link>
              .
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {availableProviders.map((provider) => (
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
              const busy = busyOrgId === org.organization_id;

              return (
                <li
                  key={org.organization_id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">
                        Organization {org.organization_id}
                      </span>
                      <Badge className={STATUS_STYLES[status]} variant="outline">
                        {status}
                      </Badge>
                    </div>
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

                  <div className="flex flex-wrap items-center gap-2">
                    {availableProviders.length > 1 && (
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
                    )}
                    <Button
                      onClick={() => void handleProvision(org.organization_id)}
                      disabled={busy || availableProviders.length === 0}
                    >
                      {busy ? (
                        <Loader2 className="animate-spin" />
                      ) : (
                        <ServerCog className="text-current" />
                      )}
                      {status === 'failed' ? 'Retry provisioning' : 'Provision'}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </PageSection>

      {!loading && provisionedOrgs.length > 0 && (
        <PageSection
          title="Provisioned organizations"
          description="Active organizations and the provider connections currently configured inside each workspace."
        >
          <ul className="divide-y">
            {provisionedOrgs.map((org) => {
              const busy = busyOrgId === org.organization_id;
              return (
                <li
                  key={org.organization_id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">
                        Organization {org.organization_id}
                      </span>
                      <Badge
                        className={STATUS_STYLES.provisioned}
                        variant="outline"
                      >
                        provisioned
                      </Badge>
                      {org.is_backfilled && (
                        <Badge variant="outline">Operator workspace</Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {org.provider_id}
                      {org.provisioned_at
                        ? ` · provisioned ${formatDate(org.provisioned_at)}`
                        : ''}
                      {org.detail ? ` · ${org.detail}` : ''}
                    </p>
                    {renderOrgProviders(org)}
                  </div>

                  {!org.is_backfilled && (
                    <div className="flex flex-wrap items-center gap-2">
                      {availableProviders.length > 1 && (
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
                      )}
                      <Button
                        variant="outline"
                        onClick={() =>
                          void handleProvision(org.organization_id, true)
                        }
                        disabled={busy || availableProviders.length === 0}
                      >
                        {busy ? (
                          <Loader2 className="animate-spin" />
                        ) : (
                          <RefreshCw />
                        )}
                        Sync providers
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </PageSection>
      )}
    </PageLayout>
  );
}
