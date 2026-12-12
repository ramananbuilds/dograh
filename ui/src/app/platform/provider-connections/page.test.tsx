// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const listConnections = vi.fn();
const createConnection = vi.fn();
const updateConnection = vi.fn();
const deleteConnection = vi.fn();
const clientGet = vi.fn();
const clientPut = vi.fn();
const clientDelete = vi.fn();
const refreshAppConfig = vi.fn();

vi.mock('@/client/sdk.gen', () => ({
  listProviderConnectionsApiV1PlatformProviderConnectionsGet: (...a: unknown[]) =>
    listConnections(...a),
  createProviderConnectionApiV1PlatformProviderConnectionsPost: (...a: unknown[]) =>
    createConnection(...a),
  updateProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidPatch: (
    ...a: unknown[]
  ) => updateConnection(...a),
  deleteProviderConnectionApiV1PlatformProviderConnectionsConnectionUuidDelete: (
    ...a: unknown[]
  ) => deleteConnection(...a),
}));

vi.mock('@/client/client.gen', () => ({
  client: {
    get: (...a: unknown[]) => clientGet(...a),
    put: (...a: unknown[]) => clientPut(...a),
    delete: (...a: unknown[]) => clientDelete(...a),
  },
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: '1' }, loading: false }),
}));

vi.mock('@/context/AppConfigContext', () => ({
  useAppConfig: () => ({ refresh: refreshAppConfig }),
}));

import PlatformProviderConnectionsPage from '@/app/platform/provider-connections/page';

beforeEach(() => {
  vi.clearAllMocks();
  listConnections.mockResolvedValue({ data: [] });
  clientGet.mockResolvedValue({
    data: {
      effective_source: 'mps',
      is_active: false,
      base_url: '',
      model: '',
      has_api_key: false,
      updated_at: null,
    },
  });
  refreshAppConfig.mockResolvedValue(undefined);
});

describe('PlatformProviderConnectionsPage Agent Builder LLM config', () => {
  it('saves custom Agent Builder URL, model, and API key and refreshes app config', async () => {
    clientPut.mockResolvedValue({
      data: {
        effective_source: 'database',
        is_active: true,
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-4.1',
        has_api_key: true,
        updated_at: '2026-12-12T11:00:00Z',
      },
    });

    render(<PlatformProviderConnectionsPage />);
    expect(await screen.findByText('Dograh MPS (Default)')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'https://api.openai.com/v1' },
    });
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'gpt-4.1' },
    });
    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'sk-live-builder' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save builder config' }));

    await waitFor(() => expect(clientPut).toHaveBeenCalledOnce());
    expect(clientPut.mock.calls[0][0]).toEqual({
      url: '/api/v1/platform/builder-config',
      body: {
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-4.1',
        api_key: 'sk-live-builder',
        clear_api_key: false,
        is_active: true,
      },
    });
    expect(await screen.findByText('Custom endpoint (Platform UI)')).toBeTruthy();
    expect(refreshAppConfig).toHaveBeenCalledOnce();
  });

  it('omits api_key on update when leaving password field blank and resets on Reset click', async () => {
    clientGet.mockResolvedValue({
      data: {
        effective_source: 'database',
        is_active: true,
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-4.1',
        has_api_key: true,
        updated_at: '2026-12-12T11:00:00Z',
      },
    });
    clientPut.mockResolvedValue({
      data: {
        effective_source: 'database',
        is_active: true,
        base_url: 'http://localhost:11434/v1',
        model: 'qwen2.5-coder:32b',
        has_api_key: true,
        updated_at: '2026-12-12T11:05:00Z',
      },
    });
    clientDelete.mockResolvedValue({ data: null });

    render(<PlatformProviderConnectionsPage />);
    expect(await screen.findByText('Custom endpoint (Platform UI)')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'http://localhost:11434/v1' },
    });
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'qwen2.5-coder:32b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save builder config' }));

    await waitFor(() => expect(clientPut).toHaveBeenCalledOnce());
    expect(clientPut.mock.calls[0][0].body).not.toHaveProperty('api_key');

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(clientDelete).toHaveBeenCalledOnce());
    expect(clientDelete.mock.calls[0][0]).toEqual({
      url: '/api/v1/platform/builder-config',
    });
  });
});
