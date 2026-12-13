// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isOrgRole, RequireRole, roleAtLeast, ShowForRole, useRole } from './roles';

const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
}));

const authState = { user: null as Record<string, unknown> | null, loading: false };
vi.mock('@/lib/auth', () => ({
  useAuth: () => authState,
}));

function Probe() {
  const { role, loading } = useRole();
  return <div data-testid="probe">{`${loading ? 'loading' : 'ready'}:${role}`}</div>;
}

beforeEach(() => {
  replace.mockClear();
  authState.user = null;
  authState.loading = false;
});

describe('isOrgRole', () => {
  it('accepts the four roles', () => {
    for (const role of ['owner', 'admin', 'member', 'viewer']) {
      expect(isOrgRole(role)).toBe(true);
    }
  });

  it('rejects unknown and non-string values', () => {
    expect(isOrgRole('superuser')).toBe(false);
    expect(isOrgRole(undefined)).toBe(false);
    expect(isOrgRole(3)).toBe(false);
  });
});

describe('roleAtLeast', () => {
  it('orders roles', () => {
    expect(roleAtLeast('owner', 'admin')).toBe(true);
    expect(roleAtLeast('admin', 'admin')).toBe(true);
    expect(roleAtLeast('member', 'admin')).toBe(false);
    expect(roleAtLeast('viewer', 'member')).toBe(false);
  });

  it('ranks an unknown role below everything', () => {
    expect(roleAtLeast(null, 'viewer')).toBe(false);
  });
});

describe('useRole', () => {
  it('reads the role off the local user', () => {
    authState.user = { id: '1', provider: 'local', role: 'member' };

    render(<Probe />);

    expect(screen.getByTestId('probe').textContent).toBe('ready:member');
  });

  it('reports an unknown role as null', () => {
    authState.user = { id: '1', provider: 'local' };

    render(<Probe />);

    expect(screen.getByTestId('probe').textContent).toBe('ready:null');
  });

  it('reports the role even while auth is still loading', () => {
    // useRole does not gate on loading; RequireRole does. Keeping the role
    // available here means a caller that only needs the value does not have to
    // special-case the loading window.
    authState.loading = true;
    authState.user = { id: '1', provider: 'local', role: 'admin' };

    render(<Probe />);

    expect(screen.getByTestId('probe').textContent).toBe('loading:admin');
  });
});

describe('RequireRole', () => {
  it('renders children for an allowed role', () => {
    authState.user = { id: '1', provider: 'local', role: 'admin' };

    render(
      <RequireRole allow={['owner', 'admin']}>
        <div>admin only</div>
      </RequireRole>,
    );

    expect(screen.getByText('admin only')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });

  it('redirects and hides children for a role that is not allowed', () => {
    authState.user = { id: '1', provider: 'local', role: 'member' };

    render(
      <RequireRole allow={['owner', 'admin']}>
        <div>admin only</div>
      </RequireRole>,
    );

    expect(screen.queryByText('admin only')).toBeNull();
    expect(replace).toHaveBeenCalledWith('/client/dashboard');
  });

  it('renders the fallback, not the children, while auth is still loading', () => {
    authState.loading = true;

    render(
      <RequireRole allow={['owner', 'admin']}>
        <div>admin only</div>
      </RequireRole>,
    );

    expect(screen.queryByText('admin only')).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it('renders children when the role is unknown after loading', () => {
    // Fail-open on unknown: the API is the boundary, and hiding the whole app
    // on a guess would be a self-inflicted lockout.
    authState.user = { id: '1', provider: 'local' };

    render(
      <RequireRole allow={['owner', 'admin']}>
        <div>admin only</div>
      </RequireRole>,
    );

    expect(screen.getByText('admin only')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });

  it('renders the fallback instead of children when not allowed', () => {
    authState.user = { id: '1', provider: 'local', role: 'viewer' };

    render(
      <RequireRole allow={['owner', 'admin']} fallback={<div>nope</div>}>
        <div>admin only</div>
      </RequireRole>,
    );

    expect(screen.queryByText('admin only')).toBeNull();
    expect(screen.getByText('nope')).toBeTruthy();
  });

  it('does not redirect when redirectTo is null', () => {
    authState.user = { id: '1', provider: 'local', role: 'viewer' };

    render(
      <RequireRole allow={['owner', 'admin', 'member']} redirectTo={null} fallback={<div>read only</div>}>
        <div>writer only</div>
      </RequireRole>,
    );

    expect(screen.queryByText('writer only')).toBeNull();
    expect(screen.getByText('read only')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('ShowForRole', () => {
  it('hides restricted action buttons from viewers without redirecting', () => {
    authState.user = { id: '1', provider: 'local', role: 'viewer' };

    render(
      <ShowForRole allow={['owner', 'admin', 'member']}>
        <button type="button">New agent</button>
      </ShowForRole>,
    );

    expect(screen.queryByText('New agent')).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });
});
