// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OperatorAdminLinks } from '@/components/platform/OperatorAdminLinks';
import { SidebarProvider } from '@/components/ui/sidebar';
import type { StaffRole } from '@/lib/auth/staff';

const staffState = vi.hoisted(() => ({
  staffRole: null as StaffRole | null,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/workflow',
}));

vi.mock('@/lib/auth/staff', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/staff')>(
    '@/lib/auth/staff',
  );
  return {
    ...actual,
    useStaffRole: () => ({ staffRole: staffState.staffRole, loading: false }),
  };
});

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
  staffState.staffRole = null;
});

function renderLinks() {
  return render(
    <SidebarProvider>
      <OperatorAdminLinks />
    </SidebarProvider>,
  );
}

describe('OperatorAdminLinks', () => {
  it('renders nothing for non-staff operators', () => {
    renderLinks();
    expect(screen.queryByText('ADMIN')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows the ADMIN section with all platform destinations for superadmin', () => {
    staffState.staffRole = 'superadmin';
    renderLinks();

    expect(screen.getByText('ADMIN')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Superadmin' }).getAttribute('href')).toBe('/superadmin');
    expect(screen.getByRole('link', { name: 'All runs' }).getAttribute('href')).toBe('/superadmin/runs');
    expect(screen.getByRole('link', { name: 'Provisioning' }).getAttribute('href')).toBe('/platform/provisioning');
    expect(screen.getByRole('link', { name: 'Agent Builder' }).getAttribute('href')).toBe('/platform/provider-connections');
    expect(screen.getByRole('link', { name: 'Staff roles' }).getAttribute('href')).toBe('/platform/staff');
    expect(screen.getByRole('link', { name: 'Platform billing' }).getAttribute('href')).toBe('/platform/billing');
  });

  it('scopes the ADMIN section to role-permitted destinations', () => {
    staffState.staffRole = 'billing';
    renderLinks();

    expect(screen.getByText('ADMIN')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Platform billing' }).getAttribute('href')).toBe('/platform/billing');
    expect(screen.queryByRole('link', { name: 'Superadmin' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Staff roles' })).toBeNull();
  });
});
