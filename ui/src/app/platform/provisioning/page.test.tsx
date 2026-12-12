// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pendingProvisioning = vi.fn();
const getProvisioningStatus = vi.fn();
const provisionOrg = vi.fn();

vi.mock('@/client/sdk.gen', () => ({
  pendingProvisioningApiV1PlatformProvisioningPendingGet: (...a: unknown[]) =>
    pendingProvisioning(...a),
  getProvisioningStatusApiV1PlatformProvisioningOrganizationIdGet: (
    ...a: unknown[]
  ) => getProvisioningStatus(...a),
  provisionApiV1PlatformProvisioningOrganizationIdPost: (...a: unknown[]) =>
    provisionOrg(...a),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: '1' }, loading: false }),
}));

import ProvisioningPage from '@/app/platform/provisioning/page';

beforeEach(() => {
  vi.clearAllMocks();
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
});
