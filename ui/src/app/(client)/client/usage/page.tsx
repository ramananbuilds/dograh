'use client';

import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { getLedgerApiV1BillingLedgerGet, getWalletApiV1BillingWalletGet } from '@/client/sdk.gen';
import { PageLayout, PageSection } from '@/components/layout/PageLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';

interface LedgerRow {
  id: number;
  created_at: string | null;
  kind: string;
  voice_name: string | null;
  tier: string | null;
  duration_seconds: number;
  amount_usd: number;
}

interface WalletState {
  balance_usd: number;
  spent_usd: number;
}

function usd(value: number | null | undefined): string {
  return (value ?? 0).toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

/**
 * What the client has spent, by voice.
 *
 * Deliberately not the operator's `MetricsCards`: that component reports
 * platform-side telemetry (infrastructure, provider health) which is not a
 * client's business. Cost per call comes from the `usage_events` ledger, so it
 * is the number the client was actually charged.
 */
export default function ClientUsagePage() {
  const { user, loading: authLoading } = useAuth();
  const hasFetched = useRef(false);

  const [wallet, setWallet] = useState<WalletState | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  // A failed load is not the same as "no calls yet": without this the page
  // renders three zero cards and an empty table, which reads as a real balance.
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [walletRes, ledgerRes] = await Promise.all([
        getWalletApiV1BillingWalletGet(),
        getLedgerApiV1BillingLedgerGet({ query: { limit: 200 } }),
      ]);
      if (walletRes.error) {
        setError(detailFromError(walletRes.error, 'Failed to load your usage'));
      } else if (walletRes.data) {
        setWallet(walletRes.data as unknown as WalletState);
      }
      if (ledgerRes.error) {
        setError(detailFromError(ledgerRes.error, 'Failed to load your usage'));
      } else if (ledgerRes.data) {
        setLedger(ledgerRes.data as unknown as LedgerRow[]);
      }
    } catch (loadError) {
      setError(detailFromError(loadError, 'Failed to load your usage'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const byVoice = ledger
    .filter((row) => row.kind === 'call')
    .reduce<Record<string, { seconds: number; amount: number; calls: number }>>(
      (accumulator, row) => {
        const key = row.voice_name ?? 'Unknown voice';
        const current = accumulator[key] ?? { seconds: 0, amount: 0, calls: 0 };
        accumulator[key] = {
          seconds: current.seconds + row.duration_seconds,
          amount: current.amount + row.amount_usd,
          calls: current.calls + 1,
        };
        return accumulator;
      },
      {},
    );

  const totalSeconds = ledger
    .filter((row) => row.kind === 'call')
    .reduce((sum, row) => sum + row.duration_seconds, 0);

  if (error && !loading) {
    return (
      <PageLayout
        title="Usage"
        description="What you have spent, and on which voices."
      >
        <Card>
          <CardContent className="flex flex-col items-start gap-3 py-8">
            <p className="text-sm text-destructive">{error}</p>
            <Button variant="outline" onClick={() => void load()}>
              Try again
            </Button>
          </CardContent>
        </Card>
      </PageLayout>
    );
  }

  return (
    <PageLayout
      title="Usage"
      description="What you have spent, and on which voices."
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Balance</div>
            <div className="text-3xl font-bold">{usd(wallet?.balance_usd)}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Total spent</div>
            <div className="text-3xl font-bold">{usd(wallet?.spent_usd)}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Talk time</div>
            <div className="text-3xl font-bold">
              {Math.round(totalSeconds / 60)} min
            </div>
          </CardContent>
        </Card>
      </div>

      <PageSection
        title="Spend by voice"
        description="Cost per minute differs by voice and quality tier."
      >
        {loading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Loading…
          </div>
        ) : Object.keys(byVoice).length === 0 ? (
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
              {Object.entries(byVoice)
                .sort(([, a], [, b]) => b.amount - a.amount)
                .map(([voice, totals]) => (
                  <TableRow key={voice}>
                    <TableCell className="font-medium">{voice}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {totals.calls}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {totals.seconds}s
                    </TableCell>
                    <TableCell className="text-right font-medium">
                      {usd(totals.amount)}
                    </TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        )}
      </PageSection>

      <PageSection
        title="Recent calls"
        description="Newest first."
      >
        {ledger.filter((row) => row.kind === 'call').length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">No calls yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Voice</TableHead>
                <TableHead>Duration</TableHead>
                <TableHead className="text-right">Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ledger
                .filter((row) => row.kind === 'call')
                .slice(0, 50)
                .map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {row.created_at
                        ? new Date(row.created_at).toLocaleString()
                        : '—'}
                    </TableCell>
                    <TableCell>{row.voice_name ?? '—'}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {row.duration_seconds}s
                    </TableCell>
                    <TableCell className="text-right font-medium">
                      {usd(row.amount_usd)}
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
