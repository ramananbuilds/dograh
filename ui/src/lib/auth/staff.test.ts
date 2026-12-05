// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  BILLING_ROLES,
  IMPERSONATION_ROLES,
  isPlatformAdmin,
  isStaffRole,
  mayImpersonate,
  mayManageBilling,
  mayReadReporting,
  PLATFORM_ADMIN_ROLES,
  REPORTING_ROLES,
  staffLandingUrl,
  type StaffRole,
  staffRoleAtLeast,
} from '@/lib/auth/roleValues';
import { staffRoleOf } from '@/lib/auth/staff';

describe('isStaffRole', () => {
  it.each(['superadmin', 'support', 'billing', 'analyst'])('accepts %s', (role) => {
    expect(isStaffRole(role)).toBe(true);
  });

  it.each(['owner', 'admin', 'member', 'viewer', '', 'root', undefined, null, 3])(
    'rejects %s',
    (value) => {
      expect(isStaffRole(value)).toBe(false);
    },
  );
});

describe('staffRoleAtLeast', () => {
  it('orders analyst < billing < support < superadmin', () => {
    expect(staffRoleAtLeast('superadmin', 'support')).toBe(true);
    expect(staffRoleAtLeast('support', 'billing')).toBe(true);
    expect(staffRoleAtLeast('billing', 'analyst')).toBe(true);

    expect(staffRoleAtLeast('analyst', 'billing')).toBe(false);
    expect(staffRoleAtLeast('billing', 'support')).toBe(false);
  });

  it('is inclusive', () => {
    expect(staffRoleAtLeast('billing', 'billing')).toBe(true);
  });

  it('ranks an unknown role below everything', () => {
    expect(staffRoleAtLeast(null, 'analyst')).toBe(false);
    expect(staffRoleAtLeast(undefined, 'analyst')).toBe(false);
  });
});

describe('capability sets', () => {
  it('restricts platform config to superadmin', () => {
    expect(PLATFORM_ADMIN_ROLES).toEqual(['superadmin']);
    expect(isPlatformAdmin('superadmin')).toBe(true);
    expect(isPlatformAdmin('support')).toBe(false);
    expect(isPlatformAdmin('billing')).toBe(false);
    expect(isPlatformAdmin('analyst')).toBe(false);
    expect(isPlatformAdmin(null)).toBe(false);
  });

  it('lets support impersonate but not bill', () => {
    expect(IMPERSONATION_ROLES).toContain('support');
    expect(mayImpersonate('support')).toBe(true);
    expect(mayImpersonate('billing')).toBe(false);
    expect(mayManageBilling('support')).toBe(false);
  });

  it('lets billing move money but not impersonate', () => {
    expect(BILLING_ROLES).toContain('billing');
    expect(mayManageBilling('billing')).toBe(true);
    expect(mayManageBilling('analyst')).toBe(false);
    expect(mayImpersonate('billing')).toBe(false);
  });

  it('lets analyst read reporting only', () => {
    expect(REPORTING_ROLES).toContain('analyst');
    expect(mayReadReporting('analyst')).toBe(true);
    expect(mayReadReporting('support')).toBe(false);
    expect(mayManageBilling('analyst')).toBe(false);
  });

  it('denies an unknown role everywhere', () => {
    for (const role of [null, undefined, 'owner' as StaffRole]) {
      expect(isPlatformAdmin(role)).toBe(false);
      expect(mayImpersonate(role)).toBe(false);
      expect(mayManageBilling(role)).toBe(false);
      expect(mayReadReporting(role)).toBe(false);
    }
  });
});

describe('staffLandingUrl', () => {
  it('sends each role to a surface it can use', () => {
    expect(staffLandingUrl('superadmin')).toBe('/superadmin');
    expect(staffLandingUrl('support')).toBe('/superadmin/runs');
    expect(staffLandingUrl('billing')).toBe('/platform/billing');
    expect(staffLandingUrl('analyst')).toBe('/reports');
  });
});

describe('staffRoleOf', () => {
  it('reads the snake_case field the backend writes into the cookie', () => {
    expect(staffRoleOf({ id: '1', staff_role: 'billing' } as never)).toBe('billing');
  });

  it('returns null for a client user with no staff_role', () => {
    expect(staffRoleOf({ id: '1', role: 'owner' } as never)).toBeNull();
  });

  it('returns null for an unrecognised value rather than guessing', () => {
    expect(staffRoleOf({ id: '1', staff_role: 'root' } as never)).toBeNull();
  });

  it('returns null when there is no user', () => {
    expect(staffRoleOf(null)).toBeNull();
  });
});
