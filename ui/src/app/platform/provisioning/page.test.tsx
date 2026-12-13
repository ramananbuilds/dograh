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

  it('renders provisioned organizations with owner email, pre-checked providers, and syncs on click', async () => {
    clientGet.mockResolvedValue({
      data: {
        available_providers: ['dograh', 'elevenlabs'],
        available_connections: [
          {
            uuid: 'plat-dograh',
            name: 'Dograh',
            provider: 'dograh',
            is_active: true,
            configured_credentials: ['api_key'],
          },
          {
            uuid: 'plat-el',
            name: 'ElevenLabs',
            provider: 'elevenlabs',
            is_active: true,
            configured_credentials: ['api_key'],
          },
        ],
        organizations: [
          {
            organization_id: 1,
            provider_id: 'org_operator_1',
            owner_email: 'super@example.com',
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
            owner_email: 'client@example.com',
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
    expect(screen.getByText('Organization 2 (client@example.com)')).toBeTruthy();

    // Provisioned org 2 already has Dograh pre-selected (1).
    fireEvent.click(screen.getByRole('button', { name: 'Save (1)' }));

    await waitFor(() => expect(provisionOrg).toHaveBeenCalledOnce());
    expect(provisionOrg.mock.calls[0][0]).toEqual({
      path: { organization_id: 2 },
      body: {
        organization_id: 2,
        connection_uuids: ['plat-dograh'],
        sync_exact: true,
        force: true,
      },
    });
  });

  it('opens the multi-select provider dropdown on the org row and provisions selected providers', async () => {
    clientGet.mockImplementation(async ({ url }: { url: string }) => {
      if (url === '/api/v1/platform/provisioning/organizations') {
        return {
          data: {
            available_providers: ['dograh', 'elevenlabs'],
            available_connections: [
              {
                uuid: 'plat-dograh',
                name: 'Dograh Pool',
                provider: 'dograh',
                is_active: true,
                configured_credentials: ['api_key'],
              },
              {
                uuid: 'plat-el',
                name: 'ElevenLabs Enterprise',
                provider: 'elevenlabs',
                is_active: true,
                configured_credentials: ['api_key'],
              },
            ],
            organizations: [
              {
                organization_id: 4,
                provider_id: 'org_client_4',
                owner_email: 'acme@example.com',
                created_at: '2026-12-01T10:00:00Z',
                status: 'pending',
                detail: null,
                provisioned_at: null,
                is_backfilled: false,
                configured_providers: [],
                available_providers: ['dograh', 'elevenlabs'],
              },
            ],
          },
          error: null,
        };
      }
      if (url === '/api/v1/platform/provider-catalog') {
        return {
          data: {
            services: {
              tts: {
                elevenlabs: {
                  title: 'ElevenLabs',
                  credential_fields: { api_key: { title: 'API key', type: 'string' } },
                  credential_required: ['api_key'],
                  connection_fields: {},
                  settings_schema: { properties: {} },
                },
              },
            },
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });
    provisionOrg.mockResolvedValue({
      data: { organization_id: 4, status: 'provisioned' },
    });

    render(<ProvisioningPage />);

    const trigger = await screen.findByRole('combobox', {
      name: 'Select providers for Organization 4',
    });
    fireEvent.click(trigger);

    const checkbox = await screen.findByRole('checkbox', {
      name: /ElevenLabs Enterprise/i,
    });
    fireEvent.click(checkbox);

    fireEvent.click(
      screen.getByRole('button', { name: 'Provision (1)' }),
    );
    await waitFor(() => expect(provisionOrg).toHaveBeenCalledOnce());
    expect(provisionOrg.mock.calls[0][0]).toEqual({
      path: { organization_id: 4 },
      body: { organization_id: 4, connection_uuids: ['plat-el'] },
    });

    // Reopen dropdown and launch custom provider dialog from inside it.
    fireEvent.click(trigger);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Configure custom provider' }),
    );
    expect(
      await screen.findByText('Configure provider for Organization 4'),
    ).toBeTruthy();
  });
});
