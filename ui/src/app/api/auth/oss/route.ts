/*
  Provides authentication token to LocalProviderWrapper once loaded
  in the browser.
  Returns 401 if no token cookie exists (user needs to log in).
*/
import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';

import { getServerBackendUrl } from '@/lib/apiClient';
import { getAuthProvider } from '@/lib/auth/config';
import { OSS_TOKEN_COOKIE, OSS_USER_COOKIE, sessionCookieOptions } from '@/lib/auth/cookies';

const SESSION_MAX_AGE = 60 * 60 * 24 * 30;

export async function GET(request: NextRequest) {
  const authProvider = await getAuthProvider();

  // Only handle OSS mode
  if (authProvider !== 'local') {
    return NextResponse.json({ error: 'Not in OSS mode' }, { status: 400 });
  }

  const cookieStore = await cookies();
  const token = cookieStore.get(OSS_TOKEN_COOKIE)?.value;
  const rawUser = cookieStore.get(OSS_USER_COOKIE)?.value;

  // If no token exists, return 401 (user needs to sign up or log in)
  if (!token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  let cachedUser: Record<string, unknown> = {
    id: token,
    name: 'Local User',
    provider: 'local',
  };
  if (rawUser) {
    try {
      cachedUser = JSON.parse(rawUser) as Record<string, unknown>;
    } catch {
      // Ignore corrupt cookie JSON; refresh below will overwrite it.
    }
  }

  // Re-sync live role, staff_role, and is_client_org from the backend so
  // role changes/revocations take effect without waiting for cookie expiry.
  try {
    const backendUrl = getServerBackendUrl();
    const res = await fetch(`${backendUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (res.status === 401) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    if (res.ok) {
      const fresh = (await res.json()) as Record<string, unknown>;
      const mergedUser = { ...cachedUser, ...fresh, provider: 'local' };
      const response = NextResponse.json({ token, user: mergedUser });
      const serialized = JSON.stringify(mergedUser);
      if (serialized !== rawUser) {
        response.cookies.set(
          OSS_USER_COOKIE,
          serialized,
          sessionCookieOptions(request, SESSION_MAX_AGE),
        );
      }
      return response;
    }
  } catch {
    // Backend temporarily unreachable — fall back to cached cookie.
  }

  return NextResponse.json({
    token,
    user: cachedUser,
  });
}
