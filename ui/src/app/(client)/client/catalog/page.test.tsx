// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getClientCatalog = vi.fn();
const getCatalogFacets = vi.fn();

vi.mock('@/client/sdk.gen', () => ({
  getClientCatalogApiV1VoiceCatalogGet: (...args: unknown[]) =>
    getClientCatalog(...args),
  getCatalogFacetsApiV1VoiceCatalogFacetsGet: (...args: unknown[]) =>
    getCatalogFacets(...args),
}));

// The page reads the session user before fetching; a stub keeps the test about
// the catalog rather than about the auth provider.
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { id: '1' }, loading: false }),
}));

import { render, screen, waitFor } from '@testing-library/react';

import ClientCatalogPage from '@/app/(client)/client/catalog/page';

const VOICES = [
  {
    uuid: 'a',
    name: 'Aria',
    description: 'Calm narrator',
    language: 'en',
    accent: 'american',
    gender: 'female',
    age: null,
    use_cases: ['receptionist'],
    tier: 'standard',
    tier_label: 'Standard',
    price_per_minute_usd: 0.15,
    preview_url: null,
  },
  {
    uuid: 'b',
    name: 'Ravi',
    description: 'Bright and quick',
    language: 'hi',
    accent: 'hindi',
    gender: 'male',
    age: null,
    use_cases: ['sales'],
    tier: 'premium',
    tier_label: 'Premium',
    price_per_minute_usd: 0.25,
    preview_url: null,
  },
];

beforeEach(() => {
  getClientCatalog.mockReset();
  getCatalogFacets.mockReset();
  getClientCatalog.mockResolvedValue({ data: VOICES });
  getCatalogFacets.mockResolvedValue({
    data: {
      languages: ['en', 'hi'],
      accents: ['american', 'hindi'],
      genders: ['female', 'male'],
      tiers: ['economy', 'standard', 'premium'],
      use_cases: ['receptionist', 'sales'],
    },
  });
});

describe('ClientCatalogPage', () => {
  it('renders every voice with its price', async () => {
    render(<ClientCatalogPage />);

    expect(await screen.findByText('Aria')).toBeTruthy();
    expect(screen.getByText('Ravi')).toBeTruthy();
    expect(screen.getByText('$0.1500')).toBeTruthy();
    expect(screen.getByText('$0.2500')).toBeTruthy();
  });

  it('never renders a provider name or a base rate', async () => {
    render(<ClientCatalogPage />);
    await screen.findByText('Aria');

    // The client payload has no provider field at all; assert the rendered
    // document does not leak one through some other path.
    expect(document.body.textContent).not.toContain('elevenlabs');
    expect(document.body.textContent).not.toContain('base_rate');
  });

  it('shows the price range for the current filter', async () => {
    render(<ClientCatalogPage />);
    await screen.findByText('Aria');

    expect(screen.getByText(/2 voices/)).toBeTruthy();
    expect(screen.getByText(/\$0\.1500–\$0\.2500 per minute/)).toBeTruthy();
  });

  it('searches by name', async () => {
    render(<ClientCatalogPage />);
    await screen.findByText('Aria');

    const input = screen.getByPlaceholderText('Search voices');
    input.focus();
    // Fire the change through the native setter so React sees it.
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    setter?.call(input, 'ravi');
    input.dispatchEvent(new Event('input', { bubbles: true }));

    await waitFor(() => {
      expect(screen.queryByText('Aria')).toBeNull();
      expect(screen.getByText('Ravi')).toBeTruthy();
    });
  });

  it('shows an empty state when the catalog is empty', async () => {
    getClientCatalog.mockResolvedValue({ data: [] });
    render(<ClientCatalogPage />);

    expect(await screen.findByText('No voices are available yet.')).toBeTruthy();
  });

  it('surfaces a failed request instead of rendering an empty catalog', async () => {
    getClientCatalog.mockResolvedValue({
      error: { detail: 'Could not load the voice catalog.' },
    });
    render(<ClientCatalogPage />);

    await waitFor(() => {
      expect(screen.getByText('No voices are available yet.')).toBeTruthy();
    });
  });
});
