import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { getServerBackendUrl } from '@/lib/apiClient';
import { OSS_TOKEN_COOKIE, OSS_USER_COOKIE } from '@/lib/auth/cookies';

// Paths that don't require authentication in OSS mode.
// `/embed` serves the public website widget (e.g. /embed/dograh-widget.js),
// which must be fetchable without a session cookie so third-party sites can
// embed it — otherwise the middleware 307-redirects the asset to /auth/login.
const PUBLIC_PATHS = ['/auth/login', '/auth/signup', '/embed', '/get-service-key', '/connect'];

// Operator-only surfaces. A member or viewer reaching one of these is
// redirected rather than shown a 403 shell: they should never see the page
// exist. The API enforces the same rule with a 403
// (api.services.auth.depends.require_org_admin), so this is defence in depth
// and a better experience, not the boundary itself.
const ADMIN_ROUTE_PREFIXES = [
  // The operator shell. Without these a client who types the URL gets the full
  // admin UI — Providers, Models, Telephony — because the page itself renders
  // for any authenticated user. The client portal has its own equivalents under
  // /client, so nothing legitimate is lost by redirecting.
  '/workflow',
  '/overview',
  '/reports',
  '/campaigns',
  '/files',
  '/usage',
  '/billing',
  '/automation',
  '/provider-connections',
  '/model-configurations',
  '/telephony-configurations',
  '/credentials',
  '/api-keys',
  '/settings',
  // Operator infrastructure a client has no use for and must not see
  // (CLIENT-PORTAL-GAP-ANALYSIS.md §4, §5). Recordings carry the TTS cache tab;
  // tools can embed credentials; the cache is a platform concern. A client's
  // own recordings are reached through their agent, not through here.
  '/recordings',
  '/tools',
  '/tts-cache',
];

const ADMIN_ROLES = ['owner', 'admin'];

// Superuser / platform-support surfaces. Kept separate from org-admin routes so
// an organization's `owner` or `admin` cannot open `/superadmin`, while a
// platform `superadmin` whose org membership happens to be `member` is not
// locked out (SEC-2).
const SUPERADMIN_ROUTE_PREFIXES = ['/superadmin'];

// Platform-staff-only surfaces (RBAC-1). These are not organization-scoped:
// they configure the platform itself, so the organization role is the wrong
// question. A client user — who is `owner` of their own organization — must not
// reach them, and the only cookie signal that separates the two is
// `staff_role`, written by the backend at login alongside `role`.
//
// The API enforces the same rule with a 403
// (api.services.auth.depends.require_platform_admin); this is the redirect that
// stops a client from ever seeing the page exist.
const STAFF_ROUTE_PREFIXES = ['/platform'];

// Where a non-admin is sent. Matches getRedirectUrl's client-side split so the
// two agree on where a non-operator belongs.
const NON_ADMIN_REDIRECT = '/client/dashboard';

function nonStaffRedirect(role: string | null): string {
  return isAdminRole(role) ? '/workflow' : NON_ADMIN_REDIRECT;
}

let cachedAuthProvider: string | null = null;

async function fetchAuthProvider(): Promise<string> {
  if (cachedAuthProvider) {
    return cachedAuthProvider;
  }

  try {
    const backendUrl = getServerBackendUrl();
    const res = await fetch(`${backendUrl}/api/v1/health`);
    if (res.ok) {
      const data = await res.json();
      // Only cache a DEFINITIVE answer from the backend. Never cache a failure:
      // this is a module-scoped cache with no TTL, so a single early request
      // during container startup (before the api service is reachable) would
      // otherwise poison it to 'local' for the life of the worker — redirecting
      // every Stack user to the local /auth/login form even though the backend
      // reports `stack`.
      cachedAuthProvider = (data.auth_provider as string) || 'local';
      return cachedAuthProvider;
    }
  } catch {
    // Backend not reachable — fall through without caching so we retry next request.
  }

  // Provider unknown (backend unreachable). Return a non-'local' sentinel so the
  // middleware does NOT guard/redirect: assuming 'local' here would bounce Stack
  // users to /auth/login. Deliberately not cached — the next request retries.
  return 'unknown';
}

export async function middleware(request: NextRequest) {
  const authProvider = await fetchAuthProvider();

  // Only handle OSS mode
  if (authProvider !== 'local') {
    return NextResponse.next();
  }

  const token = request.cookies.get(OSS_TOKEN_COOKIE)?.value;
  const { pathname } = request.nextUrl;

  // Allow public paths without auth. Match on a path-segment boundary (exact
  // match or a `/`-delimited subpath) rather than a bare prefix, so a public
  // entry like `/embed` exempts `/embed` and `/embed/...` but NOT sibling
  // routes such as `/embed-admin` — a bare startsWith would let those bypass
  // authentication.
  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.next();
  }

  // If no token, redirect to login
  if (!token) {
    const loginUrl = new URL('/auth/login', request.url);
    return NextResponse.redirect(loginUrl);
  }

  // Role & staff gates. The roles ride in the session cookie, written by the
  // backend at login, so this costs no backend round-trip. A cookie with no
  // role (a session predating roles, or a provider that does not supply one) is
  // left alone: the API re-checks and 403s, and bouncing those users on a
  // guess would be a self-inflicted lockout.
  const role = readRole(request);
  const staffRole = readStaffRole(request);

  // Superadmin gate: only platform `superadmin` (and `support` on
  // `/superadmin/runs`) may enter. Regular org admins/owners are redirected
  // back to `/workflow`, and clients to `/client/dashboard`.
  if (isSuperadminPath(pathname) && staffRole !== null) {
    const allowedOnRuns =
      (pathname === '/superadmin/runs' || pathname.startsWith('/superadmin/runs/')) &&
      staffRole === 'support';
    if (staffRole !== 'superadmin' && !allowedOnRuns) {
      return NextResponse.redirect(new URL(nonStaffRedirect(role), request.url));
    }
  }

  // Operator-shell gate: platform superadmins always pass (matching the
  // backend's `is_superuser` bypass in `require_org_role`, SEC-2).
  if (
    isAdminPath(pathname) &&
    staffRole !== 'superadmin' &&
    role !== null &&
    !isAdminRole(role)
  ) {
    return NextResponse.redirect(new URL(NON_ADMIN_REDIRECT, request.url));
  }

  // Staff gate. A known non-staff user is redirected; an *unknown* staff role
  // (a session cookie written before the staff axis existed) is left alone for
  // the same reason the role gate fails open — the API re-checks and 403s.
  if (isStaffPath(pathname) && staffRole === '') {
    return NextResponse.redirect(new URL(nonStaffRedirect(role), request.url));
  }

  return NextResponse.next();
}

function isAdminPath(pathname: string): boolean {
  // Segment-boundary match, not startsWith: `/settings` is admin-only but
  // `/settings-foo` is not, and a bare prefix would swallow it.
  return ADMIN_ROUTE_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

function isAdminRole(role: string | null): boolean {
  return role !== null && ADMIN_ROLES.includes(role);
}

function isSuperadminPath(pathname: string): boolean {
  return SUPERADMIN_ROUTE_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

function isStaffPath(pathname: string): boolean {
  // Segment-boundary match, not startsWith: `/platform` is staff-only but
  // `/platform-foo` is not.
  return STAFF_ROUTE_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

/**
 * The `staff_role` from the session cookie.
 *
 * `null` means the cookie carries no such field (a session that predates the
 * staff axis, or a provider that does not supply one) — the caller must not
 * read that as "not staff". `''` is the explicit "known not to be staff".
 */
function readStaffRole(request: NextRequest): string | null | undefined {
  const raw = request.cookies.get(OSS_USER_COOKIE)?.value;
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'staff_role' in parsed) {
      const staffRole = (parsed as { staff_role?: unknown }).staff_role;
      return typeof staffRole === 'string' ? staffRole : '';
    }
  } catch {
    // A corrupt user cookie is not a reason to 500 the request; the token check
    // above already passed, so treat it as "unknown".
  }

  return null;
}

function readRole(request: NextRequest): string | null {
  const raw = request.cookies.get(OSS_USER_COOKIE)?.value;
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'role' in parsed) {
      const role = (parsed as { role?: unknown }).role;
      return typeof role === 'string' ? role : null;
    }
  } catch {
    // A corrupt user cookie is not a reason to 500 the request; the token check
    // above already passed, so treat it as "role unknown".
  }

  return null;
}

// Configure which routes the middleware runs on
export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - api routes
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public static assets (anything with a file extension, e.g. /dograh-logo.png)
     */
    '/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf)).*)',
  ],
};
