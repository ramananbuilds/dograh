'use client';

/**
 * Client-side role helpers for the client portal.
 *
 * Two layers, and this is the weaker one:
 *
 * - `middleware.ts` redirects non-admins away from admin URLs before render.
 * - the API re-checks the role on every request and returns 403.
 *
 * What lives here is the *presentation* layer: hide controls a user cannot use,
 * and turn a 403 into a redirect instead of an empty screen. Nothing here is an
 * authorization boundary — a stale session cookie can make this disagree with
 * the API, and the API wins.
 */

import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { useEffect } from 'react';

import { useAuth } from '@/lib/auth';

import { isOrgRole, type OrgRole } from './roleValues';
import type { AuthUser } from './types';

// The values live in `roleValues.ts` (no React, no `'use client'`) so that
// server components — `lib/utils.ts` and the redirect pages — can share them.
// Re-exported here so existing imports keep working.
export type { OrgRole } from './roleValues';
export {
  ADMIN_ROLES,
  isAdminRole,
  isOrgRole,
  roleAtLeast,
} from './roleValues';

/**
 * The role of the current user in their selected organization.
 *
 * `null` means "not known" — still loading, a provider that does not carry a
 * role (Stack), or a session cookie written before roles existed. Callers must
 * decide what that means; `RequireRole` treats it as "cannot tell, allow, let
 * the API decide".
 */
export function useRole(): { role: OrgRole | null; loading: boolean } {
  const { user, loading } = useAuth();

  return { role: roleOf(user), loading };
}

function roleOf(user: AuthUser | null): OrgRole | null {
  if (!user) return null;
  // Stack's CurrentUser has no org role; LocalUser carries the one the backend
  // put in the session cookie at login.
  const candidate = (user as { role?: unknown }).role;
  return isOrgRole(candidate) ? candidate : null;
}

interface RequireRoleProps {
  /** Roles allowed to see the children. */
  allow: readonly OrgRole[];
  children: ReactNode;
  /** Rendered instead of the children when the role is known and not allowed. */
  fallback?: ReactNode;
  /**
   * Where to send a user whose role is known and not allowed.
   * Pass `null` to hide/fallback in place without redirecting.
   */
  redirectTo?: string | null;
}

/**
 * Gate a subtree on the current user's role.
 *
 * While auth is still loading the `fallback` renders (by default nothing):
 * flashing operator controls for a frame is worse than a blank one, and the
 * server-rendered page is behind the middleware gate anyway.
 *
 * Once loaded, an *unknown* role (a provider that carries none, or a session
 * cookie written before roles existed) renders the children — this is a
 * presentation layer, the API re-checks every request and 403s, and hiding the
 * whole app on a guess would be a self-inflicted lockout.
 */
export function RequireRole({
  allow,
  children,
  fallback = null,
  redirectTo = '/client/dashboard',
}: RequireRoleProps) {
  const { role, loading } = useRole();
  const router = useRouter();

  // Keyed on the joined roles rather than the array identity: callers
  // typically write `allow={['owner', 'admin']}` inline, which is a new array
  // every render and would re-run the redirect on each one.
  const allowKey = allow.join(',');

  useEffect(() => {
    if (
      redirectTo &&
      !loading &&
      role &&
      !allowKey.split(',').includes(role)
    ) {
      router.replace(redirectTo);
    }
  }, [loading, role, allowKey, redirectTo, router]);

  if (loading) return fallback;
  if (role && !allow.includes(role)) return fallback;

  return children;
}

/**
 * Presentation-only role wrapper for buttons and sections on shared pages:
 * hides children (or renders `fallback`) without redirecting the user away.
 */
export function ShowForRole({
  allow,
  children,
  fallback = null,
}: Omit<RequireRoleProps, 'redirectTo'>) {
  return (
    <RequireRole allow={allow} fallback={fallback} redirectTo={null}>
      {children}
    </RequireRole>
  );
}
