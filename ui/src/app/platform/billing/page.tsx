"use client";

import { Check, Loader2, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  adminListInvoicesApiV1BillingAdminInvoicesGet,
  adminListTopUpsApiV1BillingAdminTopUpsGet,
  adminMarkPaidApiV1BillingAdminTopUpsRequestIdPayPost,
  adminPushInvoiceApiV1BillingAdminInvoicesInvoiceIdPushPost,
  adminRejectApiV1BillingAdminTopUpsRequestIdRejectPost,
  adminRetryFailedApiV1BillingAdminInvoicesRetryFailedPost,
} from '@/client/sdk.gen';
import { PageLayout, PageSection } from '@/components/layout/PageLayout';
import { Badge } from '@/components/ui/badge';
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

interface TopUpRow {
  id: number;
  organization_id: number;
  owner_email?: string | null;
  amount_usd: number;
  method: string;
  status: string;
  reference: string | null;
  note: string | null;
  created_at: string | null;
}

interface InvoiceRow {
  id: number;
  invoice_number: string;
  organization_id: number;
  total_usd: number;
  status: string;
  erpnext_status: string;
  erpnext_id: string | null;
  erpnext_error: string | null;
}

function when(value: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

export default function PlatformBillingPage() {
  const { user, loading: authLoading } = useAuth();
  const billingCurrency = useBillingCurrency();
  const money = (value: number | null | undefined) =>
    formatBillingMoney(value, billingCurrency, 2, 2);
  const hasFetched = useRef(false);

  const [topUps, setTopUps] = useState<TopUpRow[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [topUpRes, invoiceRes] = await Promise.all([
        adminListTopUpsApiV1BillingAdminTopUpsGet(),
        adminListInvoicesApiV1BillingAdminInvoicesGet(),
      ]);
      if (topUpRes.error) {
        toast.error(detailFromError(topUpRes.error, 'Failed to load top-ups'));
      } else if (topUpRes.data) {
        setTopUps(topUpRes.data as unknown as TopUpRow[]);
      }
      if (invoiceRes.error) {
        toast.error(detailFromError(invoiceRes.error, 'Failed to load invoices'));
      } else if (invoiceRes.data) {
        setInvoices(invoiceRes.data as unknown as InvoiceRow[]);
      }
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to load platform billing'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user || hasFetched.current) return;
    hasFetched.current = true;
    void load();
  }, [authLoading, user, load]);

  const markPaid = async (row: TopUpRow) => {
    setBusy(`pay-${row.id}`);
    try {
      const response = await adminMarkPaidApiV1BillingAdminTopUpsRequestIdPayPost({
        path: { request_id: row.id },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to mark the top-up paid'));
        return;
      }
      toast.success(`Credited ${money(row.amount_usd)} to organization ${row.organization_id}`);
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to mark the top-up paid'));
    } finally {
      setBusy(null);
    }
  };

  const reject = async (row: TopUpRow) => {
    setBusy(`reject-${row.id}`);
    try {
      const response = await adminRejectApiV1BillingAdminTopUpsRequestIdRejectPost({
        path: { request_id: row.id },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to reject the top-up'));
        return;
      }
      toast.success(`Top-up ${row.id} rejected`);
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to reject the top-up'));
    } finally {
      setBusy(null);
    }
  };

  const pushInvoice = async (row: InvoiceRow) => {
    setBusy(`push-${row.id}`);
    try {
      const response = await adminPushInvoiceApiV1BillingAdminInvoicesInvoiceIdPushPost({
        path: { invoice_id: row.id },
      });
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to push the invoice'));
        return;
      }
      toast.success(
        response.data?.pushed
          ? `Invoice ${row.invoice_number} filed`
          : `Invoice ${row.invoice_number} could not be filed`,
      );
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to push the invoice'));
    } finally {
      setBusy(null);
    }
  };

  const retryFailed = async () => {
    setBusy('retry');
    try {
      const response = await adminRetryFailedApiV1BillingAdminInvoicesRetryFailedPost();
      if (response.error) {
        toast.error(detailFromError(response.error, 'Failed to retry the pushes'));
        return;
      }
      const pushed = response.data?.pushed ?? 0;
      toast.success(pushed > 0 ? `Filed ${pushed} invoice(s)` : 'Nothing to retry');
      await load();
    } catch (error) {
      toast.error(detailFromError(error, 'Failed to retry the pushes'));
    } finally {
      setBusy(null);
    }
  };

  const pending = topUps.filter((row) => row.status === 'pending');
  const failedInvoices = invoices.filter((row) => row.erpnext_status === 'failed');

  return (
    <PageLayout
      title="Platform billing"
      description="Verify offline payments and file invoices with accounting. Marking a top-up paid credits the client's wallet once — pressing it again does nothing."
      actions={
        <>
          <Button variant="outline" onClick={() => void retryFailed()} disabled={busy === 'retry'}>
            {busy === 'retry' ? (
              <Loader2 className="animate-spin" />
            ) : (
              <RefreshCw />
            )}
            Retry failed pushes
          </Button>
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : undefined} />
            Refresh
          </Button>
        </>
      }
    >
      <PageSection
        title="Top-ups awaiting verification"
        description={
          pending.length === 0
            ? 'Nothing waiting.'
            : `${pending.length} transfer${pending.length === 1 ? '' : 's'} to verify against the bank statement.`
        }
      >
        {loading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Loading…
          </div>
        ) : pending.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">Nothing waiting.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Org</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead>Requested</TableHead>
                <TableHead className="text-right">Decision</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pending.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <div className="font-medium">
                      {row.owner_email ?? `Org #${row.organization_id}`}
                    </div>
                    {row.owner_email && (
                      <div className="text-xs text-muted-foreground">
                        Org #{row.organization_id}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>{money(row.amount_usd)}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {row.method.toUpperCase()}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {row.reference ?? '—'}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {when(row.created_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button
                        size="sm"
                        onClick={() => void markPaid(row)}
                        disabled={busy === `pay-${row.id}`}
                      >
                        {busy === `pay-${row.id}` ? (
                          <Loader2 className="animate-spin" />
                        ) : (
                          <Check />
                        )}
                        Mark paid
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void reject(row)}
                        disabled={busy === `reject-${row.id}`}
                      >
                        {busy === `reject-${row.id}` ? (
                          <Loader2 className="animate-spin" />
                        ) : (
                          <X />
                        )}
                        Reject
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </PageSection>

      <PageSection
        title="Invoices"
        description={
          failedInvoices.length > 0
            ? `${failedInvoices.length} invoice(s) failed to file and can be retried.`
            : 'Filed invoices, newest first.'
        }
      >
        {invoices.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">No invoices yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Invoice</TableHead>
                <TableHead>Org</TableHead>
                <TableHead>Total</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Accounting</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="font-medium">{row.invoice_number}</TableCell>
                  <TableCell>{row.organization_id}</TableCell>
                  <TableCell>{money(row.total_usd)}</TableCell>
                  <TableCell>
                    <Badge variant={row.status === 'paid' ? 'secondary' : 'outline'}>
                      {row.status}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        row.erpnext_status === 'failed' ? 'destructive' : 'outline'
                      }
                    >
                      {row.erpnext_status}
                    </Badge>
                    {row.erpnext_error && (
                      <p className="mt-1 max-w-64 truncate text-xs text-muted-foreground">
                        {row.erpnext_error}
                      </p>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void pushInvoice(row)}
                      disabled={busy === `push-${row.id}`}
                    >
                      {busy === `push-${row.id}` ? (
                        <Loader2 className="animate-spin" />
                      ) : null}
                      Push
                    </Button>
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
