// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const navState = vi.hoisted(() => ({ pathname: '/superadmin' }));

vi.mock('next/navigation', () => ({
  usePathname: () => navState.pathname,
}));

vi.mock('@/context/AppConfigContext', () => ({
  useAppConfig: () => ({
    config: { backendStatus: 'reachable', backendUrl: 'http://localhost:8000' },
    loading: false,
    refresh: vi.fn(),
  }),
}));

vi.mock('@/context/LeadFormsContext', () => ({
  LeadFormsProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="lead-forms">{children}</div>
  ),
}));

vi.mock('@/components/layout/AppSidebar', () => ({
  AppSidebar: () => <aside data-testid="app-sidebar">AppSidebar</aside>,
}));

import AppLayout from '@/components/layout/AppLayout';

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: false,
      media: '(max-width: 767px)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

describe('AppLayout', () => {
  it.each(['/superadmin', '/platform/provider-connections', '/workflow'])(
    'renders the unified AppSidebar on %s',
    (path) => {
      navState.pathname = path;
      render(
        <AppLayout>
          <div>Content</div>
        </AppLayout>,
      );
      expect(screen.getByTestId('app-sidebar')).toBeTruthy();
      expect(screen.getByText('Content')).toBeTruthy();
    },
  );

  it.each(['/client/dashboard', '/auth/login', '/'])(
    'hides AppSidebar on %s',
    (path) => {
      navState.pathname = path;
      render(
        <AppLayout>
          <div>Content</div>
        </AppLayout>,
      );
      expect(screen.queryByTestId('app-sidebar')).toBeNull();
      expect(screen.getByText('Content')).toBeTruthy();
    },
  );
});
