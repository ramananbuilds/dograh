// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getWallet = vi.fn();
const getLedger = vi.fn();
const listTopUps = vi.fn();
const listInvoices = vi.fn();
const createTopUp = vi.fn();

vi.mock('@/client/sdk.gen', () => ({
  getWalletApiV1BillingWalletGet: (...a: unknown[]) => getWallet(...a),
  getLedgerApiV1BillingLedgerGet: (...a: unknown[]) => getLedger(...a),
  listTopUpsApiV1BillingTopUpsGet: (...a: unknown[]) => listTopUps(...a),
  listInvoicesApiV1BillingInvoicesGet: (...a: unknown[]) => listInvoices(...a),
  createTopUpApiV1BillingTopUpsPost: (...a: unknown[]) => createTopUp(...a),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: '1' }, loading: false }),
}));

import { render, screen, waitFor } from '@testing-library/react';

import LocalBillingPage from '@/app/billing/LocalBillingPage';

const WALLET = {
  balance_usd: 1.5,
  spent_usd: 0.25,
  credited_usd: 1.75,
  updated_at: null,
};

const LEDGER = [
  {
    id: 1,
    created_at: '2026-11-27T10:00:00Z',
    kind: 'call',
    voice_name: 'Aria',
    tier: 'standard',
    duration_seconds: 30,
    price_per_minute_usd: 0.3,
    amount_usd: 0.15,
    workflow_run_id: 5,
    workflow_id: 2,
  },
];

beforeEach(() => {
  getWallet.mockReset();
  getLedger.mockReset();
  listTopUps.mockReset();
  listInvoices.mockReset();
  createTopUp.mockReset();

  getWallet.mockResolvedValue({ data: WALLET });
  getLedger.mockResolvedValue({ data: LEDGER });
  listTopUps.mockResolvedValue({ data: [] });
  listInvoices.mockResolvedValue({ data: [] });
});

describe('LocalBillingPage', () => {
  it('renders the balance, spend and credit totals', async () => {
    render(<LocalBillingPage />);

    expect(await screen.findByText('$1.50')).toBeTruthy();
    expect(screen.getByText('$0.25')).toBeTruthy();
    expect(screen.getByText('$1.75')).toBeTruthy();
  });

  it('lists a charge with its voice, rate and amount', async () => {
    render(<LocalBillingPage />);
    await screen.findByText('$1.50');

    expect(await screen.findByText('Aria')).toBeTruthy();
    expect(screen.getByText('30s')).toBeTruthy();
    // Rate and amount are deliberately different values in the fixture so the
    // two columns cannot be confused for one another.
    expect(screen.getByText('$0.30')).toBeTruthy();
    // The amount cell prefixes the sign, so match it as a whole.
    expect(screen.getByText(/−\$0\.15/)).toBeTruthy();
  });

  it('shows the pending top-ups so a client knows what is outstanding', async () => {
    listTopUps.mockResolvedValue({
      data: [
        {
          id: 1,
          amount_usd: 10,
          method: 'upi',
          status: 'pending',
          reference: 'UPI-123',
          created_at: '2026-11-27T10:00:00Z',
        },
      ],
    });
    render(<LocalBillingPage />);
    await screen.findByText('$1.50');

    expect(await screen.findByText(/Awaiting verification/)).toBeTruthy();
    expect(screen.getByText(/UPI-123/)).toBeTruthy();
  });

  it('warns that new calls are blocked at a zero balance', async () => {
    getWallet.mockResolvedValue({
      data: { ...WALLET, balance_usd: 0 },
    });
    render(<LocalBillingPage />);

    expect(
      await screen.findByText(/New calls are blocked until you add credit/),
    ).toBeTruthy();
  });

  it('submits a top-up request', async () => {
    createTopUp.mockResolvedValue({
      data: {
        id: 1,
        amount_usd: 10,
        method: 'upi',
        status: 'pending',
        reference: 'UPI-9',
        created_at: null,
      },
    });
    render(<LocalBillingPage />);
    await screen.findByText('$1.50');

    const amount = screen.getByPlaceholderText('10.00');
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    setter?.call(amount, '10');
    amount.dispatchEvent(new Event('input', { bubbles: true }));

    const reference = screen.getByPlaceholderText('UPI transaction id / UTR');
    setter?.call(reference, 'UPI-9');
    reference.dispatchEvent(new Event('input', { bubbles: true }));

    const button = await screen.findByRole('button', { name: /Request top-up/i });
    button.click();

    await waitFor(() => expect(createTopUp).toHaveBeenCalled());
  });

  it('does not render provider names or base rates', async () => {
    render(<LocalBillingPage />);
    await screen.findByText('$1.50');

    expect(document.body.textContent).not.toContain('elevenlabs');
    expect(document.body.textContent).not.toContain('base rate');
  });

  it('shows an empty state when nothing has been used', async () => {
    getLedger.mockResolvedValue({ data: [] });
    render(<LocalBillingPage />);
    await screen.findByText('$1.50');

    expect(await screen.findByText('No charges yet.')).toBeTruthy();
  });
});
