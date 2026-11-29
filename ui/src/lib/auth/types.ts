import type { CurrentUser } from '@stackframe/stack';

// Base user interface that all providers must support
export interface BaseUser {
  id: string;
  email?: string;
  name?: string;
  image?: string;
}

// Local/OSS user type
export interface LocalUser extends BaseUser {
  provider: 'local';
  organizationId?: string;
  displayName?: string;
  provider_id?: string;
  // Role in the selected organization, as carried in the session cookie.
  // Written by the backend at login (api.schemas.auth.UserResponse.role) and
  // read by middleware to gate admin routes. See lib/auth/roles.tsx.
  role?: string;
  // Platform staff role (api.services.auth.staff_roles.StaffRole), as carried
  // in the same cookie. Orthogonal to `role`: `role` is what this user may do
  // inside one organization, `staff_role` is which parts of the platform they
  // may touch. See lib/auth/staff.ts.
  staff_role?: string;
}

// Union type for all user types
export type AuthUser = CurrentUser | LocalUser;


export interface AuthToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

export interface TeamPermission {
  id: string;
}

export type AuthProvider = 'stack' | 'local';

export interface AuthConfig {
  provider: AuthProvider;
  // Provider-specific configuration
  [key: string]: string | number | boolean;
}

