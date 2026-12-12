"use client";

import { CheckCircle2, CircleAlert, Loader2, RefreshCw, ServerCog } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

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

interface PendingOrganization {
  organization_id: number;
  provider_id: string;
  created_at: string | null;
  status?: string;
}

interface ProvisioningState {
  organization_id: number;
  status: ProvisioningStatus;
  detail: string | null;
  provisioned_at: string | null;
  available_providers: string[];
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

  const [pending, setPending] = useState<PendingOrganization[]>([]);
  const [states, setStates] = useState<Record<number, ProvisioningState>>({});
  const [loading, setLoading] = useState(true);
  const [busyOrgId, setBusyOrgId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await pendingProvisioningApiV1PlatformProvisioningPendingGet();
      if (response.error || !response.data) {
        toast.error(detailFromError(response.error, 'Failed to load pending organizations'));
        return;
      }
      const rows = response.data as unknown as PendingOrganization[];
      setPending(rows);

      // The pending list only carries org ids; the detail (which provider, when,
      // and any failure reason) comes from the per-org status endpoint.
      const entries = await Promise.all(
        rows.map(async (row) => {
          const status = await getProvisioningStatusApiV1PlatformProvisioningOrganizationIdGet({
            path: { organization_id: row.organization_id },
          });
          return [row.organization_id, status.data as unknown as ProvisioningState] as const;
        }),
      );
      setStates(Object.fromEntries(entries.filter(([, value]) => !!value)));
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load pending organizations'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const handleProvision = async (organizationId: number) => {
    setBusyOrgId(organizationId);
    try {
      const response = await provisionApiV1PlatformProvisioningOrganizationIdPost({
        path: { organization_id: organizationId },
        body: { organization_id: organizationId },
      });
      if (response.error || !response.data) {
        toast.error(detailFromError(response.error, 'Provisioning failed'));
        return;
      }
      toast.success(`Organization ${organizationId} provisioned`);
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Provisioning failed'));
    } finally {
      setBusyOrgId(null);
    }
  };

  const availableProviders = Array.from(
    new Set(Object.values(states).flatMap((state) => state.available_providers ?? [])),
  );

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
      {!loading && pending.length > 0 && availableProviders.length === 0 ? (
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
              A new organization is provisioned onto the first of these. Enable more under{' '}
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
          pending.length === 0
            ? 'Every organization has been provisioned.'
            : `${pending.length} organization${pending.length === 1 ? '' : 's'} cannot run yet.`
        }
      >
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Loading organizations…
          </div>
        ) : pending.length === 0 ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <CheckCircle2 className="text-emerald-600 dark:text-emerald-400" />
            Nothing waiting. New self-serve signups will appear here.
          </div>
        ) : (
          <ul className="divide-y">
            {pending.map((org) => {
              const state = states[org.organization_id];
              const status: ProvisioningStatus = state?.status ?? 'pending';
              const busy = busyOrgId === org.organization_id;

              return (
                <li
                  key={org.organization_id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">Organization {org.organization_id}</span>
                      <Badge className={STATUS_STYLES[status]} variant="outline">
                        {status}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {org.provider_id} · signed up {formatDate(org.created_at)}
                    </p>
                    {state?.detail && (
                      <p className="mt-1 flex items-start gap-1 text-sm text-amber-700 dark:text-amber-300">
                        <CircleAlert className="mt-0.5 shrink-0" />
                        {state.detail}
                      </p>
                    )}
                  </div>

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
                </li>
              );
            })}
          </ul>
        )}
      </PageSection>
    </PageLayout>
  );
}
