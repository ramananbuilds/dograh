// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pathname = vi.fn<() => string>(() => '/client');
vi.mock('next/navigation', () => ({
  usePathname: () => pathname(),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { email: 'client@example.com' },
    logout: vi.fn(),
  }),
}));

import { render, screen, within } from '@testing-library/react';

import { ClientNav } from '@/components/client/ClientNav';

beforeEach(() => {
  pathname.mockReset();
  pathname.mockReturnValue('/client');
});

describe('ClientNav', () => {
  it('shows exactly the four client destinations', () => {
    render(<ClientNav>content</ClientNav>);

    const nav = screen.getByRole('navigation');
    expect(within(nav).getByRole('link', { name: /Dashboard/i })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: /Voice catalog/i })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: /Agents/i })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: /Templates/i })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: /Campaigns/i })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: /Usage/i })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: /Billing/i })).toBeTruthy();
    // Seven, not eight: the wordmark is outside the nav.
    expect(within(nav).getAllByRole('link')).toHaveLength(7);
  });

  it('never shows an operator destination', () => {
    render(<ClientNav>content</ClientNav>);

    // The whole point of a separate nav: a client must not be offered
    // Providers, Models, Telephony, Credentials or API keys.
    const text = document.body.textContent ?? '';
    for (const forbidden of [
      'Providers',
      'Models',
      'Telephony',
      'Credentials',
      'API keys',
      'Settings',
    ]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('marks the catalog active on the catalog route only', () => {
    pathname.mockReturnValue('/client');
    const { unmount } = render(<ClientNav>content</ClientNav>);
    expect(screen.getByRole('link', { name: /Voice catalog/i }).className).toContain(
      'bg-cta',
    );
    unmount();

    // A sub-route must not light up the catalog link.
    pathname.mockReturnValue('/client/agents');
    render(<ClientNav>content</ClientNav>);
    expect(screen.getByRole('link', { name: /Voice catalog/i }).className).not.toContain(
      'bg-cta',
    );
    expect(screen.getByRole('link', { name: /Agents/i }).className).toContain(
      'bg-cta',
    );
  });

  it('renders its children', () => {
    render(<ClientNav><p>page body</p></ClientNav>);
    expect(screen.getByText('page body')).toBeTruthy();
  });

  it('does not expose upstream Hire an Expert CTA or duplicate logo label', () => {
    render(<ClientNav>content</ClientNav>);
    expect(screen.queryByRole('button', { name: /Hire an Expert/i })).toBeNull();
    const brandLink = screen.getByRole('link', { name: 'Dograh' });
    expect(brandLink.getAttribute('href')).toBe('/client/dashboard');
  });
});
