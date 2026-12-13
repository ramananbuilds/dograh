'use client';

import { Loader2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { getDashboardSummaryApiV1OrganizationsDashboardSummaryGet } from '@/client/sdk.gen';
import { ClientMetricsCards } from '@/components/client/ClientMetricsCards';
import { PageLayout, PageSection } from '@/components/layout/PageLayout';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useBillingCurrency } from '@/context/AppConfigContext';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';
import { formatBillingMoney } from '@/lib/billingDisplay';

interface SpendByVoice {
  voice: string;
  calls: number;
  seconds: number;
  cost_usd: number;
}

interface Summary {
  calls: number;
  talk_seconds: number;
  cost_usd: number;
  balance_usd: number;
  average_duration_seconds: number;
  p95_duration_seconds: number;
  success_rate: number | null;
  active_calls: number;
  spend_by_voice: SpendByVoice[];
  provisioning_status?: string;
  is_client_org?: boolean;
}

function duration(seconds: number | null | undefined): string {
  if (!seconds) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${(seconds / 60).toFixed(1)} min`;
}

export default function ClientDashboardPage() {
  const { user, loading: authLoading } = useAuth();
  const billingCurrency = useBillingCurrency();
  const money = (value: number | null | undefined) =>
    formatBillingMoney(value, billingCurrency, 2, 2);
  const hasFetched = useRef(false);

  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response =
        await getDashboardSummaryApiV1OrganizationsDashboardSummaryGet();
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to load your dashboard'));
        return;
      }
      if (response.data) {
        setSummary(response.data as unknown as Summary);
      }
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load your dashboard'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const metrics = summary
    ? [
        {
          label: 'Calls',
          value: String(summary.calls),
          hint: summary.active_calls > 0 ? `${summary.active_calls} in progress` : undefined,
        },
        { label: 'Total cost', value: money(summary.cost_usd) },
        { label: 'Balance', value: money(summary.balance_usd) },
        {
          label: 'Avg duration',
          value: duration(summary.average_duration_seconds),
        },
        { label: '95th percentile', value: duration(summary.p95_duration_seconds) },
        {
          label: 'Success rate',
          value:
            summary.success_rate === null
              ? '—'
              : `${Math.round(summary.success_rate * 100)}%`,
          hint:
            summary.success_rate === null ? 'No calls finished yet' : undefined,
        },
      ]
    : [];

  return (
    <PageLayout
      title="Dashboard"
      description="Your agents at a glance."
      actions={
        <Button variant="outline" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={loading ? 'animate-spin' : undefined} />
          Refresh
        </Button>
      }
    >
      {summary &&
        (summary.provisioning_status === 'pending' ||
          summary.provisioning_status === 'failed') && (
          <div
            role="status"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
          >
            <p className="font-medium">
              {summary.provisioning_status === 'failed'
                ? 'Workspace activation needs attention'
                : 'Workspace awaiting activation'}
            </p>
            <p className="mt-1 text-muted-foreground">
              {summary.provisioning_status === 'failed'
                ? 'Provider activation failed on this workspace. Contact your platform administrator before running calls.'
                : 'Outbound calls require provider activation by the platform administrator. Meanwhile, you can design agents, browse the voice catalog, and add billing credit.'}
            </p>
          </div>
        )}
      {loading && !summary ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="animate-spin" />
          Loading…
        </div>
      ) : (
        <ClientMetricsCards metrics={metrics} />
      )}

      <PageSection
        title="Spend by voice"
        description="What each voice has cost you, most expensive first."
      >
        {!summary || summary.spend_by_voice.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">No calls yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Voice</TableHead>
                <TableHead>Calls</TableHead>
                <TableHead>Talk time</TableHead>
                <TableHead className="text-right">Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {summary.spend_by_voice.map((row) => (
                <TableRow key={row.voice}>
                  <TableCell className="font-medium">{row.voice}</TableCell>
                  <TableCell className="text-muted-foreground">{row.calls}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {duration(row.seconds)}
                  </TableCell>
                  <TableCell className="text-right font-medium">
                    {money(row.cost_usd)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </PageSection>
    </PageLayout>
  );
}
