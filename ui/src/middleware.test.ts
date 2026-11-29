// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OSS_TOKEN_COOKIE, OSS_USER_COOKIE } from '@/lib/auth/cookies';

import { middleware } from './middleware';

// The middleware probes the backend for the auth provider before doing
// anything else. Every test runs in OSS (local) mode.
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ auth_provider: 'local' }),
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function makeRequest(pathname: string, user?: Record<string, unknown>) {
  const request = new NextRequest(`https://app.example.com${pathname}`);
  request.cookies.set(OSS_TOKEN_COOKIE, 'token-1');
  if (user) {
    request.cookies.set(OSS_USER_COOKIE, JSON.stringify(user));
  }
  return request;
}

const ADMIN_PATHS = [
  '/workflow',
  '/overview',
  '/reports',
  '/campaigns',
  '/files',
  '/provider-connections',
  '/model-configurations',
  '/telephony-configurations',
  '/credentials',
  '/api-keys',
  '/settings',
  '/superadmin',
  // Phase 7 redaction: operator infrastructure a client must not reach.
  '/recordings',
  '/tools',
  '/tts-cache',
];

describe('middleware role gate', () => {
  it.each(ADMIN_PATHS)('redirects a member away from %s', async (path) => {
    const response = await middleware(
      makeRequest(path, { id: '1', role: 'member' }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/client/dashboard',
    );
  });

  it.each(ADMIN_PATHS)('redirects a viewer away from %s', async (path) => {
    const response = await middleware(
      makeRequest(path, { id: '1', role: 'viewer' }),
    );

    expect(response.status).toBe(307);
  });

  it.each(['owner', 'admin'])('lets an %s through to /settings', async (role) => {
    const response = await middleware(
      makeRequest('/settings', { id: '1', role }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
  });

  it('redirects a member from a nested admin path', async () => {
    const response = await middleware(
      makeRequest('/settings/telemetry', { id: '1', role: 'member' }),
    );

    expect(response.status).toBe(307);
  });

  it('does not gate a sibling route that merely shares a prefix', async () => {
    // Segment-boundary matching: /settings-foo is not /settings.
    const response = await middleware(
      makeRequest('/settings-foo', { id: '1', role: 'member' }),
    );

    expect(response.status).toBe(200);
  });

  it('leaves a session with no role alone', async () => {
    // A cookie written before roles existed must not lock its owner out; the
    // API re-checks and 403s.
    const response = await middleware(makeRequest('/settings', { id: '1' }));

    expect(response.status).toBe(200);
  });

  it('leaves a corrupt user cookie alone', async () => {
    const request = new NextRequest('https://app.example.com/settings');
    request.cookies.set(OSS_TOKEN_COOKIE, 'token-1');
    request.cookies.set(OSS_USER_COOKIE, '{not json');

    const response = await middleware(request);

    expect(response.status).toBe(200);
  });

  it('does not gate non-admin paths for a member', async () => {
    const response = await middleware(
      makeRequest('/client/dashboard', { id: '1', role: 'member' }),
    );

    expect(response.status).toBe(200);
  });

  it('still redirects an unauthenticated request to login', async () => {
    const request = new NextRequest('https://app.example.com/settings');

    const response = await middleware(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/auth/login',
    );
  });

  it('does not apply the role gate when the provider is not local', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ auth_provider: 'stack' }),
      })),
    );
    // The auth provider is cached module-wide, so re-import for a clean cache.
    vi.resetModules();
    const { middleware: freshMiddleware } = await import('./middleware');

    const response = await freshMiddleware(
      makeRequest('/settings', { id: '1', role: 'member' }),
    );

    expect(response.status).toBe(200);
  });
});

const STAFF_PATHS = ['/platform', '/platform/provisioning'];

describe('middleware staff gate', () => {
  it.each(STAFF_PATHS)('redirects a client user away from %s', async (path) => {
    // A client is `owner` of their own organization, so the org-role gate lets
    // them through — the staff gate is what stops them.
    const response = await middleware(
      makeRequest(path, { id: '1', role: 'owner', staff_role: null }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/usage',
    );
  });

  it.each(STAFF_PATHS)('lets a superadmin through to %s', async (path) => {
    const response = await middleware(
      makeRequest(path, { id: '1', role: 'owner', staff_role: 'superadmin' }),
    );

    expect(response.status).toBe(200);
  });

  it.each(['support', 'billing', 'analyst'])(
    'lets a %s through to /platform (the API decides what they can do)',
    async (staffRole) => {
      const response = await middleware(
        makeRequest('/platform/provisioning', {
          id: '1',
          role: 'owner',
          staff_role: staffRole,
        }),
      );

      expect(response.status).toBe(200);
    },
  );

  it('leaves a session with no staff_role field alone', async () => {
    // A cookie written before the staff axis existed must not lock an operator
    // out; the API re-checks and 403s.
    const response = await middleware(
      makeRequest('/platform/provisioning', { id: '1', role: 'owner' }),
    );

    expect(response.status).toBe(200);
  });

  it('does not gate a sibling route that merely shares a prefix', async () => {
    const response = await middleware(
      makeRequest('/platform-foo', { id: '1', role: 'owner', staff_role: null }),
    );

    expect(response.status).toBe(200);
  });
});
