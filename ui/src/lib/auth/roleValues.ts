/**
 * Pure role values and predicates, shared by server and client code.
 *
 * Deliberately free of React and of any `'use client'` module. `lib/utils.ts`
 * is imported by server components, and a server component that imports a
 * function from a `'use client'` file gets a client-reference proxy it cannot
 * call — so the values live here and the hooks live in `roles.tsx` /
 * `staff.ts`.
 *
 * Two axes:
 *
 * - `OrgRole` — what a user may do inside **one organization**.
 * - `StaffRole` — which parts of **the platform** a staff member may touch
 *   (RBAC-1). Orthogonal to both `OrgRole` and `is_superuser`.
 */

export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer';

/** Roles allowed to configure the platform (providers, models, telephony, keys). */
export const ADMIN_ROLES: readonly OrgRole[] = ['owner', 'admin'];

const ROLE_RANK: Record<OrgRole, number> = {
  viewer: 0,
  member: 1,
  admin: 2,
  owner: 3,
};

export function isOrgRole(value: unknown): value is OrgRole {
  return typeof value === 'string' && value in ROLE_RANK;
}

/** Whether `role` is `minimum` or more privileged. Unknown roles rank below everything. */
export function roleAtLeast(role: OrgRole | null | undefined, minimum: OrgRole): boolean {
  if (!role) return false;
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export function isAdminRole(role: OrgRole | null | undefined): boolean {
  return !!role && ADMIN_ROLES.includes(role);
}

// ---------------------------------------------------------------------------
// Staff axis
// ---------------------------------------------------------------------------

export type StaffRole = 'superadmin' | 'support' | 'billing' | 'analyst';

/** Roles allowed to configure platform-owned resources. */
export const PLATFORM_ADMIN_ROLES: readonly StaffRole[] = ['superadmin'];

/** Roles allowed to act inside a client organization (impersonation). */
export const IMPERSONATION_ROLES: readonly StaffRole[] = ['superadmin', 'support'];

/** Roles allowed to move money: top-ups, wallets, invoices, ERPNext sync. */
export const BILLING_ROLES: readonly StaffRole[] = ['superadmin', 'billing'];

/** Roles allowed to read cross-organization reporting. */
export const REPORTING_ROLES: readonly StaffRole[] = ['superadmin', 'analyst'];

const STAFF_ROLE_RANK: Record<StaffRole, number> = {
  analyst: 0,
  billing: 1,
  support: 2,
  superadmin: 3,
};

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === 'string' && value in STAFF_ROLE_RANK;
}

/** Whether `role` is `minimum` or more privileged. Unknown roles rank below everything. */
export function staffRoleAtLeast(
  role: StaffRole | null | undefined,
  minimum: StaffRole,
): boolean {
  if (!role) return false;
  return STAFF_ROLE_RANK[role] >= STAFF_ROLE_RANK[minimum];
}

export function isPlatformAdmin(role: StaffRole | null | undefined): boolean {
  return !!role && PLATFORM_ADMIN_ROLES.includes(role);
}

export function mayImpersonate(role: StaffRole | null | undefined): boolean {
  return !!role && IMPERSONATION_ROLES.includes(role);
}

export function mayManageBilling(role: StaffRole | null | undefined): boolean {
  return !!role && BILLING_ROLES.includes(role);
}

export function mayReadReporting(role: StaffRole | null | undefined): boolean {
  return !!role && REPORTING_ROLES.includes(role);
}

/** Where a platform staff member lands, by role. */
export function staffLandingUrl(role: StaffRole): string {
  switch (role) {
    case 'superadmin':
      return '/superadmin';
    case 'support':
      return '/superadmin/runs';
    case 'billing':
      return '/platform/billing';
    case 'analyst':
      return '/reports';
    default:
      return '/usage';
  }
}
