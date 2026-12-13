// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getAuthUser = vi.fn();
const getWorkflowCount = vi.fn();

vi.mock('@/client/sdk.gen', () => ({
  getAuthUserApiV1UserAuthUserGet: (...args: unknown[]) => getAuthUser(...args),
  getWorkflowCountApiV1WorkflowCountGet: (...args: unknown[]) =>
    getWorkflowCount(...args),
  impersonateApiV1SuperuserImpersonatePost: vi.fn(),
}));

import { getRedirectUrl } from '@/lib/utils';

beforeEach(() => {
  getAuthUser.mockReset();
  getWorkflowCount.mockReset();
  getWorkflowCount.mockResolvedValue({ data: { active: 1, total: 1 } });
});

function authUser(data: Record<string, unknown>) {
  getAuthUser.mockResolvedValue({ data });
}

describe('getRedirectUrl', () => {
  it('sends a superadmin to the platform surface', async () => {
    authUser({ id: 1, is_superuser: true, staff_role: 'superadmin' });
    await expect(getRedirectUrl('token')).resolves.toBe('/superadmin');
  });

  it('routes by staff_role even when the user is not a superuser', async () => {
    // RBAC-1: a support or billing clerk is staff without the boolean.
    authUser({ id: 2, is_superuser: false, staff_role: 'support' });
    await expect(getRedirectUrl('token')).resolves.toBe('/superadmin/runs');

    authUser({ id: 3, is_superuser: false, staff_role: 'billing' });
    await expect(getRedirectUrl('token')).resolves.toBe('/platform/billing');

    authUser({ id: 4, is_superuser: false, staff_role: 'analyst' });
    await expect(getRedirectUrl('token')).resolves.toBe('/reports');
  });

  it('prefers an explicit staff row over the superuser boolean', async () => {
    // A demoted superuser is not sent back to the platform surface.
    authUser({ id: 5, is_superuser: true, staff_role: 'analyst' });
    await expect(getRedirectUrl('token')).resolves.toBe('/reports');
  });

  it('treats a superuser with no staff row as superadmin', async () => {
    // The backend applies the same fallback when writing the cookie.
    authUser({ id: 6, is_superuser: true });
    await expect(getRedirectUrl('token')).resolves.toBe('/superadmin');
  });

  it('sends a client (member/viewer of their own org) to the client portal', async () => {
    // This is the local-auth half of the split that previously only ran on the
    // Stack path: a client was dropped into the operator's agent list.
    authUser({ id: 7, is_superuser: false, role: 'member' });
    await expect(getRedirectUrl('token')).resolves.toBe('/client');

    authUser({ id: 8, is_superuser: false, role: 'viewer' });
    await expect(getRedirectUrl('token')).resolves.toBe('/client');
  });

  it('sends an organization admin to their agents', async () => {
    authUser({ id: 9, is_superuser: false, role: 'owner' });
    await expect(getRedirectUrl('token')).resolves.toBe('/workflow');
  });

  it('sends an organization admin with no agents to create one', async () => {
    getWorkflowCount.mockResolvedValue({ data: { active: 0, total: 0 } });
    authUser({ id: 10, is_superuser: false, role: 'admin' });
    await expect(getRedirectUrl('token')).resolves.toBe('/workflow/create');
  });

  it('falls back to the client portal when there is no role at all', async () => {
    authUser({ id: 11, is_superuser: false });
    await expect(getRedirectUrl('token')).resolves.toBe('/client');
  });

  it('honours a Stack-style admin permission', async () => {
    authUser({ id: 12, is_superuser: false });
    await expect(getRedirectUrl('token', [{ id: 'admin' }])).resolves.toBe(
      '/workflow',
    );
  });

  it('does not consult the workflow count for a client', async () => {
    authUser({ id: 13, is_superuser: false, role: 'viewer' });
    await getRedirectUrl('token');
    expect(getWorkflowCount).not.toHaveBeenCalled();
  });

  it('sends a client-org owner to the client portal instead of /workflow', async () => {
    authUser({ id: 14, is_superuser: false, role: 'owner', is_client_org: true });
    await expect(getRedirectUrl('token')).resolves.toBe('/client');
    expect(getWorkflowCount).not.toHaveBeenCalled();
  });

  it('re-throws when the identity lookup fails', async () => {
    getAuthUser.mockRejectedValue(new Error('network down'));
    await expect(getRedirectUrl('token')).rejects.toThrow('network down');
  });
});
