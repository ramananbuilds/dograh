"use client";

import { ArrowDownLeft, ArrowUpRight, Copy, Loader2, RefreshCw, Wallet } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  createTopUpApiV1BillingTopUpsPost,
  getLedgerApiV1BillingLedgerGet,
  getWalletApiV1BillingWalletGet,
  listInvoicesApiV1BillingInvoicesGet,
  listTopUpsApiV1BillingTopUpsGet,
} from '@/client/sdk.gen';
import { PageLayout, PageSection } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useAppConfig, useBillingCurrency } from '@/context/AppConfigContext';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';
import { isAdminRole, useRole } from '@/lib/auth/roles';
import { formatBillingMoney } from '@/lib/billingDisplay';
import { copyTextToClipboard } from '@/lib/clipboard';

interface WalletState {
  balance_usd: number;
  spent_usd: number;
  credited_usd: number;
  updated_at: string | null;
  provisioning_status?: string;
  is_client_org?: boolean;
}

interface LedgerRow {
  id: number;
  created_at: string | null;
  kind: string;
  voice_name: string | null;
  tier: string | null;
  duration_seconds: number;
  price_per_minute_usd: number;
  amount_usd: number;
  workflow_run_id: number | null;
  workflow_id: number | null;
}

interface TopUpRow {
  id: number;
  amount_usd: number;
  method: string;
  status: string;
  reference: string | null;
  created_at: string | null;
}

interface InvoiceRow {
  id: number;
  invoice_number: string;
  total_usd: number;
  status: string;
  period_start: string | null;
  period_end: string | null;
}

const LEDGER_PAGE_SIZE = 25;

function when(value: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

const KIND_LABELS: Record<string, string> = {
  call: 'Call',
  top_up: 'Top-up',
  adjustment: 'Adjustment',
};

export default function LocalBillingPage() {
  const { user, loading: authLoading } = useAuth();
  const { role } = useRole();
  const { config } = useAppConfig();
  const billingCurrency = useBillingCurrency();
  const money = (value: number | null | undefined) =>
    formatBillingMoney(value, billingCurrency, 2, 4);
  const canRequestTopUp = !role || isAdminRole(role);
  const hasFetched = useRef(false);

  const [wallet, setWallet] = useState<WalletState | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [topUps, setTopUps] = useState<TopUpRow[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('upi');
  const [reference, setReference] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [walletRes, ledgerRes, topUpRes, invoiceRes] = await Promise.all([
        getWalletApiV1BillingWalletGet(),
        getLedgerApiV1BillingLedgerGet({ query: { limit: LEDGER_PAGE_SIZE } }),
        listTopUpsApiV1BillingTopUpsGet(),
        listInvoicesApiV1BillingInvoicesGet(),
      ]);

      if (walletRes.error) {
        toast.error(detailFromError(walletRes.error, 'Failed to load your balance'));
      } else if (walletRes.data) {
        setWallet(walletRes.data as unknown as WalletState);
      }
      if (!ledgerRes.error && ledgerRes.data) {
        setLedger(ledgerRes.data as unknown as LedgerRow[]);
      }
      if (!topUpRes.error && topUpRes.data) {
        setTopUps(topUpRes.data as unknown as TopUpRow[]);
      }
      if (!invoiceRes.error && invoiceRes.data) {
        setInvoices(invoiceRes.data as unknown as InvoiceRow[]);
      }
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load billing'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const handleTopUp = async () => {
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      toast.error('Enter an amount greater than zero.');
      return;
    }
    setSubmitting(true);
    try {
      const response = await createTopUpApiV1BillingTopUpsPost({
        body: {
          amount_usd: parsed,
          method,
          reference: reference.trim() || null,
        },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to request a top-up'));
        return;
      }
      toast.success('Top-up requested. It will be credited once it is verified.');
      setAmount('');
      setReference('');
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to request a top-up'));
    } finally {
      setSubmitting(false);
    }
  };

  const balance = wallet?.balance_usd ?? 0;
  const isEmpty = balance <= 0;
  const isClientOrg =
    wallet?.is_client_org ??
    Boolean((user as { is_client_org?: boolean } | null)?.is_client_org);
  const awaitingActivation =
    isClientOrg &&
    (wallet?.provisioning_status === 'pending' ||
      wallet?.provisioning_status === 'failed');

  return (
    <PageLayout
      title="Billing"
      description="Your balance, what you have spent, and your invoices."
      actions={
        <div className="flex items-center gap-2">
          {!isClientOrg && user && (
            <Button variant="outline" asChild>
              <Link href="/billing/mps">MPS Credits</Link>
            </Button>
          )}
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : undefined} />
            Refresh
          </Button>
        </div>
      }
    >
      {awaitingActivation && (
        <div
          role="status"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <p className="font-medium">
            {wallet?.provisioning_status === 'failed'
              ? 'Workspace activation needs attention'
              : 'Workspace awaiting activation'}
          </p>
          <p className="mt-1 text-muted-foreground">
            {wallet?.provisioning_status === 'failed'
              ? 'Provider setup encountered an issue on this workspace. Please contact your platform administrator.'
              : 'Your account is pending provider activation by the platform administrator before live calls can run. You can still build agents and request wallet credit below.'}
          </p>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Balance</CardDescription>
            <CardTitle className="flex items-center gap-2 text-3xl">
              <Wallet className="text-muted-foreground" />
              {money(balance)}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              {isEmpty
                ? 'New calls are blocked until you add credit. Calls already in progress are unaffected.'
                : 'Deducted per minute of call time, by voice and quality tier.'}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Total spent</CardDescription>
            <CardTitle className="text-3xl">{money(wallet?.spent_usd)}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">Across every call so far.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Total credited</CardDescription>
            <CardTitle className="text-3xl">{money(wallet?.credited_usd)}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Top-ups and adjustments, including your signup credit.
            </p>
          </CardContent>
        </Card>
      </div>

      {canRequestTopUp && (
        <PageSection
          title="Add credit"
          description="Pay by UPI or bank transfer, then submit the reference here. Credit is added once the transfer is verified."
        >
          <div className="mb-4 rounded-md border bg-muted/40 p-3 text-sm">
            {config?.billingUpiId || config?.billingBankDetails ? (
              <div className="space-y-1.5">
                {config.billingUpiId && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">UPI ID:</span>
                    <code className="rounded bg-background px-1.5 py-0.5 font-mono text-xs">
                      {config.billingUpiId}
                    </code>
                    {config.billingUpiName && (
                      <span className="text-muted-foreground">
                        ({config.billingUpiName})
                      </span>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() => {
                        void copyTextToClipboard(config.billingUpiId!).then(
                          () => toast.success('UPI ID copied'),
                          () => toast.error('Could not copy UPI ID'),
                        );
                      }}
                    >
                      <Copy className="mr-1 h-3 w-3" />
                      Copy
                    </Button>
                  </div>
                )}
                {config.billingBankDetails && (
                  <p className="text-muted-foreground">
                    <span className="font-medium text-foreground">Bank transfer:</span>{' '}
                    {config.billingBankDetails}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-muted-foreground">
                Transfer to the UPI ID or bank account provided by your workspace
                administrator, then enter the UTR / payment reference below.
              </p>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-4 sm:items-end">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                Amount ({billingCurrency})
              </Label>
              <Input
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={billingCurrency === 'INR' ? '500.00' : '10.00'}
                inputMode="decimal"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Method</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="upi">UPI</SelectItem>
                  <SelectItem value="bank">Bank transfer</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                Payment reference
              </Label>
              <Input
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="UPI transaction id / UTR"
              />
            </div>
            <Button onClick={() => void handleTopUp()} disabled={submitting}>
              {submitting ? <Loader2 className="animate-spin" /> : null}
              Request top-up
            </Button>
          </div>

          {topUps.filter((row) => row.status === 'pending').length > 0 && (
            <div className="mt-4 space-y-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
              <p className="text-sm font-medium">
                Awaiting verification
              </p>
              {topUps
                .filter((row) => row.status === 'pending')
                .map((row) => (
                  <p key={row.id} className="text-sm text-muted-foreground">
                    {money(row.amount_usd)} by {row.method.toUpperCase()}
                    {row.reference ? ` · ref ${row.reference}` : ''} · requested{' '}
                    {when(row.created_at)}
                  </p>
                ))}
            </div>
          )}
        </PageSection>
      )}

      <PageSection
        title="Usage"
        description="Every charge, newest first. The price shown is the one that applied at the time."
      >
        {loading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Loading…
          </div>
        ) : ledger.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">No charges yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Activity</TableHead>
                <TableHead>Voice</TableHead>
                <TableHead>Duration</TableHead>
                <TableHead>Rate / min</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ledger.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {when(row.created_at)}
                  </TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1">
                      {row.kind === 'call' ? (
                        <ArrowUpRight className="text-muted-foreground" />
                      ) : (
                        <ArrowDownLeft className="text-emerald-600 dark:text-emerald-400" />
                      )}
                      {KIND_LABELS[row.kind] ?? row.kind}
                    </span>
                  </TableCell>
                  <TableCell>
                    {row.voice_name ?? '—'}
                    {row.tier && (
                      <Badge variant="outline" className="ml-2">
                        {row.tier}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {row.duration_seconds > 0 ? `${row.duration_seconds}s` : '—'}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {row.price_per_minute_usd > 0
                      ? money(row.price_per_minute_usd)
                      : '—'}
                  </TableCell>
                  <TableCell className="text-right font-medium">
                    {row.kind === 'call' ? '−' : '+'}
                    {money(Math.abs(row.amount_usd))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </PageSection>

      <PageSection
        title="Invoices"
        description="One per billing period, generated from your usage."
      >
        {invoices.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">No invoices yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Invoice</TableHead>
                <TableHead>Period</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="font-medium">{row.invoice_number}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {when(row.period_start)} → {when(row.period_end)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={row.status === 'paid' ? 'secondary' : 'outline'}>
                      {row.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-medium">
                    {money(row.total_usd)}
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
