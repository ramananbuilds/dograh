// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OSS_TOKEN_COOKIE, OSS_USER_COOKIE } from '@/lib/auth/cookies';

import { config, middleware } from './middleware';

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
  '/usage',
  '/billing',
  '/automation',
  '/provider-connections',
  '/model-configurations',
  '/telephony-configurations',
  '/credentials',
  '/api-keys',
  '/settings',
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
      'https://app.example.com/workflow',
    );
  });

  it('redirects a member client user away from /platform to /client/dashboard', async () => {
    const response = await middleware(
      makeRequest('/platform/provisioning', {
        id: '1',
        role: 'member',
        staff_role: null,
      }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/client/dashboard',
    );
  });

  it.each(['owner', 'admin'])('redirects an org %s away from /superadmin', async (role) => {
    const response = await middleware(
      makeRequest('/superadmin', { id: '1', role, staff_role: null }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/workflow',
    );
  });

  it('lets a superadmin whose org role is member reach /superadmin and /settings', async () => {
    const superadminRes = await middleware(
      makeRequest('/superadmin', {
        id: '5',
        role: 'member',
        staff_role: 'superadmin',
      }),
    );
    const settingsRes = await middleware(
      makeRequest('/settings', {
        id: '5',
        role: 'member',
        staff_role: 'superadmin',
      }),
    );

    expect(superadminRes.status).toBe(200);
    expect(settingsRes.status).toBe(200);
  });

  it('lets support through /superadmin/runs but not /superadmin', async () => {
    const runsRes = await middleware(
      makeRequest('/superadmin/runs', {
        id: '6',
        role: 'member',
        staff_role: 'support',
      }),
    );
    const rootRes = await middleware(
      makeRequest('/superadmin', {
        id: '6',
        role: 'member',
        staff_role: 'support',
      }),
    );

    expect(runsRes.status).toBe(200);
    expect(rootRes.status).toBe(307);
  });

  it('matcher includes /api-keys while excluding /api/ backend proxy routes', () => {
    const pattern = new RegExp(`^${config.matcher[0]}$`);
    expect(pattern.test('/api-keys')).toBe(true);
    expect(pattern.test('/api/v1/health')).toBe(false);
  });

  it.each(STAFF_PATHS)('lets a superadmin through to %s', async (path) => {
    const response = await middleware(
      makeRequest(path, { id: '1', role: 'owner', staff_role: 'superadmin' }),
    );

    expect(response.status).toBe(200);
  });

  it.each(['support', 'billing', 'analyst'])(
    'redirects a %s away from /platform/provisioning to their own surface',
    async (staffRole) => {
      const response = await middleware(
        makeRequest('/platform/provisioning', {
          id: '1',
          role: 'owner',
          staff_role: staffRole,
        }),
      );

      expect(response.status).toBe(307);
    },
  );

  it('lets billing staff through to /platform/billing', async () => {
    const response = await middleware(
      makeRequest('/platform/billing', {
        id: '1',
        role: 'member',
        staff_role: 'billing',
      }),
    );

    expect(response.status).toBe(200);
  });

  it('redirects a client-org owner away from /workflow to /client/dashboard', async () => {
    const response = await middleware(
      makeRequest('/workflow', {
        id: '1',
        role: 'owner',
        staff_role: null,
        is_client_org: true,
      }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/client/dashboard',
    );
  });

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
