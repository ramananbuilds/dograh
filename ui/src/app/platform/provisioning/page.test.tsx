// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pendingProvisioning = vi.fn();
const getProvisioningStatus = vi.fn();
const provisionOrg = vi.fn();
const clientGet = vi.fn();

vi.mock('@/client/sdk.gen', () => ({
  pendingProvisioningApiV1PlatformProvisioningPendingGet: (...a: unknown[]) =>
    pendingProvisioning(...a),
  getProvisioningStatusApiV1PlatformProvisioningOrganizationIdGet: (
    ...a: unknown[]
  ) => getProvisioningStatus(...a),
  provisionApiV1PlatformProvisioningOrganizationIdPost: (...a: unknown[]) =>
    provisionOrg(...a),
}));

vi.mock('@/client/client.gen', () => ({
  client: {
    get: (...a: unknown[]) => clientGet(...a),
  },
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: '1' }, loading: false }),
}));

import ProvisioningPage from '@/app/platform/provisioning/page';

beforeEach(() => {
  vi.clearAllMocks();
  clientGet.mockResolvedValue({ data: null, error: null });
  pendingProvisioning.mockResolvedValue({
    data: [
      {
        organization_id: 2,
        provider_id: 'org_test_2',
        created_at: '2026-12-01T10:00:00Z',
        status: 'pending',
      },
    ],
  });
});

describe('ProvisioningPage', () => {
  it('explains why Provision is disabled when no platform provider connections exist', async () => {
    getProvisioningStatus.mockResolvedValue({
      data: {
        organization_id: 2,
        status: 'pending',
        detail: null,
        provisioned_at: null,
        available_providers: [],
      },
    });

    render(<ProvisioningPage />);

    expect(
      await screen.findByText('No active platform provider connections configured'),
    ).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Provision' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('enables Provision when at least one active platform provider exists', async () => {
    getProvisioningStatus.mockResolvedValue({
      data: {
        organization_id: 2,
        status: 'pending',
        detail: null,
        provisioned_at: null,
        available_providers: ['elevenlabs'],
      },
    });

    render(<ProvisioningPage />);

    const button = await screen.findByRole('button', { name: 'Provision' });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('No active platform provider connections configured')).toBeNull();
  });

  it('renders provisioned organizations with configured and available providers and syncs on click', async () => {
    clientGet.mockResolvedValue({
      data: {
        available_providers: ['dograh', 'elevenlabs'],
        organizations: [
          {
            organization_id: 1,
            provider_id: 'org_operator_1',
            created_at: '2026-11-27T13:58:00Z',
            status: 'provisioned',
            detail: 'Backfilled: organization predates provisioning',
            provisioned_at: null,
            is_backfilled: true,
            configured_providers: [
              { uuid: 'conn-1', name: 'Dograh', provider: 'dograh', is_active: true },
            ],
            available_providers: ['dograh', 'elevenlabs'],
          },
          {
            organization_id: 2,
            provider_id: 'org_client_2',
            created_at: '2026-12-01T10:00:00Z',
            status: 'provisioned',
            detail: 'Providers: dograh (Dograh)',
            provisioned_at: '2026-12-12T10:00:00Z',
            is_backfilled: false,
            configured_providers: [
              { uuid: 'conn-2', name: 'Dograh', provider: 'dograh', is_active: true },
            ],
            available_providers: ['dograh', 'elevenlabs'],
          },
        ],
      },
      error: null,
    });
    provisionOrg.mockResolvedValue({
      data: {
        organization_id: 2,
        status: 'provisioned',
      },
    });

    render(<ProvisioningPage />);

    expect(await screen.findByText('Provisioned organizations')).toBeTruthy();
    expect(screen.getByText('Operator workspace')).toBeTruthy();
    expect(screen.getAllByText('Dograh (dograh)').length).toBe(2);
    expect(screen.getByText('Available to provision:')).toBeTruthy();

    const syncButtons = screen.getAllByRole('button', { name: 'Sync providers' });
    expect(syncButtons).toHaveLength(1);
    fireEvent.click(syncButtons[0]);

    await waitFor(() => expect(provisionOrg).toHaveBeenCalledOnce());
    expect(provisionOrg.mock.calls[0][0]).toEqual({
      path: { organization_id: 2 },
      body: { organization_id: 2, force: true },
    });
  });
});
