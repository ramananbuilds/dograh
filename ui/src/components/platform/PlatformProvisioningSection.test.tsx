// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const staffState = vi.hoisted(() => ({
  staffRole: 'superadmin' as string | null,
}));

const listPlatformConnections = vi.fn();
const updatePlatformConnection = vi.fn();
const deletePlatformConnection = vi.fn();
const clientPost = vi.fn();

vi.mock('@/lib/auth/staff', () => ({
  useStaffRole: () => ({ staffRole: staffState.staffRole, loading: false }),
}));

vi.mock('@/components/model-connections/useModelConnections', () => ({
  useModelConnections: () => ({
    catalog: {
      services: {
        tts: { elevenlabs: { title: 'ElevenLabs' } },
      },
    },
    connections: [
      {
        uuid: 'org-conn-1',
        name: 'Primary ElevenLabs',
        provider: 'elevenlabs',
        is_active: true,
        configured_credentials: ['api_key'],
        connection_settings: {},
        revision: 1,
      },
    ],
    loading: false,
    error: null,
    reload: vi.fn(),
  }),
}));

vi.mock('@/client/sdk.gen', () => ({
  listProviderConnectionsApiV1PlatformProviderConnectionsGet: (...a: unknown[]) =>
    listPlatformConnections(...a),
  updateProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidPatch: (
    ...a: unknown[]
  ) => updatePlatformConnection(...a),
  deleteProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidDelete: (
    ...a: unknown[]
  ) => deletePlatformConnection(...a),
}));

vi.mock('@/client/client.gen', () => ({
  client: {
    post: (...a: unknown[]) => clientPost(...a),
  },
}));

import { PlatformProvisioningSection } from '@/components/platform/PlatformProvisioningSection';

beforeEach(() => {
  vi.clearAllMocks();
  staffState.staffRole = 'superadmin';
  listPlatformConnections.mockResolvedValue({ data: [] });
});

describe('PlatformProvisioningSection', () => {
  it('hides client provisioning controls for non-superadmin users', () => {
    staffState.staffRole = null;
    const { container } = render(<PlatformProvisioningSection />);
    expect(container.firstChild).toBeNull();
    expect(listPlatformConnections).not.toHaveBeenCalled();
  });

  it('promotes a workspace provider connection into platform provisioning', async () => {
    clientPost.mockResolvedValue({
      data: {
        uuid: 'plat-conn-1',
        name: 'Primary ElevenLabs',
        provider: 'elevenlabs',
        is_active: true,
        revision: 1,
        configured_credentials: ['api_key'],
        connection_settings: {},
      },
    });
    listPlatformConnections
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({
        data: [
          {
            uuid: 'plat-conn-1',
            name: 'Primary ElevenLabs',
            provider: 'elevenlabs',
            is_active: true,
            revision: 1,
            configured_credentials: ['api_key'],
            connection_settings: {},
          },
        ],
      });

    render(<PlatformProvisioningSection />);
    expect(await screen.findByText('Workspace only')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Enable for clients' }));

    await waitFor(() => expect(clientPost).toHaveBeenCalledOnce());
    expect(clientPost.mock.calls[0][0]).toEqual({
      url: '/api/v1/platform/provider-connections/from-org/org-conn-1',
    });
    expect(await screen.findByText('Enabled for clients')).toBeTruthy();
  });
});
