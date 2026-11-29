/**
 * Platform staff role hooks (RBAC-1).
 *
 * The second axis, alongside `OrgRole`. `role` answers "what may this person do
 * inside one organization"; `staff_role` answers "which parts of the platform
 * may they touch". A support agent can impersonate without being able to delete
 * a provider; a billing clerk can mark top-ups paid without seeing a client's
 * call data.
 *
 * Like `roles.tsx`, this is presentation only. `middleware.ts` gates the URLs
 * and the API re-checks every request with
 * `api.services.auth.depends.require_staff_role` — a stale cookie can make this
 * disagree with the API, and the API wins.
 *
 * The values themselves live in `roleValues.ts` so server components can use
 * them; only the hooks are here.
 */

import { useAuth } from '@/lib/auth';

import type { AuthUser } from './types';

export type { StaffRole } from './roleValues';
export {
  BILLING_ROLES,
  IMPERSONATION_ROLES,
  isPlatformAdmin,
  isStaffRole,
  mayImpersonate,
  mayManageBilling,
  mayReadReporting,
  PLATFORM_ADMIN_ROLES,
  REPORTING_ROLES,
  staffRoleAtLeast,
} from './roleValues';

import { isStaffRole, type StaffRole } from './roleValues';

/**
 * The current user's platform staff role.
 *
 * `null` means "not staff, or not known yet" — the two are deliberately the
 * same value, because a client user and a session that predates the staff table
 * must both fall through to the organization-role routing rather than being
 * sent to an admin surface they cannot use.
 */
export function useStaffRole(): { staffRole: StaffRole | null; loading: boolean } {
  const { user, loading } = useAuth();

  return { staffRole: staffRoleOf(user), loading };
}

export function staffRoleOf(user: AuthUser | null): StaffRole | null {
  if (!user) return null;
  // The backend writes the whole UserResponse into the session cookie, so the
  // snake_case `staff_role` is what is actually there.
  const candidate = (user as { staff_role?: unknown }).staff_role;
  return isStaffRole(candidate) ? candidate : null;
}
